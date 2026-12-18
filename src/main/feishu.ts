import type {
  ActionResult,
  FeishuConfigPatch,
  FeishuQrInfo,
  FeishuStatus,
  ScheduledTask
} from '@shared/types'
import {
  buildAskCard,
  buildResolvedCard,
  buildTestCard,
  buildTestDoneCard,
  feishuAskUuid,
  parseCardAction,
  parseTextSubmitName,
  type FeishuAskCardInput,
  type FeishuCardAction,
  type FeishuCardOutcome
} from './feishuCards'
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
  now?: () => number
  retryMs?: number
  onChange?: (status: FeishuStatus) => void
  onQrChange?: (info: FeishuQrInfo) => void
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
    askedAt: ask.askedAt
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
    askedAt: mapping.sentAt
  }
}

type RunnableCardAction = Extract<FeishuCardAction, { kind: 'choice' | 'text' }>

export class FeishuService {
  private readonly config: FeishuConfigStore
  private readonly tasks: FeishuTaskSource
  private readonly transport: FeishuTransport
  private readonly registerApp?: (options: FeishuRegistrationOptions) => Promise<FeishuRegistrationResult>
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
  private saveQueue: Promise<void> = Promise.resolve()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private reconcileRunning: Promise<void> | null = null
  private reconcileAgain = false
  private qr: FeishuQrInfo = { state: 'idle' }
  private registerAbort: AbortController | null = null

  constructor(options: FeishuServiceOptions) {
    this.config = options.config
    this.tasks = options.tasks
    this.transport = options.transport
    this.registerApp = options.registerApp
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
    this.stored = await this.config.read()
    await this.resolveSecret()
    this.touch()
    await this.applyConnection()
    this.emitStatus()
  }

  async updateConfig(patch: FeishuConfigPatch): Promise<FeishuStatus> {
    const next: StoredFeishuConfig = { ...this.stored, cards: this.stored.cards }
    if (typeof patch.appId === 'string') next.appId = patch.appId.trim().slice(0, 100)
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
    let nextSecret = this.secret
    if (typeof patch.appSecret === 'string' && patch.appSecret.length > 0) {
      next.secret = await this.config.encryptSecret(patch.appSecret)
      nextSecret = patch.appSecret
      this.secretError = undefined
    }
    this.stored = next
    this.secret = nextSecret
    this.lastError = undefined
    await this.persist()
    this.touch()
    await this.applyConnection()
    void this.reconcile()
    return this.status()
  }

  async resetBinding(): Promise<FeishuStatus> {
    this.stored = { ...this.stored, ownerOpenId: '', boundAt: 0 }
    await this.persist()
    this.touch()
    this.emitStatus()
    void this.reconcile()
    return this.status()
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
    this.registerAbort?.abort()
    this.registerAbort = null
    return this.qr
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.cancelRegister()
    this.clearRetry()
    this.connectionEpoch += 1
    await this.transport.stop().catch(() => undefined)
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

  private async applyConnection(): Promise<void> {
    if (this.disposed) return
    const epoch = ++this.connectionEpoch
    this.connected = false
    this.connecting = false
    await this.transport.stop().catch(() => undefined)
    if (epoch !== this.connectionEpoch) return
    if (!this.stored.enabled || !this.stored.appId.trim() || !this.secret) {
      this.touch()
      this.emitStatus()
      return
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
      if (epoch !== this.connectionEpoch) return
      this.connecting = false
      this.connected = false
      this.lastError = this.describeError(error)
      this.touch()
      this.emitStatus()
    }
  }

  private handleTransportStatus(
    epoch: number,
    status: { state: 'connecting' | 'connected' | 'disconnected'; error?: string }
  ): void {
    if (epoch !== this.connectionEpoch || this.disposed) return
    if (status.state === 'connected') {
      this.connected = true
      this.connecting = false
      this.lastError = undefined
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
    if (!this.stored.enabled) return
    if (message.chatType !== 'p2p' || !message.senderIsUser || !message.senderOpenId) return
    if (!this.stored.ownerOpenId) {
      this.stored = {
        ...this.stored,
        ownerOpenId: message.senderOpenId,
        boundAt: this.now()
      }
      await this.persist().catch(() => undefined)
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
    if (message.senderOpenId !== this.stored.ownerOpenId) return
    if (message.messageId) {
      await this.transport.replyText({
        messageId: message.messageId,
        text: '请在决策卡片上选择或填写回答。'
      }).catch(() => undefined)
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
        await this.transport.updateCard({
          messageId: existing.messageId,
          card: buildResolvedCard(staleInput, { kind: 'stale' })
        }).catch(() => undefined)
      }
      this.sending.add(key)
      try {
        const sent = await this.transport.sendCard({
          openId: owner,
          card: buildAskCard(input),
          uuid: feishuAskUuid(task.id, ask.runId)
        })
        this.stored.cards[task.id] = {
          runId: ask.runId,
          toOpenId: owner,
          messageId: sent.messageId,
          state: 'sent',
          sentAt: now,
          ask: input
        }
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
        await this.persist().catch(() => undefined)
        continue
      }
      if (!mapping.messageId) continue
      if (!this.connected) {
        if (retryActive) needsRetry = true
        continue
      }
      const failures = this.updateFailures.get(taskId) ?? 0
      if (failures >= 3) {
        this.stored.cards[taskId] = { ...mapping, state: 'closed', resolvedAt: now }
        this.updateFailures.delete(taskId)
        await this.persist().catch(() => undefined)
        continue
      }
      const input = fallbackCardInput(taskId, mapping, task)
      try {
        await this.transport.updateCard({
          messageId: mapping.messageId,
          card: buildResolvedCard(input, task ? { kind: 'handled' } : { kind: 'deleted' })
        })
        this.stored.cards[taskId] = { ...mapping, state: 'closed', resolvedAt: now }
        this.updateFailures.delete(taskId)
        await this.persist().catch(() => undefined)
        this.touch()
        this.emitStatus()
      } catch (error) {
        this.updateFailures.set(taskId, failures + 1)
        this.lastError = this.describeError(error)
        needsRetry = true
        this.touch()
        this.emitStatus()
      }
    }

    if (needsRetry) this.scheduleRetry()
    else this.clearRetry()
  }

  private async handleCardAction(event: FeishuCardActionEvent): Promise<FeishuCardResponse> {
    try {
      const owner = this.stored.ownerOpenId
      if (!owner || event.operatorOpenId !== owner) {
        return { toast: { type: 'warning', content: '无权回答此问题' } }
      }
      const parsedValue = parseCardAction(event.actionValue)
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
        askedAt: ask.askedAt
      }
      const key = `${task.id}:${ask.runId}`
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
      return { toast: { type: 'error', content: this.describeError(error) } }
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
    this.stored.cards[action.taskId] = {
      runId: action.runId,
      toOpenId: this.stored.ownerOpenId,
      messageId: event.messageId || existing?.messageId || '',
      state: 'answered',
      answer: outcome.kind === 'choice' ? outcome.label : outcome.text,
      answerKind: outcome.kind,
      sentAt: existing?.sentAt ?? this.now(),
      resolvedAt: this.now(),
      ask: existing?.ask ?? input
    }
    await this.persist().catch(() => undefined)
    this.touch()
    this.emitStatus()
  }
}