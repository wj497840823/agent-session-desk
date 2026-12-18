import { randomBytes } from 'node:crypto'
import type {
  ActionResult,
  FeishuConfigPatch,
  FeishuQrInfo,
  FeishuStatus,
  ScheduledTask
} from '@shared/types'
import {
  buildApprovalCard,
  buildApprovalResolvedCard,
  buildAskCard,
  buildNoticeCard,
  buildResolvedCard,
  buildTestCard,
  buildTestDoneCard,
  feishuAskUuid,
  parseCardAction,
  parseTextSubmitName,
  type FeishuApprovalCardInput,
  type FeishuApprovalOutcome,
  type FeishuAskCardInput,
  type FeishuCardAction,
  type FeishuCardOutcome
} from './feishuCards'
import type { ApprovalRequest } from './approvalBroker'
import {
  defaultFeishuConfig,
  pruneCards,
  type FeishuCardMapping,
  type FeishuConfigStore,
  type StoredFeishuConfig
} from './feishuConfig'
import type {
  FeishuCardActionEvent,
  FeishuCardResponse,
  FeishuIncomingMessage,
  FeishuRegistrationOptions,
  FeishuRegistrationResult,
  FeishuTransport
} from './feishuTransport'

export interface FeishuTaskSource {
  list(): ScheduledTask[]
  answerAsk(id: string, answer: { choice?: number; text?: string }): Promise<ActionResult>
}

export interface FeishuServiceOptions {
  config: FeishuConfigStore
  tasks: FeishuTaskSource
  transport: FeishuTransport
  registerApp?: (options: FeishuRegistrationOptions) => Promise<FeishuRegistrationResult>
  approvals?: {
    list(): ApprovalRequest[]
    resolve(id: string, decision: 'allow' | 'deny'): boolean
  }
  isAwayMode?: () => boolean
  onInteractiveAnswer?: (input: {
    ptyId: string
    taskId: string
    runId: string
    text: string
  }) => void
  now?: () => number
  retryMs?: number
  onChange?: (status: FeishuStatus) => void
  onQrChange?: (info: FeishuQrInfo) => void
}

function approvalCardInput(request: ApprovalRequest): FeishuApprovalCardInput {
  return {
    requestId: request.id,
    sessionTitle: request.title,
    toolName: request.toolName,
    toolInput: request.toolInput,
    ...(request.cwd ? { cwd: request.cwd } : {}),
    createdAt: request.createdAt
  }
}

interface ApprovalCardEntry {
  input: FeishuApprovalCardInput
  messageId: string
  state: 'sent' | 'answered' | 'closed'
  answer?: 'allow' | 'deny'
  sentAt: number
}

const MAX_APPROVAL_CARDS = 200
const MAX_INTERACTIVE_ASKS = 200

interface InteractiveAskEntry {
  input: FeishuAskCardInput
  messageId: string
  ptyId: string
  state: 'sent' | 'answered' | 'closed'
  outcome?: FeishuCardOutcome
  sentAt: number
}

function askCardInputFromTask(task: ScheduledTask): FeishuAskCardInput | null {
  const ask = task.pendingAsk
  if (!ask) return null
  return {
    taskId: task.id,
    runId: ask.runId,
    taskName: task.name,
    projectPath: task.projectPath,
    title: ask.title,
    text: ask.text,
    options: ask.options,
    askedAt: ask.askedAt,
    ...(task.feishuTag ? { tag: task.feishuTag } : {}),
    ...(task.feishuColor ? { color: task.feishuColor } : {})
  }
}

function fallbackCardInput(
  taskId: string,
  mapping: FeishuCardMapping,
  task: ScheduledTask | undefined
): FeishuAskCardInput {
  if (mapping.ask) return mapping.ask
  return {
    taskId,
    runId: mapping.runId,
    taskName: task?.name ?? '定时任务',
    projectPath: task?.projectPath ?? '',
    title: '需要你回答',
    text: '',
    options: [],
    askedAt: mapping.sentAt,
    ...(task?.feishuTag ? { tag: task.feishuTag } : {}),
    ...(task?.feishuColor ? { color: task.feishuColor } : {})
  }
}

type RunnableCardAction = Extract<FeishuCardAction, { kind: 'choice' | 'text' }>

export class FeishuService {
  private readonly config: FeishuConfigStore
  private readonly tasks: FeishuTaskSource
  private readonly transport: FeishuTransport
  private readonly registerApp?: (options: FeishuRegistrationOptions) => Promise<FeishuRegistrationResult>
  private readonly approvals?: {
    list(): ApprovalRequest[]
    resolve(id: string, decision: 'allow' | 'deny'): boolean
  }
  private readonly isAwayMode?: () => boolean
  private readonly onInteractiveAnswer?: (input: {
    ptyId: string
    taskId: string
    runId: string
    text: string
  }) => void
  private readonly now: () => number
  private readonly retryMs: number
  private readonly onChange?: (status: FeishuStatus) => void
  private readonly onQrChange?: (info: FeishuQrInfo) => void

  private stored: StoredFeishuConfig = defaultFeishuConfig()
  private secret: string | null = null
  private secretError: string | undefined
  private connected = false
  private connecting = false
  private lastError: string | undefined
  private updatedAt = 0
  private connectionEpoch = 0
  private disposed = false
  private answerInFlight = new Set<string>()
  private sending = new Set<string>()
  private updateFailures = new Map<string, number>()
  private staleRetries = new Map<string, { input: FeishuAskCardInput; failures: number }>()
  private approvalCards = new Map<string, ApprovalCardEntry>()
  private interactiveAsks = new Map<string, InteractiveAskEntry>()
  private saveQueue: Promise<void> = Promise.resolve()
  private configQueue: Promise<void> = Promise.resolve()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private reconcileRunning: Promise<void> | null = null
  private reconcileAgain = false
  private qr: FeishuQrInfo = { state: 'idle' }
  private registerAbort: AbortController | null = null
  private qrAwaitingConnection: { epoch: number; controller: AbortController } | null = null

  constructor(options: FeishuServiceOptions) {
    this.config = options.config
    this.tasks = options.tasks
    this.transport = options.transport
    this.registerApp = options.registerApp
    this.approvals = options.approvals
    this.isAwayMode = options.isAwayMode
    this.onInteractiveAnswer = options.onInteractiveAnswer
    this.now = options.now ?? Date.now
    this.retryMs = options.retryMs ?? 30_000
    this.onChange = options.onChange
    this.onQrChange = options.onQrChange
  }

  get askRoutingActive(): boolean {
    return this.stored.enabled && this.stored.appId.trim().length > 0 && Boolean(this.secret)
  }

  status(): FeishuStatus {
    const configured = this.stored.appId.trim().length > 0 && Boolean(this.secret)
    const error = this.secretError ?? this.lastError
    return {
      enabled: this.stored.enabled,
      configured,
      hasSecret: Boolean(this.stored.secret),
      appId: this.stored.appId,
      ...(this.stored.ownerOpenId ? { ownerOpenId: this.stored.ownerOpenId } : {}),
      ownerBound: Boolean(this.stored.ownerOpenId),
      connected: this.connected,
      connecting: this.connecting,
      askRoutingActive: this.askRoutingActive,
      ...(error ? { lastError: error } : {}),
      updatedAt: this.updatedAt
    }
  }

  async initialize(): Promise<void> {
    await this.withConfigLock(async () => {
      if (this.disposed) return
      this.stored = await this.config.read()
      if (this.disposed) return
      await this.resolveSecret()
      this.touch()
      await this.applyConnection()
      this.emitStatus()
    })
  }

  private withConfigLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.configQueue.then(task)
    this.configQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async updateConfig(patch: FeishuConfigPatch): Promise<FeishuStatus> {
    this.abortActiveRegistrationForConfig()
    await this.withConfigLock(async () => {
      const previous = {
        appId: this.stored.appId,
        enabled: this.stored.enabled,
        secret: this.stored.secret,
        plainSecret: this.secret,
        secretError: this.secretError,
        lastError: this.lastError,
        ownerOpenId: this.stored.ownerOpenId,
        boundAt: this.stored.boundAt,
        cards: this.stored.cards
      }
      const nextAppId = typeof patch.appId === 'string'
        ? patch.appId.trim().slice(0, 100)
        : this.stored.appId
      const nextEnabled = typeof patch.enabled === 'boolean'
        ? patch.enabled
        : this.stored.enabled
      let nextSecret: string | null = null
      if (typeof patch.appSecret === 'string') {
        const trimmed = patch.appSecret.trim()
        if (trimmed.length > 0) nextSecret = trimmed
      }
      const encryptedSecret = nextSecret !== null
        ? await this.config.encryptSecret(nextSecret)
        : null
      const appIdChanged = nextAppId !== previous.appId
      const enabledChanged = nextEnabled !== previous.enabled
      this.stored.appId = nextAppId
      this.stored.enabled = nextEnabled
      if (appIdChanged) {
        this.stored.ownerOpenId = ''
        this.stored.boundAt = 0
        this.stored.cards = {}
      }
      if (encryptedSecret !== null && nextSecret !== null) {
        this.stored.secret = encryptedSecret
        this.secret = nextSecret
        this.secretError = undefined
      }
      this.lastError = undefined
      try {
        await this.persist()
      } catch (error) {
        this.stored.appId = previous.appId
        this.stored.enabled = previous.enabled
        this.stored.secret = previous.secret
        this.stored.ownerOpenId = previous.ownerOpenId
        this.stored.boundAt = previous.boundAt
        this.stored.cards = previous.cards
        this.secret = previous.plainSecret
        this.secretError = previous.secretError
        this.lastError = previous.lastError
        throw error
      }
      this.touch()
      if (appIdChanged || enabledChanged || nextSecret !== null) {
        await this.applyConnection()
      } else {
        this.emitStatus()
      }
      void this.reconcile()
    })
    return this.status()
  }

  async resetBinding(): Promise<FeishuStatus> {
    this.abortActiveRegistrationForConfig()
    await this.withConfigLock(async () => {
      const previousOwner = this.stored.ownerOpenId
      const previousBoundAt = this.stored.boundAt
      this.stored.ownerOpenId = ''
      this.stored.boundAt = 0
      try {
        await this.persist()
      } catch (error) {
        this.stored.ownerOpenId = previousOwner
        this.stored.boundAt = previousBoundAt
        throw error
      }
      this.touch()
      this.emitStatus()
      void this.reconcile()
    })
    return this.status()
  }

  async sendAwayNotice(input: { sessionId: string; sessionTitle: string; text?: string }): Promise<void> {
    const owner = this.stored.ownerOpenId
    if (!this.stored.enabled || !this.secret || !this.connected || !owner) return
    try {
      await this.transport.sendCard({
        openId: owner,
        card: buildNoticeCard({
          title: '交互会话已回复完成',
          text: input.text ?? `会话「${input.sessionTitle}」已完成这一轮回复，可以回到应用查看结果。需要你决定时会另发提问卡片。`
        }),
        uuid: feishuAskUuid('notice', `${input.sessionId}:${this.now()}`)
      })
    } catch (error) {
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
    }
  }

  async sendInteractiveAsk(input: {
    ptyId: string
    sessionId: string
    sessionTitle: string
    projectPath?: string
    ask: { title: string; text: string; options: string[] }
  }): Promise<void> {
    const owner = this.stored.ownerOpenId
    if (!this.stored.enabled || !this.secret || !this.connected || !owner) return
    if (!(this.isAwayMode?.() ?? false)) return
    const runId = randomBytes(8).toString('hex')
    const taskId = `interactive-${runId}`
    const cardInput: FeishuAskCardInput = {
      taskId,
      runId,
      taskName: `交互会话 · ${(input.sessionTitle || 'Claude 对话').slice(0, 60)}`,
      projectPath: input.projectPath ?? '',
      title: `【交互会话】${input.ask.title || '需要你回答'}`,
      text: input.ask.text,
      options: input.ask.options,
      askedAt: this.now()
    }
    try {
      const sent = await this.transport.sendCard({
        openId: owner,
        card: buildAskCard(cardInput),
        uuid: feishuAskUuid('interactive', `${runId}:${owner}`)
      })
      this.interactiveAsks.set(runId, {
        input: cardInput,
        messageId: sent.messageId,
        ptyId: input.ptyId,
        state: 'sent',
        sentAt: this.now()
      })
      this.pruneInteractiveAsks()
      this.touch()
      this.emitStatus()
    } catch (error) {
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
    }
  }

  cancelInteractiveAsksForPty(ptyId: string): void {
    for (const entry of this.interactiveAsks.values()) {
      if (entry.ptyId !== ptyId || entry.state !== 'sent') continue
      entry.state = 'closed'
      entry.outcome = { kind: 'sessionEnded' }
      void this.transport.updateCard({
        messageId: entry.messageId,
        card: buildResolvedCard(entry.input, { kind: 'sessionEnded' })
      }).catch(() => undefined)
    }
    this.pruneInteractiveAsks()
  }

  private pruneInteractiveAsks(): void {
    if (this.interactiveAsks.size <= MAX_INTERACTIVE_ASKS) return
    const entries = Array.from(this.interactiveAsks.entries())
      .sort((a, b) => a[1].sentAt - b[1].sentAt)
    for (const [runId, entry] of entries) {
      if (this.interactiveAsks.size <= MAX_INTERACTIVE_ASKS) break
      if (entry.state === 'sent') continue
      this.interactiveAsks.delete(runId)
    }
    for (const [runId] of entries) {
      if (this.interactiveAsks.size <= MAX_INTERACTIVE_ASKS) break
      this.interactiveAsks.delete(runId)
    }
  }

  async sendTest(): Promise<ActionResult> {
    if (!this.stored.enabled || !this.secret) {
      return { ok: false, message: '请先启用飞书决策并填写凭证' }
    }
    if (!this.connected) return { ok: false, message: '飞书尚未连接' }
    const owner = this.stored.ownerOpenId
    if (!owner) return { ok: false, message: '尚未绑定接收人，请先给机器人发一条私聊消息' }
    try {
      await this.transport.sendCard({
        openId: owner,
        card: buildTestCard(),
        uuid: feishuAskUuid('test', String(this.now()))
      })
      this.lastError = undefined
      this.touch()
      this.emitStatus()
      return { ok: true, message: '测试卡片已发送' }
    } catch (error) {
      const message = this.describeError(error)
      this.lastError = message
      this.touch()
      this.emitStatus()
      return { ok: false, message }
    }
  }

  cancelRegister(): FeishuQrInfo {
    const awaiting = this.qrAwaitingConnection
    const controller = this.registerAbort ?? awaiting?.controller ?? null
    this.registerAbort = null
    this.qrAwaitingConnection = null
    if (controller) {
      controller.abort()
      if (!this.disposed) this.setQr({ state: 'cancelled', message: '已取消扫码' })
    }
    return this.qr
  }

  private abortActiveRegistrationForConfig(): void {
    const awaiting = this.qrAwaitingConnection
    const controller = this.registerAbort ?? awaiting?.controller ?? null
    this.registerAbort = null
    this.qrAwaitingConnection = null
    if (!controller) return
    controller.abort()
    if (!this.disposed) {
      this.setQr({ state: 'cancelled', message: '连接配置已更新，已结束本次扫码等待' })
    }
  }

  async startRegister(): Promise<FeishuQrInfo> {
    const registerApp = this.registerApp
    if (!registerApp) throw new Error('未提供飞书扫码创建接口')
    const previous = this.registerAbort
    this.registerAbort = null
    this.qrAwaitingConnection = null
    previous?.abort()
    const controller = new AbortController()
    this.registerAbort = controller
    this.setQr({ state: 'waiting', message: '正在生成授权链接…' })
    void Promise.resolve().then(() => registerApp({
      signal: controller.signal,
      onQrCode: (info) => {
        if (this.disposed || this.registerAbort !== controller) return
        this.setQr({ state: 'waiting', url: info.url, expireIn: info.expireIn })
      },
      onStatus: (info) => {
        if (this.disposed || this.registerAbort !== controller) return
        const message = info.status === 'slow_down'
          ? '网络较慢，继续等待'
          : info.status === 'domain_switched'
            ? '已切换授权域名，继续等待'
            : '请在飞书中确认'
        this.setQr({ ...this.qr, message })
      }
    })).then(async (result) => {
      if (this.disposed || this.registerAbort !== controller) return
      try {
        const appId = typeof result?.appId === 'string' ? result.appId.trim().slice(0, 100) : ''
        const appSecret = typeof result?.appSecret === 'string' ? result.appSecret.trim() : ''
        const ownerOpenId = typeof result?.ownerOpenId === 'string' ? result.ownerOpenId.trim() : ''
        if (!appId || !appSecret) {
          throw new Error('创建飞书应用失败：返回的凭证不完整')
        }
        await this.withConfigLock(async () => {
          if (this.disposed || this.registerAbort !== controller) return
          const encrypted = await this.config.encryptSecret(appSecret)
          if (this.disposed || this.registerAbort !== controller) return
          const previousConfig = {
            enabled: this.stored.enabled,
            appId: this.stored.appId,
            secret: this.stored.secret,
            ownerOpenId: this.stored.ownerOpenId,
            boundAt: this.stored.boundAt,
            cards: this.stored.cards,
            plainSecret: this.secret,
            secretError: this.secretError,
            lastError: this.lastError
          }
          const restore = (): void => {
            this.stored.enabled = previousConfig.enabled
            this.stored.appId = previousConfig.appId
            this.stored.secret = previousConfig.secret
            this.stored.ownerOpenId = previousConfig.ownerOpenId
            this.stored.boundAt = previousConfig.boundAt
            this.stored.cards = previousConfig.cards
            this.secret = previousConfig.plainSecret
            this.secretError = previousConfig.secretError
            this.lastError = previousConfig.lastError
          }
          this.stored.enabled = true
          this.stored.appId = appId
          this.stored.secret = encrypted
          this.stored.ownerOpenId = ownerOpenId
          this.stored.boundAt = ownerOpenId ? this.now() : 0
          this.stored.cards = {}
          this.secretError = undefined
          this.lastError = undefined
          try {
            await this.persist()
          } catch (error) {
            restore()
            throw error
          }
          if (this.disposed || this.registerAbort !== controller) {
            restore()
            try {
              await this.persist()
            } catch {
              const message = '回滚已取消的飞书配置失败，请重新保存设置'
              this.lastError = message
              this.touch()
              this.emitStatus()
              if (!this.disposed) this.setQr({ state: 'error', message })
            }
            return
          }
          this.secret = appSecret
          const epoch = await this.applyConnection()
          if (
            epoch === null ||
            this.disposed ||
            this.registerAbort !== controller ||
            epoch !== this.connectionEpoch
          ) {
            if (this.registerAbort === controller) {
              this.registerAbort = null
              if (!this.disposed) {
                this.setQr({ state: 'cancelled', message: '连接配置已更新，已结束本次扫码等待' })
              }
            }
            return
          }
          if (this.connected) {
            this.registerAbort = null
            this.setQr({ state: 'success', message: '应用已创建并连接' })
            this.touch()
            this.emitStatus()
            void this.reconcile()
          } else if (this.connecting) {
            this.qrAwaitingConnection = { epoch, controller }
            this.setQr({ state: 'waiting', message: '应用已创建，正在连接飞书…' })
            this.touch()
            this.emitStatus()
          } else {
            this.registerAbort = null
            const reason = String(this.lastError ?? '').trim() || '未知错误'
            this.setQr({ state: 'error', message: `应用已创建，但连接失败：${reason}` })
            this.touch()
            this.emitStatus()
          }
        })
      } catch (error) {
        if (this.disposed || this.registerAbort !== controller) return
        this.registerAbort = null
        this.setQr({ state: 'error', message: this.describeRegisterError(error) })
        return
      }
    }).catch((error: unknown) => {
      if (this.disposed || this.registerAbort !== controller) return
      this.registerAbort = null
      this.setQr({ state: 'error', message: this.describeRegisterError(error) })
    })
    return this.qr
  }

  private describeRegisterError(error: unknown): string {
    const record = error && typeof error === 'object' ? error as Record<string, unknown> : null
    const code = typeof record?.code === 'string' ? record.code.trim() : ''
    const rawDescription = record && typeof record.description === 'string'
      ? record.description
      : error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : ''
    const description = rawDescription.trim()
    if (code === 'abort') return '已取消扫码'
    if (code === 'access_denied') return '你拒绝了授权'
    if (code === 'expired_token') return '授权链接已过期，请重试'
    return description || '创建飞书应用失败'
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.cancelRegister()
    this.clearRetry()
    this.connectionEpoch += 1
    await this.transport.stop().catch(() => undefined)
    await this.configQueue.catch(() => undefined)
    await this.saveQueue.catch(() => undefined)
  }

  private async resolveSecret(): Promise<void> {
    this.secretError = undefined
    if (!this.stored.secret) {
      this.secret = null
      return
    }
    try {
      this.secret = await this.config.decryptSecret(this.stored.secret)
    } catch (error) {
      this.secret = null
      this.secretError = error instanceof Error ? error.message : '凭证读取失败，请重新填写 App Secret'
    }
  }

  private persist(): Promise<void> {
    const run = this.saveQueue.then(async () => {
      this.stored = { ...this.stored, cards: pruneCards(this.stored.cards) }
      await this.config.write(this.stored)
    })
    this.saveQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private touch(): void {
    this.updatedAt = this.now()
  }

  private emitStatus(): void {
    try {
      this.onChange?.(this.status())
    } catch {
      // A renderer listener must not affect the service.
    }
  }

  private setQr(info: FeishuQrInfo): void {
    this.qr = info
    try {
      this.onQrChange?.(info)
    } catch {
      // A renderer listener must not affect the service.
    }
  }

  private async applyConnection(): Promise<number | null> {
    const awaiting = this.qrAwaitingConnection
    if (awaiting) {
      this.qrAwaitingConnection = null
      if (this.registerAbort === awaiting.controller) this.registerAbort = null
      if (!this.disposed) {
        this.setQr({ state: 'cancelled', message: '连接配置已更新，已结束本次扫码等待' })
      }
    }
    if (this.disposed) return null
    const epoch = ++this.connectionEpoch
    this.connected = false
    this.connecting = false
    await this.transport.stop().catch(() => undefined)
    if (epoch !== this.connectionEpoch) return epoch
    if (!this.stored.enabled || !this.stored.appId.trim() || !this.secret) {
      this.touch()
      this.emitStatus()
      return epoch
    }
    this.connecting = true
    this.touch()
    this.emitStatus()
    try {
      await this.transport.start(
        { appId: this.stored.appId.trim(), appSecret: this.secret },
        {
          onMessage: (message) => this.handleMessage(message),
          onCardAction: (event) => this.handleCardAction(event),
          onStatus: (status) => this.handleTransportStatus(epoch, status)
        }
      )
    } catch (error) {
      if (epoch !== this.connectionEpoch) return epoch
      this.connecting = false
      this.connected = false
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
    }
    return epoch
  }

  private handleTransportStatus(
    epoch: number,
    status: { state: 'connecting' | 'connected' | 'disconnected'; error?: string }
  ): void {
    if (epoch !== this.connectionEpoch || this.disposed) return
    const awaiting = this.qrAwaitingConnection
    if (status.state === 'connected') {
      this.connected = true
      this.connecting = false
      this.lastError = undefined
      if (awaiting && awaiting.epoch === epoch) {
        this.qrAwaitingConnection = null
        if (this.registerAbort === awaiting.controller) this.registerAbort = null
        this.setQr({ state: 'success', message: '应用已创建并连接' })
      }
      this.touch()
      this.emitStatus()
      void this.reconcile()
    } else if (status.state === 'connecting') {
      this.connected = false
      this.connecting = true
      this.touch()
      this.emitStatus()
    } else {
      this.connected = false
      this.connecting = false
      if (status.error) this.lastError = this.describeError(status.error)
      if (awaiting && awaiting.epoch === epoch) {
        this.qrAwaitingConnection = null
        if (this.registerAbort === awaiting.controller) this.registerAbort = null
        const reason = status.error?.trim() || this.lastError?.trim() || '未知错误'
        this.setQr({ state: 'error', message: `应用已创建，但连接失败：${reason}` })
      }
      this.touch()
      this.emitStatus()
    }
  }

  private describeError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error)
    const message = raw.trim() || '未知错误'
    if (/another|replaced|kicked|duplicate|conflict|already connected/i.test(message)) {
      return `${message}（可能有另一台设备正在使用同一飞书应用的长连接）`
    }
    return message
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.disposed) return
    if (!this.stored.enabled || !this.secret) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.reconcile()
    }, this.retryMs)
    this.retryTimer.unref?.()
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private async handleMessage(message: FeishuIncomingMessage): Promise<void> {
    try {
      if (!this.stored.enabled) return
      if (message.chatType !== 'p2p' || !message.senderIsUser || !message.senderOpenId) return
      if (!this.stored.ownerOpenId) {
        const bound = await this.withConfigLock(async () => {
          if (!this.stored.enabled) return false
          if (this.stored.ownerOpenId) return false
          const previousOwner = this.stored.ownerOpenId
          const previousBoundAt = this.stored.boundAt
          this.stored.ownerOpenId = message.senderOpenId
          this.stored.boundAt = this.now()
          try {
            await this.persist()
          } catch (error) {
            this.stored.ownerOpenId = previousOwner
            this.stored.boundAt = previousBoundAt
            throw error
          }
          return true
        })
        if (!this.stored.enabled) return
        if (bound) {
          this.touch()
          this.emitStatus()
          void this.reconcile()
          if (message.messageId) {
            await this.transport.replyText({
              messageId: message.messageId,
              text: '绑定成功，之后定时任务需要你决策时会发到这里。'
            }).catch(() => undefined)
          }
          return
        }
      }
      if (message.senderOpenId !== this.stored.ownerOpenId) return
      if (message.messageId) {
        await this.transport.replyText({
          messageId: message.messageId,
          text: '请在决策卡片上选择或填写回答。'
        }).catch(() => undefined)
      }
    } catch {
      // An unexpected transport error must not reject the SDK event handler.
    }
  }

  reconcile(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.reconcileRunning) {
      this.reconcileAgain = true
      return this.reconcileRunning
    }
    const run = this.runReconcileLoop()
    this.reconcileRunning = run
    return run
  }

  private async runReconcileLoop(): Promise<void> {
    try {
      do {
        this.reconcileAgain = false
        try {
          await this.reconcileOnce()
        } catch (error) {
          this.lastError = this.describeError(error)
          this.touch()
          this.emitStatus()
        }
      } while (this.reconcileAgain && !this.disposed)
    } finally {
      this.reconcileRunning = null
    }
  }

  private async reconcileOnce(): Promise<void> {
    if (this.disposed) return
    const now = this.now()
    const tasks = this.tasks.list()
    const byId = new Map(tasks.map((task) => [task.id, task]))
    const owner = this.stored.ownerOpenId
    let needsRetry = false
    const retryActive = this.stored.enabled && Boolean(this.secret)
    if (await this.retryPendingStaleCards(retryActive)) needsRetry = true

    for (const task of tasks) {
      const ask = task.pendingAsk
      if (!ask) continue
      const key = `${task.id}:${ask.runId}`
      if (this.answerInFlight.has(key) || this.sending.has(key)) continue
      const existing = this.stored.cards[task.id]
      if (
        existing &&
        existing.runId === ask.runId &&
        existing.toOpenId === owner &&
        existing.state === 'sent' &&
        existing.messageId
      ) continue
      if (
        existing &&
        existing.runId === ask.runId &&
        existing.toOpenId === owner &&
        existing.state === 'failed' &&
        now < existing.sentAt + this.retryMs
      ) {
        if (retryActive) needsRetry = true
        continue
      }
      if (!this.stored.enabled || !this.secret || !this.connected || !owner) continue
      const input = askCardInputFromTask(task)
      if (!input) continue
      if (
        existing &&
        existing.messageId &&
        existing.state === 'sent' &&
        (existing.runId !== ask.runId || existing.toOpenId !== owner)
      ) {
        const staleInput = fallbackCardInput(task.id, existing, byId.get(task.id))
        if (await this.updateStaleCard(existing.messageId, staleInput) === 'retry') {
          needsRetry = true
        }
      }
      this.sending.add(key)
      try {
        const sent = await this.transport.sendCard({
          openId: owner,
          card: buildAskCard(input),
          uuid: feishuAskUuid(task.id, `${ask.runId}:${owner}`)
        })
        this.stored.cards[task.id] = {
          runId: ask.runId,
          toOpenId: owner,
          messageId: sent.messageId,
          state: 'sent',
          sentAt: now,
          ask: input
        }
        this.updateFailures.delete(key)
        await this.persist().catch(() => undefined)
        this.lastError = undefined
        this.touch()
        this.emitStatus()
      } catch (error) {
        this.stored.cards[task.id] = {
          runId: ask.runId,
          toOpenId: owner,
          messageId: existing?.runId === ask.runId ? existing.messageId : '',
          state: 'failed',
          sentAt: now,
          ask: existing?.runId === ask.runId && existing.ask ? existing.ask : input,
          lastError: this.describeError(error)
        }
        await this.persist().catch(() => undefined)
        this.lastError = this.describeError(error)
        this.touch()
        this.emitStatus()
        needsRetry = true
      } finally {
        this.sending.delete(key)
      }
    }

    for (const [taskId, mapping] of Object.entries(this.stored.cards)) {
      if (mapping.state !== 'sent' && mapping.state !== 'failed') continue
      const task = byId.get(taskId)
      const currentAsk = task?.pendingAsk
      if (currentAsk && currentAsk.runId === mapping.runId) continue
      const key = `${taskId}:${mapping.runId}`
      if (this.answerInFlight.has(key)) continue
      if (mapping.state === 'failed' && !mapping.messageId) {
        delete this.stored.cards[taskId]
        this.updateFailures.delete(key)
        await this.persist().catch(() => undefined)
        continue
      }
      if (!mapping.messageId) continue
      if (!this.connected) {
        if (retryActive) needsRetry = true
        continue
      }
      const failures = this.updateFailures.get(key) ?? 0
      if (failures >= 3) {
        const current = this.stored.cards[taskId]
        if (
          current &&
          current.runId === mapping.runId &&
          (current.state === 'sent' || current.state === 'failed')
        ) {
          this.stored.cards[taskId] = { ...mapping, state: 'closed', resolvedAt: now }
          await this.persist().catch(() => undefined)
          this.touch()
          this.emitStatus()
        }
        this.updateFailures.delete(key)
        continue
      }
      const input = fallbackCardInput(taskId, mapping, task)
      try {
        await this.transport.updateCard({
          messageId: mapping.messageId,
          card: buildResolvedCard(input, task ? { kind: 'handled' } : { kind: 'deleted' })
        })
        const current = this.stored.cards[taskId]
        if (
          !current ||
          current.runId !== mapping.runId ||
          (current.state !== 'sent' && current.state !== 'failed')
        ) {
          this.updateFailures.delete(key)
          continue
        }
        this.stored.cards[taskId] = { ...mapping, state: 'closed', resolvedAt: now }
        this.updateFailures.delete(key)
        await this.persist().catch(() => undefined)
        this.touch()
        this.emitStatus()
      } catch (error) {
        const message = this.describeError(error)
        const nextFailures = failures + 1
        this.lastError = message
        if (nextFailures >= 3) {
          const current = this.stored.cards[taskId]
          if (
            current &&
            current.runId === mapping.runId &&
            (current.state === 'sent' || current.state === 'failed')
          ) {
            this.stored.cards[taskId] = { ...mapping, state: 'closed', resolvedAt: now, lastError: message }
            await this.persist().catch(() => undefined)
          }
          this.updateFailures.delete(key)
          this.touch()
          this.emitStatus()
        } else {
          this.updateFailures.set(key, nextFailures)
          needsRetry = true
          this.touch()
          this.emitStatus()
        }
      }
    }

    if (await this.reconcileApprovals(now, owner, retryActive)) needsRetry = true
    if (needsRetry) this.scheduleRetry()
    else this.clearRetry()
  }

  private async reconcileApprovals(now: number, owner: string, retryActive: boolean): Promise<boolean> {
    if (!this.approvals) return false
    const away = this.isAwayMode?.() ?? false
    const pending = this.approvals.list()
    const pendingIds = new Set(pending.map((request) => request.id))
    let needsRetry = false

    for (const request of pending) {
      if (!away || this.approvalCards.has(request.id)) continue
      if (!this.stored.enabled || !this.secret || !this.connected || !owner) continue
      const input = approvalCardInput(request)
      try {
        const sent = await this.transport.sendCard({
          openId: owner,
          card: buildApprovalCard(input),
          uuid: feishuAskUuid('approval', request.id)
        })
        this.approvalCards.set(request.id, {
          input,
          messageId: sent.messageId,
          state: 'sent',
          sentAt: now
        })
        this.lastError = undefined
        this.touch()
        this.emitStatus()
      } catch (error) {
        this.lastError = this.describeError(error)
        this.touch()
        this.emitStatus()
        needsRetry = true
      }
    }

    for (const [requestId, entry] of Array.from(this.approvalCards.entries())) {
      if (entry.state !== 'sent') continue
      const stillPending = pendingIds.has(requestId)
      if (stillPending && away) continue
      const outcome: FeishuApprovalOutcome =
        stillPending ? 'away-off' : 'handled'
      if (!this.connected) {
        if (retryActive) needsRetry = true
        continue
      }
      try {
        await this.transport.updateCard({
          messageId: entry.messageId,
          card: buildApprovalResolvedCard(entry.input, outcome)
        })
        entry.state = 'closed'
        this.touch()
        this.emitStatus()
      } catch (error) {
        this.lastError = this.describeError(error)
        this.touch()
        this.emitStatus()
        needsRetry = true
      }
    }

    this.pruneApprovalCards()
    return needsRetry
  }

  private pruneApprovalCards(): void {
    if (this.approvalCards.size <= MAX_APPROVAL_CARDS) return
    const removable = Array.from(this.approvalCards.entries())
      .filter(([, entry]) => entry.state !== 'sent')
      .sort((a, b) => a[1].sentAt - b[1].sentAt)
    while (this.approvalCards.size > MAX_APPROVAL_CARDS && removable.length > 0) {
      const [requestId] = removable.shift()!
      this.approvalCards.delete(requestId)
    }
  }

  private async updateStaleCard(
    messageId: string,
    input: FeishuAskCardInput
  ): Promise<'updated' | 'retry' | 'dropped'> {
    try {
      await this.transport.updateCard({
        messageId,
        card: buildResolvedCard(input, { kind: 'stale' })
      })
      this.staleRetries.delete(messageId)
      return 'updated'
    } catch (error) {
      const failures = (this.staleRetries.get(messageId)?.failures ?? 0) + 1
      if (failures >= 3) {
        this.staleRetries.delete(messageId)
      } else {
        this.staleRetries.set(messageId, { input, failures })
      }
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
      return failures >= 3 ? 'dropped' : 'retry'
    }
  }

  private async retryPendingStaleCards(retryActive: boolean): Promise<boolean> {
    if (this.staleRetries.size === 0) return false
    if (!this.connected) return retryActive
    let needsRetry = false
    for (const [messageId, pending] of Array.from(this.staleRetries.entries())) {
      try {
        await this.transport.updateCard({
          messageId,
          card: buildResolvedCard(pending.input, { kind: 'stale' })
        })
        this.staleRetries.delete(messageId)
      } catch (error) {
        const failures = pending.failures + 1
        if (failures >= 3) {
          this.staleRetries.delete(messageId)
        } else {
          pending.failures = failures
          needsRetry = true
        }
        this.lastError = this.describeError(error)
        this.touch()
        this.emitStatus()
      }
    }
    return needsRetry
  }

  private async handleCardAction(event: FeishuCardActionEvent): Promise<FeishuCardResponse> {
    try {
      const owner = this.stored.ownerOpenId
      if (!owner || event.operatorOpenId !== owner) {
        return { toast: { type: 'warning', content: '无权回答此问题' } }
      }
      const parsedValue = parseCardAction(event.actionValue)
      if (parsedValue?.kind === 'approval') {
        return this.handleApprovalAction(parsedValue)
      }
      if (parsedValue?.kind === 'test') {
        return { card: buildTestDoneCard(), toast: { type: 'success', content: '链路正常' } }
      }
      let action: FeishuCardAction | null = parsedValue
      if (!action && event.actionName) {
        const submit = parseTextSubmitName(event.actionName)
        if (submit) action = { kind: 'text', ...submit }
      }
      if (!action) {
        return { toast: { type: 'warning', content: '无效的操作' } }
      }
      if (action.kind === 'text' && event.actionName) {
        const submit = parseTextSubmitName(event.actionName)
        if (!submit || submit.taskId !== action.taskId || submit.runId !== action.runId) {
          return { toast: { type: 'warning', content: '无效的操作' } }
        }
      }
      if (
        (action.kind === 'choice' || action.kind === 'text') &&
        action.taskId.startsWith('interactive-')
      ) {
        return this.handleInteractiveAction(action, event)
      }
      const key = `${action.taskId}:${action.runId}`
      if (this.answerInFlight.has(key)) {
        return { toast: { type: 'warning', content: '正在提交，请稍候' } }
      }
      const task = this.tasks.list().find((item) => item.id === action.taskId)
      const ask = task?.pendingAsk
      if (!task || !ask || ask.runId !== action.runId) {
        return this.staleActionResponse(action, task)
      }
      const input: FeishuAskCardInput = {
        taskId: task.id,
        runId: ask.runId,
        taskName: task.name,
        projectPath: task.projectPath,
        title: ask.title,
        text: ask.text,
        options: ask.options,
        askedAt: ask.askedAt,
        ...(task.feishuTag ? { tag: task.feishuTag } : {}),
        ...(task.feishuColor ? { color: task.feishuColor } : {})
      }
      if (action.kind === 'choice') {
        if (action.index < 0 || action.index >= ask.options.length) {
          return { toast: { type: 'warning', content: '无效的选项' } }
        }
        const label = ask.options[action.index]
        this.answerInFlight.add(key)
        let result: ActionResult
        try {
          result = await this.tasks.answerAsk(task.id, { choice: action.index })
        } finally {
          this.answerInFlight.delete(key)
        }
        if (!result.ok) {
          return { toast: { type: 'error', content: result.message ?? '提交失败，请重试' } }
        }
        await this.recordAnswer(action, event, input, { kind: 'choice', label })
        void this.reconcile()
        return {
          card: buildResolvedCard(input, { kind: 'choice', label }),
          toast: { type: 'success', content: '已提交，任务继续运行' }
        }
      }
      const raw = event.formValue?.answer
      const text = typeof raw === 'string' ? raw.trim().slice(0, 4000) : ''
      if (!text) return { toast: { type: 'warning', content: '请填写回答内容' } }
      this.answerInFlight.add(key)
      let result: ActionResult
      try {
        result = await this.tasks.answerAsk(task.id, { text })
      } finally {
        this.answerInFlight.delete(key)
      }
      if (!result.ok) {
        return { toast: { type: 'error', content: result.message ?? '提交失败，请重试' } }
      }
      await this.recordAnswer(action, event, input, { kind: 'text', text })
      void this.reconcile()
      return {
        card: buildResolvedCard(input, { kind: 'text', text }),
        toast: { type: 'success', content: '已提交，任务继续运行' }
      }
    } catch (error) {
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
      return { toast: { type: 'error', content: '处理失败，请稍后重试' } }
    }
  }

  private handleInteractiveAction(
    action: RunnableCardAction,
    event: FeishuCardActionEvent
  ): FeishuCardResponse {
    const entry = this.interactiveAsks.get(action.runId)
    if (!entry || entry.input.taskId !== action.taskId) {
      return { toast: { type: 'warning', content: '该问题已处理或已失效' } }
    }
    if (entry.state !== 'sent') {
      if (entry.outcome) {
        return {
          card: buildResolvedCard(entry.input, entry.outcome),
          toast: { type: 'info', content: '该问题已处理' }
        }
      }
      return { toast: { type: 'warning', content: '该问题已处理或已失效' } }
    }
    let outcome: FeishuCardOutcome
    let answerText: string
    if (action.kind === 'choice') {
      if (action.index < 0 || action.index >= entry.input.options.length) {
        return { toast: { type: 'warning', content: '无效的选项' } }
      }
      const label = entry.input.options[action.index]
      outcome = { kind: 'choice', label }
      answerText = label
    } else {
      const raw = event.formValue?.answer
      const text = typeof raw === 'string' ? raw.trim().slice(0, 4000) : ''
      if (!text) return { toast: { type: 'warning', content: '请填写回答内容' } }
      outcome = { kind: 'text', text }
      answerText = text
    }
    entry.state = 'answered'
    entry.outcome = outcome
    try {
      this.onInteractiveAnswer?.({
        ptyId: entry.ptyId,
        taskId: action.taskId,
        runId: action.runId,
        text: answerText
      })
    } catch {
      // A listener failure must not break the card response.
    }
    return {
      card: buildResolvedCard(entry.input, outcome),
      toast: { type: 'success', content: '已提交，会话继续运行' }
    }
  }

  private handleApprovalAction(
    action: Extract<FeishuCardAction, { kind: 'approval' }>
  ): FeishuCardResponse {
    const request = this.approvals?.list().find((item) => item.id === action.requestId)
    const entry = this.approvalCards.get(action.requestId)
    if (!request) {
      if (entry) {
        const outcome: FeishuApprovalOutcome =
          entry.state === 'answered' && entry.answer
            ? entry.answer === 'allow' ? 'allowed' : 'denied'
            : 'stale'
        return {
          card: buildApprovalResolvedCard(entry.input, outcome),
          toast: { type: 'info', content: '该审批已处理' }
        }
      }
      return { toast: { type: 'warning', content: '该审批已处理或已失效' } }
    }
    const input = entry?.input ?? approvalCardInput(request)
    const previous = entry ? { ...entry } : null
    this.approvalCards.set(action.requestId, {
      input,
      messageId: entry?.messageId ?? '',
      state: 'answered',
      answer: action.decision,
      sentAt: entry?.sentAt ?? this.now()
    })
    const resolved = this.approvals?.resolve(action.requestId, action.decision) ?? false
    if (!resolved) {
      if (previous) this.approvalCards.set(action.requestId, previous)
      else this.approvalCards.delete(action.requestId)
      return { toast: { type: 'warning', content: '该审批已处理或已失效' } }
    }
    this.touch()
    this.emitStatus()
    this.pruneApprovalCards()
    return {
      card: buildApprovalResolvedCard(
        input,
        action.decision === 'allow' ? 'allowed' : 'denied'
      ),
      toast: {
        type: 'success',
        content: action.decision === 'allow' ? '已允许' : '已拒绝'
      }
    }
  }

  private staleActionResponse(
    action: RunnableCardAction,
    task: ScheduledTask | undefined
  ): FeishuCardResponse {
    const mapping = this.stored.cards[action.taskId]
    if (mapping && mapping.runId === action.runId) {
      const input = fallbackCardInput(action.taskId, mapping, task)
      if (mapping.state === 'answered' && mapping.answer) {
        const outcome: FeishuCardOutcome = mapping.answerKind === 'choice'
          ? { kind: 'choice', label: mapping.answer }
          : { kind: 'text', text: mapping.answer }
        return {
          card: buildResolvedCard(input, outcome),
          toast: { type: 'info', content: '该问题已处理' }
        }
      }
      if (mapping.state === 'closed') {
        return {
          card: buildResolvedCard(input, task ? { kind: 'handled' } : { kind: 'deleted' }),
          toast: { type: 'info', content: '该问题已处理' }
        }
      }
      return {
        card: buildResolvedCard(input, { kind: 'stale' }),
        toast: { type: 'info', content: '该问题已处理' }
      }
    }
    return { toast: { type: 'warning', content: '该问题已处理或已失效' } }
  }

  private async recordAnswer(
    action: RunnableCardAction,
    event: FeishuCardActionEvent,
    input: FeishuAskCardInput,
    outcome: { kind: 'choice'; label: string } | { kind: 'text'; text: string }
  ): Promise<void> {
    const existing = this.stored.cards[action.taskId]
    const sameRun = existing?.runId === action.runId
    this.stored.cards[action.taskId] = {
      runId: action.runId,
      toOpenId: this.stored.ownerOpenId,
      messageId: event.messageId || (sameRun ? existing?.messageId ?? '' : ''),
      state: 'answered',
      answer: outcome.kind === 'choice' ? outcome.label : outcome.text,
      answerKind: outcome.kind,
      sentAt: sameRun ? existing?.sentAt ?? this.now() : this.now(),
      resolvedAt: this.now(),
      ask: sameRun && existing?.ask ? existing.ask : input
    }
    await this.persist().catch(() => undefined)
    this.touch()
    this.emitStatus()
  }
}
