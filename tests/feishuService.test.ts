import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActionResult, FeishuStatus, ScheduledTask } from '@shared/types'
import {
  FeishuConfigStore,
  defaultFeishuConfig,
  type SecretCipher,
  type StoredFeishuConfig
} from '../src/main/feishuConfig'
import { FeishuService } from '../src/main/feishu'
import type { ApprovalRequest } from '../src/main/approvalBroker'
import type {
  FeishuCardActionEvent,
  FeishuCredentials,
  FeishuIncomingMessage,
  FeishuRegistrationOptions,
  FeishuRegistrationResult,
  FeishuTransport,
  FeishuTransportHandlers
} from '../src/main/feishuTransport'
import { feishuAskUuid, type FeishuCard } from '../src/main/feishuCards'

const fakeCipher: SecretCipher = {
  async available() { return true },
  async encrypt(plain) { return Buffer.from(`enc:${plain}`).toString('base64') },
  async decrypt(encoded) {
    const value = Buffer.from(encoded, 'base64').toString('utf8')
    if (!value.startsWith('enc:')) throw new Error('corrupt')
    return value.slice(4)
  }
}

class FakeTransport implements FeishuTransport {
  handlers: FeishuTransportHandlers | null = null
  sent: Array<{ openId: string; card: FeishuCard; uuid: string }> = []
  attempted: Array<{ openId: string; card: FeishuCard; uuid: string }> = []
  updated: Array<{ messageId: string; card: FeishuCard }> = []
  replies: Array<{ messageId: string; text: string }> = []
  starts = 0
  startInputs: FeishuCredentials[] = []
  autoConnect = true
  startGate: Promise<void> | null = null
  onStartReached: (() => void) | null = null
  stopGate: Promise<void> | null = null
  onStopReached: (() => void) | null = null
  failSends = false
  failUpdates = false
  failStart = false
  nextMessageId = 1
  private uuidToMessageId = new Map<string, string>()

  async start(credentials: FeishuCredentials, handlers: FeishuTransportHandlers): Promise<void> {
    this.starts += 1
    this.startInputs.push({ ...credentials })
    if (this.failStart) throw new Error('start failed')
    this.handlers = handlers
    handlers.onStatus({ state: this.autoConnect ? 'connected' : 'connecting' })
    this.onStartReached?.()
    if (this.startGate) await this.startGate
  }
  async stop(): Promise<void> {
    this.onStopReached?.()
    if (this.stopGate) await this.stopGate
    this.handlers = null
  }
  async sendCard(input: { openId: string; card: FeishuCard; uuid: string }) {
    this.attempted.push(input)
    if (this.failSends) throw new Error('send failed')
    const existing = this.uuidToMessageId.get(input.uuid)
    if (existing) return { messageId: existing }
    this.sent.push(input)
    const messageId = `om_${this.nextMessageId++}`
    this.uuidToMessageId.set(input.uuid, messageId)
    return { messageId }
  }
  async updateCard(input: { messageId: string; card: FeishuCard }) {
    if (this.failUpdates) throw new Error('update failed')
    this.updated.push(input)
  }
  async replyText(input: { messageId: string; text: string }) { this.replies.push(input) }
  message(message: FeishuIncomingMessage) { return this.handlers?.onMessage(message) }
  action(event: FeishuCardActionEvent) {
    if (!this.handlers) throw new Error('transport not started')
    return this.handlers.onCardAction(event)
  }
  status(state: 'connecting' | 'connected' | 'disconnected', error?: string) {
    this.handlers?.onStatus({ state, error })
  }
}

function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: 'task-1',
    name: '每日检查',
    enabled: true,
    projectPath: 'E:\\repo\\app',
    type: 'claude',
    prompt: 'check',
    permissionMode: 'plan',
    schedule: { kind: 'interval', minutes: 60 },
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

const PENDING = {
  runId: 'run-1',
  sessionId: 'session-1',
  title: '选哪个',
  text: '请选择一个方案',
  options: ['方案 A', '推荐 方案 B'],
  askedAt: 1000
}

const dirs: string[] = []
const services: FeishuService[] = []

afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

interface SetupOptions {
  now?: () => number
  retryMs?: number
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
}

async function setup(options: SetupOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'csm-feishu-'))
  dirs.push(dir)
  const config = new FeishuConfigStore(dir, fakeCipher)
  const transport = new FakeTransport()
  const tasks: ScheduledTask[] = []
  const calls: Array<{ id: string; answer: { choice?: number; text?: string } }> = []
  let answerResult: ActionResult = { ok: true }
  let answerHook: (() => Promise<void>) | null = null
  let registerImpl: ((options: FeishuRegistrationOptions) => Promise<FeishuRegistrationResult>) | null = null
  const source = {
    list: () => tasks,
    answerAsk: async (id: string, answer: { choice?: number; text?: string }) => {
      calls.push({ id, answer })
      if (answerHook) await answerHook()
      if (!answerResult.ok) return answerResult
      const task = tasks.find((item) => item.id === id)
      if (task) delete task.pendingAsk
      return answerResult
    }
  }
  const statuses: FeishuStatus[] = []
  const qr: Array<{ state: string; url?: string; message?: string }> = []
  const service = new FeishuService({
    config,
    tasks: source,
    transport,
    registerApp: (registerOptions) => {
      if (!registerImpl) throw new Error('registerApp not stubbed')
      return registerImpl(registerOptions)
    },
    ...(options.approvals ? { approvals: options.approvals } : {}),
    ...(options.isAwayMode ? { isAwayMode: options.isAwayMode } : {}),
    ...(options.onInteractiveAnswer ? { onInteractiveAnswer: options.onInteractiveAnswer } : {}),
    now: options.now,
    retryMs: options.retryMs ?? 60_000,
    onChange: (status) => statuses.push(status),
    onQrChange: (info) => qr.push(info)
  })
  services.push(service)
  return {
    dir,
    config,
    transport,
    tasks,
    calls,
    statuses,
    qr,
    service,
    setAnswerResult: (result: ActionResult) => { answerResult = result },
    setAnswerHook: (fn: (() => Promise<void>) | null) => { answerHook = fn },
    setRegister: (fn: (options: FeishuRegistrationOptions) => Promise<FeishuRegistrationResult>) => {
      registerImpl = fn
    }
  }
}

async function connected(options: SetupOptions = {}) {
  const ctx = await setup(options)
  await ctx.service.initialize()
  await ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
  await ctx.transport.message({
    chatType: 'p2p',
    senderOpenId: 'ou_owner',
    senderIsUser: true,
    messageId: 'm_bind',
    chatId: 'c_1',
    text: 'hi'
  })
  return ctx
}

describe('FeishuService core', () => {
  it('saves credentials encrypted and starts the long connection', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    expect(ctx.service.status().enabled).toBe(false)
    const status = await ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
    expect(status.enabled).toBe(true)
    expect(status.configured).toBe(true)
    expect(status.hasSecret).toBe(true)
    expect(status.connected).toBe(true)
    expect(status.askRoutingActive).toBe(true)
    const stored = await ctx.config.read()
    expect(stored.secret).not.toContain('sec_1')
    expect(ctx.transport.starts).toBe(1)
    await ctx.service.updateConfig({ enabled: false })
    expect(ctx.service.status().askRoutingActive).toBe(false)
    expect(ctx.transport.handlers).toBeNull()
  })

  it('loads saved config before a concurrent update writes', async () => {
    const ctx = await setup()
    await ctx.config.write({
      ...defaultFeishuConfig(),
      enabled: true,
      appId: 'cli_old',
      secret: await ctx.config.encryptSecret('sec_old'),
      ownerOpenId: 'ou_old',
      boundAt: 123,
      cards: {
        'task-old': {
          runId: 'run-old',
          toOpenId: 'ou_old',
          messageId: 'om_old',
          state: 'sent',
          sentAt: 1
        }
      }
    })
    const originalRead = ctx.config.read.bind(ctx.config)
    const spy = vi.spyOn(ctx.config, 'read').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return originalRead()
    })
    try {
      const init = ctx.service.initialize()
      const update = ctx.service.updateConfig({ appId: 'cli_new' })
      await Promise.all([init, update])
    } finally {
      spy.mockRestore()
    }
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_new')
    expect(stored.ownerOpenId).toBe('')
    expect(stored.boundAt).toBe(0)
    expect(stored.cards).toEqual({})
    expect(stored.secret).not.toBe('')
    expect(stored.secret).not.toContain('sec_old')
    expect(ctx.service.status()).toMatchObject({
      appId: 'cli_new',
      ownerBound: false,
      configured: true,
      askRoutingActive: true
    })
    expect(ctx.service.status().ownerOpenId).toBeUndefined()
  })

  it('keeps the stored secret when appSecret is omitted or empty', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    await ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
    await ctx.service.updateConfig({ appId: 'cli_2', appSecret: '' })
    const stored = await ctx.config.read()
    expect(stored.secret).not.toBe('')
    expect(stored.appId).toBe('cli_2')
    expect(ctx.service.status().configured).toBe(true)
    await ctx.service.updateConfig({ appId: 'cli_3', appSecret: '   ' })
    const afterWhitespace = await ctx.config.read()
    expect(afterWhitespace.secret).toBe(stored.secret)
    expect(afterWhitespace.appId).toBe('cli_3')
    expect(ctx.service.status().configured).toBe(true)
  })

  it('clears owner binding, card mappings and reconnects when appId changes', async () => {
    const ctx = await connected({ now: () => 5000 })
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    await waitFor(() => ctx.transport.sent.length === 1)
    const before = await ctx.config.read()
    expect(before.ownerOpenId).toBe('ou_owner')
    expect(before.boundAt).toBe(5000)
    expect(before.cards['task-1']?.messageId).toBeTruthy()
    const startsBefore = ctx.transport.starts

    const status = await ctx.service.updateConfig({ appId: 'cli_2' })
    expect(status.appId).toBe('cli_2')
    expect(status.ownerBound).toBe(false)
    expect(status.ownerOpenId).toBeUndefined()
    expect(status.connected).toBe(true)
    expect(ctx.transport.starts).toBe(startsBefore + 1)
    expect(ctx.transport.startInputs.at(-1)).toEqual({ appId: 'cli_2', appSecret: 'sec_1' })
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_2')
    expect(stored.ownerOpenId).toBe('')
    expect(stored.boundAt).toBe(0)
    expect(stored.cards).toEqual({})
  })

  it('keeps owner binding and card mappings when only the secret changes', async () => {
    const ctx = await connected({ now: () => 6000 })
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    await waitFor(() => ctx.transport.sent.length === 1)
    const before = await ctx.config.read()
    expect(before.ownerOpenId).toBe('ou_owner')
    expect(before.boundAt).toBe(6000)
    expect(before.cards['task-1']?.messageId).toBeTruthy()
    const startsBefore = ctx.transport.starts

    const status = await ctx.service.updateConfig({ appSecret: 'sec_2' })
    expect(status.appId).toBe('cli_1')
    expect(status.ownerOpenId).toBe('ou_owner')
    expect(status.ownerBound).toBe(true)
    expect(status.connected).toBe(true)
    expect(ctx.transport.starts).toBe(startsBefore + 1)
    expect(ctx.transport.startInputs.at(-1)).toEqual({ appId: 'cli_1', appSecret: 'sec_2' })
    const stored = await ctx.config.read()
    expect(stored.ownerOpenId).toBe('ou_owner')
    expect(stored.boundAt).toBe(6000)
    expect(stored.cards['task-1']?.messageId).toBe(before.cards['task-1']?.messageId)
    expect(await ctx.config.decryptSecret(stored.secret)).toBe('sec_2')
  })

  it('stores and connects with a trimmed app secret', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const status = await ctx.service.updateConfig({
      enabled: true,
      appId: 'cli_1',
      appSecret: '  sec_padded  '
    })
    expect(status.configured).toBe(true)
    expect(status.connected).toBe(true)
    expect(ctx.transport.startInputs.at(-1)).toEqual({ appId: 'cli_1', appSecret: 'sec_padded' })
    const stored = await ctx.config.read()
    expect(await ctx.config.decryptSecret(stored.secret)).toBe('sec_padded')
  })

  it('does not restart the connection when config changes are not connection-related', async () => {
    const ctx = await connected()
    const startsBefore = ctx.transport.starts
    const statusesBefore = ctx.statuses.length
    const status = await ctx.service.updateConfig({ appId: '  cli_1  ', enabled: true })
    expect(status.connected).toBe(true)
    expect(status.ownerOpenId).toBe('ou_owner')
    expect(ctx.transport.starts).toBe(startsBefore)
    expect(ctx.statuses.length).toBeGreaterThan(statusesBefore)
  })

  it('restores owner binding and card mappings when persisting an appId change fails', async () => {
    const ctx = await connected({ now: () => 7000 })
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    await waitFor(() => ctx.transport.sent.length === 1)
    const before = await ctx.config.read()
    expect(before.ownerOpenId).toBe('ou_owner')
    expect(before.cards['task-1']?.messageId).toBeTruthy()
    const originalWrite = ctx.config.write.bind(ctx.config)
    let failNext = true
    ctx.config.write = async (config) => {
      if (failNext) {
        failNext = false
        throw new Error('disk full')
      }
      await originalWrite(config)
    }
    await expect(ctx.service.updateConfig({ appId: 'cli_2' })).rejects.toThrow('disk full')
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_1')
    expect(status.ownerOpenId).toBe('ou_owner')
    expect(status.ownerBound).toBe(true)
    expect(status.connected).toBe(true)
    expect(await ctx.config.read()).toEqual(before)
    await ctx.service.updateConfig({})
    expect(await ctx.config.read()).toEqual(before)
  })

  it('binds the owner from the first private user message and ignores others', async () => {
    const ctx = await connected()
    expect(ctx.service.status().ownerOpenId).toBe('ou_owner')
    expect(ctx.transport.replies[0]?.text).toContain('绑定成功')

    await ctx.transport.message({
      chatType: 'group',
      senderOpenId: 'ou_other',
      senderIsUser: true,
      messageId: 'm_group',
      chatId: 'g_1',
      text: 'hi'
    })
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_other',
      senderIsUser: true,
      messageId: 'm_other',
      chatId: 'c_2',
      text: 'hi'
    })
    expect(ctx.service.status().ownerOpenId).toBe('ou_owner')
    expect(ctx.transport.replies).toHaveLength(1)

    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      senderIsUser: true,
      messageId: 'm_owner',
      chatId: 'c_1',
      text: 'hello'
    })
    expect(ctx.transport.replies.at(-1)?.text).toContain('请在决策卡片上选择或填写回答')
  })

  it('does not bind when the first private message comes from a bot', async () => {
    const ctx = await connected()
    await ctx.service.resetBinding()
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_bot',
      senderIsUser: false,
      messageId: 'm_bot',
      chatId: 'c_bot',
      text: 'hi'
    })
    expect(ctx.service.status().ownerBound).toBe(false)
  })

  it('sends one card per pending ask and dedupes repeated reconciles', async () => {
    const ctx = await connected()
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
    expect(ctx.transport.sent[0].openId).toBe('ou_owner')
    expect(ctx.transport.sent[0].card).toBeTruthy()
    expect(JSON.stringify(ctx.transport.sent[0].card)).toContain('选哪个')
    expect(ctx.transport.sent[0].uuid).toMatch(/^[0-9a-f]{40}$/)
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].state).toBe('sent')
    expect(stored.cards['task-1'].ask?.title).toBe('选哪个')
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
  })

  it('sends cards with the task feishu tag and header color and preserves them in the snapshot', async () => {
    const ctx = await connected()
    ctx.tasks.push(makeTask({
      pendingAsk: { ...PENDING },
      feishuTag: '生产巡检',
      feishuColor: 'orange'
    }))
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
    const header = ctx.transport.sent[0].card.header as {
      title: { content: string }
      template: string
    }
    expect(header.title.content).toBe('【生产巡检】选哪个')
    expect(header.template).toBe('orange')
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].ask?.tag).toBe('生产巡检')
    expect(stored.cards['task-1'].ask?.color).toBe('orange')
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    const resolvedHeader = response.card?.header as { title: { content: string }; template: string }
    expect(resolvedHeader.title.content).toBe('【生产巡检】选哪个')
    expect(resolvedHeader.template).toBe('green')
  })

  it('keeps the pending ask while disconnected and sends after reconnect', async () => {
    const ctx = await connected()
    ctx.transport.status('disconnected', 'network down')
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(0)
    expect(ctx.service.status().connected).toBe(false)
    ctx.transport.status('connected')
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
  })

  it('reports connecting instead of connected while reconnecting', async () => {
    const ctx = await connected()
    expect(ctx.service.status().connected).toBe(true)
    expect(ctx.service.status().connecting).toBe(false)
    ctx.transport.status('connecting')
    expect(ctx.service.status().connected).toBe(false)
    expect(ctx.service.status().connecting).toBe(true)
    ctx.transport.status('connected')
    expect(ctx.service.status().connected).toBe(true)
    expect(ctx.service.status().connecting).toBe(false)
  })

  it('retries a failed send after the retry interval', async () => {
    let now = 10_000
    const ctx = await connected({ now: () => now, retryMs: 1_000 })
    ctx.transport.failSends = true
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(0)
    expect((await ctx.config.read()).cards['task-1'].state).toBe('failed')
    ctx.transport.failSends = false
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(0)
    now += 1_000
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
    expect(ctx.transport.sent[0].uuid).toBe(ctx.transport.attempted[0].uuid)
    expect((await ctx.config.read()).cards['task-1'].state).toBe('sent')
  })

  it('reuses the idempotency uuid for the same owner and dedupes duplicate sends', async () => {
    let now = 10_000
    const ctx = await connected({ now: () => now, retryMs: 1_000 })
    ctx.transport.failSends = true
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    expect(ctx.transport.attempted).toHaveLength(1)
    ctx.transport.failSends = false
    now += 1_000
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
    expect(ctx.transport.sent[0].uuid).toBe(ctx.transport.attempted[0].uuid)
    const first = await ctx.transport.sendCard({
      openId: 'ou_owner',
      card: { schema: '2.0' },
      uuid: ctx.transport.sent[0].uuid
    })
    expect(first.messageId).toBe('om_1')
    expect(ctx.transport.sent).toHaveLength(1)
  })

  it('auto-retries a failed send on the retry timer', async () => {
    let now = 10_000
    const ctx = await connected({ now: () => now, retryMs: 10 })
    ctx.transport.failSends = true
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1'].state).toBe('failed')
    ctx.transport.failSends = false
    now += 10
    let state = 'failed'
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      state = (await ctx.config.read()).cards['task-1']?.state ?? ''
      if (state === 'sent' && ctx.transport.sent.length === 1) break
    }
    expect(ctx.transport.sent).toHaveLength(1)
    expect(state).toBe('sent')
  })

  it('closes the card when the ask is answered or ignored in the app', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    delete task.pendingAsk
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(ctx.transport.updated[0].messageId).toBe('om_1')
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('已在应用内处理')
    expect((await ctx.config.read()).cards['task-1'].state).toBe('closed')
  })

  it('marks the card as deleted when the task is removed', async () => {
    const ctx = await connected()
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    ctx.tasks.splice(0)
    await ctx.service.reconcile()
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('任务已删除或问题已失效')
  })

  it('restores mappings after restart without resending and closes old cards', async () => {
    const first = await connected()
    first.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await first.service.reconcile()
    await first.service.dispose()

    const transport = new FakeTransport()
    const store = new FeishuConfigStore(first.dir, fakeCipher)
    const tasks = [makeTask({ pendingAsk: { ...PENDING } })]
    const service = new FeishuService({
      config: store,
      tasks: { list: () => tasks, answerAsk: async () => ({ ok: true }) },
      transport
    })
    services.push(service)
    await service.initialize()
    await service.reconcile()
    expect(transport.sent).toHaveLength(0)
    delete tasks[0].pendingAsk
    await service.reconcile()
    expect(transport.updated).toHaveLength(1)
    expect(JSON.stringify(transport.updated[0].card)).toContain('已在应用内处理')
  })

  it('resends pending cards to a newly bound owner after reset', async () => {
    const ctx = await connected()
    ctx.tasks.push(makeTask({ pendingAsk: { ...PENDING } }))
    await ctx.service.reconcile()
    await ctx.service.resetBinding()
    expect(ctx.service.status().ownerBound).toBe(false)
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_new',
      senderIsUser: true,
      messageId: 'm_new',
      chatId: 'c_new',
      text: 'bind'
    })
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(2)
    expect(ctx.transport.sent[1].openId).toBe('ou_new')
    expect(ctx.transport.sent[1].uuid).not.toBe(ctx.transport.sent[0].uuid)
    expect(JSON.stringify(ctx.transport.updated.at(-1)?.card)).toContain('该问题已处理或已失效')
  })

  it('closes a failed card with a previous messageId when the pending ask disappears', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    await ctx.service.resetBinding()
    ctx.transport.failSends = true
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_new',
      senderIsUser: true,
      messageId: 'm_new',
      chatId: 'c_new',
      text: 'bind'
    })
    await ctx.service.reconcile()
    const failed = (await ctx.config.read()).cards['task-1']
    expect(failed).toMatchObject({ state: 'failed', messageId: 'om_1', toOpenId: 'ou_new' })
    ctx.transport.failSends = false
    delete task.pendingAsk
    await ctx.service.reconcile()
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].state).toBe('closed')
    expect(ctx.transport.updated.at(-1)?.messageId).toBe('om_1')
    expect(JSON.stringify(ctx.transport.updated.at(-1)?.card)).toContain('已在应用内处理')
  })

  it('caps failed card updates and closes a failed mapping after three failures', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    await ctx.service.resetBinding()
    ctx.transport.failSends = true
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_new',
      senderIsUser: true,
      messageId: 'm_new',
      chatId: 'c_new',
      text: 'bind'
    })
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1']).toMatchObject({
      state: 'failed',
      messageId: 'om_1'
    })
    ctx.transport.failSends = false
    ctx.transport.failUpdates = true
    delete task.pendingAsk
    await ctx.service.reconcile()
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1'].state).toBe('failed')
    await ctx.service.reconcile()
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].state).toBe('closed')
    ctx.transport.failUpdates = false
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1'].state).toBe('closed')
  })

  it('sends a test card only when enabled, connected and bound', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    expect((await ctx.service.sendTest()).ok).toBe(false)
    await ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
    expect((await ctx.service.sendTest()).ok).toBe(false)
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      senderIsUser: true,
      messageId: 'm_bind',
      chatId: 'c_1',
      text: 'hi'
    })
    expect((await ctx.service.sendTest()).ok).toBe(true)
    expect(JSON.stringify(ctx.transport.sent[0].card)).toContain('飞书决策链路测试')
  })

  it('clears lastError after sendTest succeeds', async () => {
    const ctx = await connected()
    ctx.transport.failSends = true
    expect((await ctx.service.sendTest()).ok).toBe(false)
    expect(ctx.service.status().lastError).toContain('send failed')
    ctx.transport.failSends = false
    expect((await ctx.service.sendTest()).ok).toBe(true)
    expect(ctx.service.status().lastError).toBeUndefined()
  })

  it('marks the old card stale and sends a new card when the run changes', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(1)
    task.pendingAsk = { ...PENDING, runId: 'run-2' }
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(ctx.transport.updated[0].messageId).toBe('om_1')
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('该问题已处理或已失效')
    expect(ctx.transport.sent).toHaveLength(2)
    const stored = await ctx.config.read()
    expect(stored.cards['task-1']).toMatchObject({
      runId: 'run-2',
      messageId: 'om_2',
      state: 'sent'
    })
  })

  it('retries a failed stale card update on the next reconcile', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    ctx.transport.failUpdates = true
    task.pendingAsk = { ...PENDING, runId: 'run-2' }
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(2)
    expect(ctx.transport.updated).toHaveLength(0)
    expect((await ctx.config.read()).cards['task-1'].messageId).toBe('om_2')
    ctx.transport.failUpdates = false
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(ctx.transport.updated[0].messageId).toBe('om_1')
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('该问题已处理或已失效')
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
  })

  it('stops retrying a stale card update after three failures', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    ctx.transport.failUpdates = true
    task.pendingAsk = { ...PENDING, runId: 'run-2' }
    await ctx.service.reconcile()
    await ctx.service.reconcile()
    await ctx.service.reconcile()
    expect(ctx.transport.sent).toHaveLength(2)
    expect(ctx.transport.updated).toHaveLength(0)
    ctx.transport.failUpdates = false
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
  })

  it('retries a failed card close on the next reconcile', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    delete task.pendingAsk
    ctx.transport.failUpdates = true
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
    expect((await ctx.config.read()).cards['task-1'].state).toBe('sent')
    ctx.transport.failUpdates = false
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('已在应用内处理')
    expect((await ctx.config.read()).cards['task-1'].state).toBe('closed')
  })

  it('closes the mapping after three failed card updates without further retries', async () => {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    delete task.pendingAsk
    ctx.transport.failUpdates = true
    await ctx.service.reconcile()
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1'].state).toBe('sent')
    await ctx.service.reconcile()
    expect((await ctx.config.read()).cards['task-1'].state).toBe('closed')
    expect(ctx.transport.updated).toHaveLength(0)
    ctx.transport.failUpdates = false
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
  })

  it('reports an invalid stored secret as unconfigured with lastError', async () => {
    const ctx = await setup()
    await ctx.config.write({
      ...defaultFeishuConfig(),
      enabled: true,
      appId: 'cli_1',
      secret: Buffer.from('not-encrypted').toString('base64')
    })
    await ctx.service.initialize()
    const status = ctx.service.status()
    expect(status.enabled).toBe(true)
    expect(status.hasSecret).toBe(true)
    expect(status.configured).toBe(false)
    expect(status.askRoutingActive).toBe(false)
    expect(status.connected).toBe(false)
    expect(status.lastError).toContain('凭证读取失败')
    expect(ctx.transport.starts).toBe(0)
  })

  it('records the error and stays disconnected when transport.start throws', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.failStart = true
    const status = await ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
    expect(status.enabled).toBe(true)
    expect(status.configured).toBe(true)
    expect(status.connected).toBe(false)
    expect(status.connecting).toBe(false)
    expect(status.lastError).toContain('start failed')
    expect(ctx.transport.handlers).toBeNull()
  })

  it('rolls back credential changes when persisting fails', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const originalWrite = ctx.config.write.bind(ctx.config)
    let failNext = true
    ctx.config.write = async (config) => {
      if (failNext) {
        failNext = false
        throw new Error('disk full')
      }
      await originalWrite(config)
    }
    await expect(
      ctx.service.updateConfig({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' })
    ).rejects.toThrow('disk full')
    const status = ctx.service.status()
    expect(status.enabled).toBe(false)
    expect(status.configured).toBe(false)
    expect(status.askRoutingActive).toBe(false)
    expect(status.connected).toBe(false)
    expect(ctx.transport.starts).toBe(0)
    const stored = await ctx.config.read()
    expect(stored.enabled).toBe(false)
    expect(stored.secret).toBe('')
  })
})

describe('FeishuService card actions', () => {
  async function withAsk() {
    const ctx = await connected()
    const task = makeTask({ pendingAsk: { ...PENDING } })
    ctx.tasks.push(task)
    await ctx.service.reconcile()
    return { ...ctx, task }
  }

  it('answers with a choice and returns the resolved card', async () => {
    const ctx = await withAsk()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 1 }
    })
    expect(ctx.calls).toEqual([{ id: 'task-1', answer: { choice: 1 } }])
    expect(response.toast?.type).toBe('success')
    expect(JSON.stringify(response.card)).toContain('你选择了「推荐 方案 B」')
    const stored = await ctx.config.read()
    expect(stored.cards['task-1']).toMatchObject({
      state: 'answered',
      answer: '推荐 方案 B',
      answerKind: 'choice'
    })
  })

  it('answers with trimmed text from the card form', async () => {
    const ctx = await withAsk()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: undefined,
      actionName: 'feishu_text_submit__task-1__run-1',
      formValue: { answer: '  自定义回答  ' }
    })
    expect(ctx.calls).toEqual([{ id: 'task-1', answer: { text: '自定义回答' } }])
    expect(JSON.stringify(response.card)).toContain('已提交回答：自定义回答')
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].answerKind).toBe('text')
    expect(stored.cards['task-1'].answer).toBe('自定义回答')
  })

  it('rejects operators who are not the bound owner', async () => {
    const ctx = await withAsk()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_stranger',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    expect(response.toast?.content).toContain('无权回答')
    expect(response.card).toBeUndefined()
    expect(ctx.calls).toHaveLength(0)
  })

  it('rejects stale actions and returns the last resolved card', async () => {
    const ctx = await withAsk()
    await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    const stale = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 1 }
    })
    expect(stale.toast?.content).toBe('该问题已处理')
    expect(JSON.stringify(stale.card)).toContain('你选择了「方案 A」')
    expect(ctx.calls).toHaveLength(1)
  })

  it('keeps the card retryable when answerAsk fails', async () => {
    const ctx = await withAsk()
    ctx.setAnswerResult({ ok: false, message: '该会话正在终端中打开，请关闭该对话标签后再回答' })
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    expect(response.toast?.type).toBe('error')
    expect(response.toast?.content).toContain('终端中打开')
    expect(response.card).toBeUndefined()
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].state).toBe('sent')
  })

  it('rejects empty text, invalid choices and malformed actions', async () => {
    const ctx = await withAsk()
    const empty = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: undefined,
      actionName: 'feishu_text_submit__task-1__run-1',
      formValue: { answer: '   ' }
    })
    expect(empty.toast?.content).toContain('请填写回答内容')
    const badChoice = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 3 }
    })
    expect(badChoice.toast?.content).toContain('无效的选项')
    const malformed = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { kind: 'nope' }
    })
    expect(malformed.toast?.content).toContain('无效的操作')
    expect(ctx.calls).toHaveLength(0)
  })

  it('handles the test card for the owner only', async () => {
    const ctx = await connected()
    const ok = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_test',
      actionValue: { v: 1, kind: 'test' }
    })
    expect(ok.toast?.content).toBe('链路正常')
    expect(JSON.stringify(ok.card)).toContain('已收到你的确认')
    const denied = await ctx.transport.action({
      operatorOpenId: 'ou_stranger',
      messageId: 'om_test',
      actionValue: { v: 1, kind: 'test' }
    })
    expect(denied.toast?.content).toContain('无权回答')
  })

  it('guards in-flight answers during reconcile and duplicate clicks', async () => {
    const ctx = await withAsk()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    ctx.setAnswerHook(() => gate)
    const first = ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    await Promise.resolve()
    expect(ctx.calls).toHaveLength(1)
    const duplicate = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 1 }
    })
    expect(duplicate.toast?.content).toContain('正在提交')
    expect(ctx.calls).toHaveLength(1)
    delete ctx.task.pendingAsk
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
    expect((await ctx.config.read()).cards['task-1'].state).toBe('sent')
    release()
    const response = await first
    expect(response.toast?.type).toBe('success')
    expect(ctx.calls).toEqual([{ id: 'task-1', answer: { choice: 0 } }])
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
    expect((await ctx.config.read()).cards['task-1'].state).toBe('answered')
  })

  it('records unexpected action errors and returns a generic toast', async () => {
    const ctx = await withAsk()
    ctx.setAnswerHook(async () => { throw new Error('boom secret detail') })
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-1', kind: 'choice', index: 0 }
    })
    expect(response.toast?.type).toBe('error')
    expect(response.toast?.content).toBe('处理失败，请稍后重试')
    expect(response.toast?.content).not.toContain('boom')
    expect(ctx.service.status().lastError).toBe('boom secret detail')
    expect((await ctx.config.read()).cards['task-1'].state).toBe('sent')
  })

  it('does not reuse card fields from a different run when recording an answer', async () => {
    const ctx = await withAsk()
    ctx.task.pendingAsk = { ...PENDING, runId: 'run-2' }
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: '',
      actionValue: { v: 1, taskId: 'task-1', runId: 'run-2', kind: 'choice', index: 0 }
    })
    expect(response.toast?.type).toBe('success')
    const stored = await ctx.config.read()
    expect(stored.cards['task-1'].runId).toBe('run-2')
    expect(stored.cards['task-1'].messageId).toBe('')
    expect(stored.cards['task-1'].ask?.runId).toBe('run-2')
  })
})

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for Feishu state')
}

describe('FeishuService QR registration', () => {
  async function seedConfig(
    ctx: Awaited<ReturnType<typeof setup>>,
    overrides: Partial<StoredFeishuConfig> = {}
  ): Promise<void> {
    await ctx.config.write({
      ...defaultFeishuConfig(),
      enabled: true,
      appId: 'cli_old',
      secret: await ctx.config.encryptSecret('sec_old'),
      ownerOpenId: 'ou_old',
      boundAt: 123,
      cards: {
        'task-old': {
          runId: 'run-old',
          toOpenId: 'ou_old',
          messageId: 'om_old',
          state: 'sent',
          sentAt: 1
        }
      },
      ...overrides
    })
    await ctx.service.initialize()
  }

  it('saves credentials and binds the owner after registration succeeds', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr', expireIn: 600 })
      options.onStatus({ status: 'polling' })
      return { appId: 'cli_new', appSecret: 'sec_new', ownerOpenId: 'ou_boss' }
    })
    const info = await ctx.service.startRegister()
    expect(info.state).toBe('waiting')
    await waitFor(() => ctx.service.status().enabled && ctx.service.status().connected)
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_new')
    expect(status.ownerOpenId).toBe('ou_boss')
    expect(status.askRoutingActive).toBe(true)
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_new',
      appSecret: 'sec_new'
    })
    const stored = await ctx.config.read()
    expect(stored.secret).not.toContain('sec_new')
    expect(ctx.qr.some((item) => item.url === 'https://example.test/qr')).toBe(true)
    expect(ctx.qr.at(-1)?.state).toBe('success')
  })

  it('trims registration credentials before storing and connecting', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-trimmed', expireIn: 600 })
      return { appId: ' cli_trimmed ', appSecret: '  sec_trimmed  ', ownerOpenId: ' ou_trimmed ' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'success' && ctx.service.status().connected)
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_trimmed',
      appSecret: 'sec_trimmed'
    })
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_trimmed')
    expect(stored.ownerOpenId).toBe('ou_trimmed')
    expect(await ctx.config.decryptSecret(stored.secret)).toBe('sec_trimmed')
  })

  it('leaves the owner unbound when registration does not return open_id', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr2', expireIn: 600 })
      return { appId: 'cli_new2', appSecret: 'sec_new2' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.service.status().enabled && ctx.service.status().connected)
    expect(ctx.service.status().ownerBound).toBe(false)
    await ctx.transport.message({
      chatType: 'p2p',
      senderOpenId: 'ou_boss2',
      senderIsUser: true,
      messageId: 'm_boss2',
      chatId: 'c_boss2',
      text: 'hi'
    })
    expect(ctx.service.status().ownerOpenId).toBe('ou_boss2')
  })

  it('maps registration errors without touching existing config', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr3', expireIn: 600 })
      throw Object.assign(new Error('denied'), { code: 'access_denied', description: '用户拒绝' })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toContain('你拒绝了授权')
    expect(ctx.service.status().enabled).toBe(false)
    expect(ctx.transport.starts).toBe(0)
  })

  it('aborts the in-flight registration when cancelled', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const captured: { options?: FeishuRegistrationOptions } = {}
    ctx.setRegister((options) => {
      captured.options = options
      options.onQrCode({ url: 'https://example.test/qr4', expireIn: 600 })
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { code: 'abort' }))
        )
      })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.some((item) => item.url === 'https://example.test/qr4'))
    const cancelled = await ctx.service.cancelRegister()
    expect(cancelled.state).toBe('cancelled')
    expect(captured.options?.signal.aborted).toBe(true)
  })

  it('aborts a pending QR registration when updateConfig saves manual credentials', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const captured: {
      options?: FeishuRegistrationOptions
      resolve?: (result: FeishuRegistrationResult) => void
    } = {}
    ctx.setRegister((options) => {
      captured.options = options
      options.onQrCode({ url: 'https://example.test/qr-manual', expireIn: 600 })
      return new Promise<FeishuRegistrationResult>((resolve) => {
        captured.resolve = resolve
      })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.some((item) => item.url === 'https://example.test/qr-manual'))
    const status = await ctx.service.updateConfig({
      enabled: true,
      appId: 'cli_manual',
      appSecret: 'sec_manual'
    })
    expect(captured.options?.signal.aborted).toBe(true)
    expect(ctx.qr.at(-1)).toEqual({
      state: 'cancelled',
      message: '连接配置已更新，已结束本次扫码等待'
    })
    expect(status.appId).toBe('cli_manual')
    expect(status.configured).toBe(true)
    expect(status.connected).toBe(true)
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_manual',
      appSecret: 'sec_manual'
    })
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_manual')
    expect(stored.secret).not.toContain('sec_manual')
    expect(await ctx.config.decryptSecret(stored.secret)).toBe('sec_manual')

    captured.resolve?.({ appId: 'cli_qr_late', appSecret: 'sec_qr_late', ownerOpenId: 'ou_late' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.service.status().appId).toBe('cli_manual')
    expect(ctx.service.status().ownerBound).toBe(false)
    expect(ctx.service.status().connected).toBe(true)
    expect(ctx.qr.some((item) => item.state === 'success' || item.state === 'error')).toBe(false)
    expect((await ctx.config.read()).appId).toBe('cli_manual')
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_manual',
      appSecret: 'sec_manual'
    })
  })

  it('ignores a late registration rejection after updateConfig aborted it', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const captured: {
      options?: FeishuRegistrationOptions
      reject?: (error: unknown) => void
    } = {}
    ctx.setRegister((options) => {
      captured.options = options
      options.onQrCode({ url: 'https://example.test/qr-manual-reject', expireIn: 600 })
      return new Promise<FeishuRegistrationResult>((_resolve, reject) => {
        captured.reject = reject
      })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.some((item) => item.url === 'https://example.test/qr-manual-reject'))
    await ctx.service.updateConfig({
      enabled: true,
      appId: 'cli_manual_reject',
      appSecret: 'sec_manual_reject'
    })
    expect(captured.options?.signal.aborted).toBe(true)
    const qrCount = ctx.qr.length
    captured.reject?.(Object.assign(new Error('late abort'), { code: 'access_denied', description: '用户拒绝' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.qr.length).toBe(qrCount)
    expect(ctx.qr.at(-1)).toEqual({
      state: 'cancelled',
      message: '连接配置已更新，已结束本次扫码等待'
    })
    expect(ctx.service.status().appId).toBe('cli_manual_reject')
    expect((await ctx.config.read()).appId).toBe('cli_manual_reject')
  })

  it('aborts a pending QR registration when resetBinding runs', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const captured: {
      options?: FeishuRegistrationOptions
      resolve?: (result: FeishuRegistrationResult) => void
    } = {}
    ctx.setRegister((options) => {
      captured.options = options
      options.onQrCode({ url: 'https://example.test/qr-reset', expireIn: 600 })
      return new Promise<FeishuRegistrationResult>((resolve) => {
        captured.resolve = resolve
      })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.some((item) => item.url === 'https://example.test/qr-reset'))
    const status = await ctx.service.resetBinding()
    expect(captured.options?.signal.aborted).toBe(true)
    expect(ctx.qr.at(-1)).toEqual({
      state: 'cancelled',
      message: '连接配置已更新，已结束本次扫码等待'
    })
    expect(status.appId).toBe('cli_old')
    expect(status.ownerBound).toBe(false)

    captured.resolve?.({ appId: 'cli_late', appSecret: 'sec_late', ownerOpenId: 'ou_late' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_old')
    expect(stored.ownerOpenId).toBe('')
    expect(ctx.qr.some((item) => item.state === 'success' || item.state === 'error')).toBe(false)
  })

  it('clears previous owner binding and card mappings when signing up a new app without open_id', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    expect(ctx.service.status().ownerBound).toBe(true)
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-new-ownerless', expireIn: 600 })
      return { appId: 'cli_new_ownerless', appSecret: 'sec_new_ownerless' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'success' && ctx.service.status().connected)
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_new_ownerless')
    expect(status.ownerBound).toBe(false)
    expect(status.ownerOpenId).toBeUndefined()
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_new_ownerless')
    expect(stored.ownerOpenId).toBe('')
    expect(stored.boundAt).toBe(0)
    expect(stored.cards).toEqual({})
    expect(stored.secret).not.toContain('sec_new_ownerless')
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_new_ownerless',
      appSecret: 'sec_new_ownerless'
    })
  })

  it('rolls back memory and reports a qr error when persisting registration fails', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const before = await ctx.config.read()
    const startsBefore = ctx.transport.starts
    const originalWrite = ctx.config.write.bind(ctx.config)
    let failNext = true
    ctx.config.write = async (config) => {
      if (failNext) {
        failNext = false
        throw new Error('disk full')
      }
      await originalWrite(config)
    }
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-fail', expireIn: 600 })
      return { appId: 'cli_fail', appSecret: 'sec_fail', ownerOpenId: 'ou_fail' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toBe('disk full')
    const status = ctx.service.status()
    expect(status.enabled).toBe(true)
    expect(status.appId).toBe('cli_old')
    expect(status.ownerOpenId).toBe('ou_old')
    expect(status.ownerBound).toBe(true)
    expect(status.configured).toBe(true)
    expect(status.askRoutingActive).toBe(true)
    expect(status.connected).toBe(true)
    expect(ctx.transport.starts).toBe(startsBefore)
    expect(await ctx.config.read()).toEqual(before)
    await ctx.service.updateConfig({ appId: 'cli_old' })
    expect(ctx.transport.startInputs.at(-1)).toEqual({ appId: 'cli_old', appSecret: 'sec_old' })
  })

  it('disposes during a pending persist without committing or emitting further qr states', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const before = await ctx.config.read()
    const originalWrite = ctx.config.write.bind(ctx.config)
    let signalWriteStarted!: () => void
    const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
    let releaseWrite!: () => void
    const gate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let writes = 0
    let signalRollback!: () => void
    const rollbackWritten = new Promise<void>((resolve) => { signalRollback = resolve })
    ctx.config.write = async (config) => {
      writes += 1
      if (writes === 1) {
        signalWriteStarted()
        await gate
      }
      await originalWrite(config)
      if (writes === 2) signalRollback()
    }
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-dispose', expireIn: 600 })
      return { appId: 'cli_disposed', appSecret: 'sec_disposed', ownerOpenId: 'ou_disposed' }
    })
    await ctx.service.startRegister()
    await writeStarted
    const qrCountAtDispose = ctx.qr.length
    let disposedResolved = false
    const disposePromise = ctx.service.dispose().then(() => { disposedResolved = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(disposedResolved).toBe(false)
    releaseWrite()
    await Promise.all([disposePromise, rollbackWritten])
    expect(disposedResolved).toBe(true)
    expect(ctx.qr.length).toBe(qrCountAtDispose)
    expect(ctx.qr.every((item) => item.state === 'waiting')).toBe(true)
    const stored = await ctx.config.read()
    expect(stored).toEqual(before)
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_old')
    expect(status.ownerOpenId).toBe('ou_old')
    expect(status.enabled).toBe(true)
    expect(ctx.transport.startInputs).toEqual([{ appId: 'cli_old', appSecret: 'sec_old' }])
  })

  it('preempts an older registration and ignores its callbacks and late settlement', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    const first: { options?: FeishuRegistrationOptions; resolve?: (result: FeishuRegistrationResult) => void } = {}
    const second: { options?: FeishuRegistrationOptions } = {}
    let call = 0
    ctx.setRegister((options) => {
      call += 1
      if (call === 1) {
        first.options = options
        return new Promise<FeishuRegistrationResult>((resolve) => { first.resolve = resolve })
      }
      if (call === 2) {
        second.options = options
        return new Promise<FeishuRegistrationResult>((_resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { code: 'abort' }))
          )
        })
      }
      options.onQrCode({ url: 'https://example.test/qr-final', expireIn: 600 })
      return Promise.resolve({ appId: 'cli_final', appSecret: 'sec_final', ownerOpenId: 'ou_final' })
    })
    await ctx.service.startRegister()
    await ctx.service.startRegister()
    await ctx.service.startRegister()
    expect(first.options?.signal.aborted).toBe(true)
    expect(second.options?.signal.aborted).toBe(true)
    const qrBeforeOldCallbacks = ctx.qr.length
    first.options?.onQrCode({ url: 'https://example.test/qr-stale', expireIn: 600 })
    first.options?.onStatus({ status: 'polling' })
    expect(ctx.qr.length).toBe(qrBeforeOldCallbacks)
    first.resolve?.({ appId: 'cli_stale', appSecret: 'sec_stale', ownerOpenId: 'ou_stale' })
    await waitFor(() => ctx.qr.at(-1)?.state === 'success' && ctx.service.status().connected)
    expect(ctx.qr.some((item) => item.url === 'https://example.test/qr-stale')).toBe(false)
    expect(ctx.qr.some((item) => item.state === 'error')).toBe(false)
    expect(ctx.service.status().appId).toBe('cli_final')
    expect(ctx.service.status().ownerOpenId).toBe('ou_final')
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_final',
      appSecret: 'sec_final'
    })
    expect((await ctx.config.read()).appId).toBe('cli_final')
  })

  it('rolls back a cancelled registration that was awaiting persist', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const before = await ctx.config.read()
    const originalWrite = ctx.config.write.bind(ctx.config)
    let signalWriteStarted!: () => void
    const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
    let releaseWrite!: () => void
    const gate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let writes = 0
    let signalRollback!: () => void
    const rollbackWritten = new Promise<void>((resolve) => { signalRollback = resolve })
    ctx.config.write = async (config) => {
      writes += 1
      if (writes === 1) {
        signalWriteStarted()
        await gate
      }
      await originalWrite(config)
      if (writes === 2) signalRollback()
    }
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-cancel-persist', expireIn: 600 })
      return { appId: 'cli_cancelled', appSecret: 'sec_cancelled', ownerOpenId: 'ou_cancelled' }
    })
    await ctx.service.startRegister()
    await writeStarted
    const cancelled = ctx.service.cancelRegister()
    expect(cancelled.state).toBe('cancelled')
    releaseWrite()
    await rollbackWritten
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.some((item) => item.state === 'error' || item.state === 'success')).toBe(false)
    const stored = await ctx.config.read()
    expect(stored).toEqual(before)
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_old')
    expect(status.ownerOpenId).toBe('ou_old')
    expect(status.enabled).toBe(true)
    expect(ctx.transport.startInputs).toEqual([{ appId: 'cli_old', appSecret: 'sec_old' }])
    await ctx.service.updateConfig({ appId: 'cli_old' })
    expect(ctx.transport.startInputs.at(-1)).toEqual({ appId: 'cli_old', appSecret: 'sec_old' })
  })

  it('leaves existing enabled config and transport untouched when registration fails', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const before = await ctx.config.read()
    const startsBefore = ctx.transport.starts
    const handlersBefore = ctx.transport.handlers
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-error-existing', expireIn: 600 })
      throw Object.assign(new Error('denied'), { code: 'access_denied', description: '用户拒绝' })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toContain('你拒绝了授权')
    expect(await ctx.config.read()).toEqual(before)
    const status = ctx.service.status()
    expect(status.enabled).toBe(true)
    expect(status.appId).toBe('cli_old')
    expect(status.ownerOpenId).toBe('ou_old')
    expect(status.connected).toBe(true)
    expect(status.askRoutingActive).toBe(true)
    expect(ctx.transport.starts).toBe(startsBefore)
    expect(ctx.transport.handlers).toBe(handlersBefore)
  })

  it('maps expired tokens and unknown registration errors', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async () => {
      throw Object.assign(new Error('expired'), { code: 'expired_token' })
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toBe('授权链接已过期，请重试')

    ctx.setRegister(async () => {
      throw Object.assign(new Error('denied'), { code: 'unknown', description: '  权限不足  ' })
    })
    await ctx.service.startRegister()
    await waitFor(
      () => ctx.qr.at(-1)?.state === 'error' && ctx.qr.at(-1)?.message === '权限不足'
    )
    expect(ctx.qr.at(-1)?.message).toBe('权限不足')

    ctx.setRegister(async () => {
      throw Object.assign(new Error('empty'), { code: 'unknown', description: '   ' })
    })
    await ctx.service.startRegister()
    await waitFor(
      () => ctx.qr.at(-1)?.state === 'error' && ctx.qr.at(-1)?.message === '创建飞书应用失败'
    )
    expect(ctx.qr.at(-1)?.message).toBe('创建飞书应用失败')

    ctx.setRegister(async () => {
      throw { code: 'unknown' }
    })
    await ctx.service.startRegister()
    await waitFor(
      () => ctx.qr.at(-1)?.state === 'error' && ctx.qr.at(-1)?.message === '创建飞书应用失败'
    )
    expect(ctx.qr.at(-1)?.message).toBe('创建飞书应用失败')
    expect(ctx.qr.at(-1)?.message).not.toContain('[object Object]')
  })

  it('reports a qr error when the new app is saved but the transport cannot connect', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.failStart = true
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-connect-fail', expireIn: 600 })
      return { appId: 'cli_saved', appSecret: 'sec_saved' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toContain('应用已创建，但连接失败')
    expect(ctx.qr.at(-1)?.message).toContain('start failed')
    const status = ctx.service.status()
    expect(status.enabled).toBe(true)
    expect(status.appId).toBe('cli_saved')
    expect(status.configured).toBe(true)
    expect(status.connected).toBe(false)
    expect(status.lastError).toContain('start failed')
    const stored = await ctx.config.read()
    expect(stored.appId).toBe('cli_saved')
    expect(stored.secret).not.toContain('sec_saved')
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_saved',
      appSecret: 'sec_saved'
    })
  })

  it('emits QR success only after an asynchronous connection completes', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-async', expireIn: 600 })
      return { appId: 'cli_async', appSecret: 'sec_async' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.message === '应用已创建，正在连接飞书…')
    expect(ctx.qr.at(-1)?.state).toBe('waiting')
    expect(ctx.qr.some((item) => item.state === 'error')).toBe(false)
    expect(ctx.service.status().connecting).toBe(true)
    expect(ctx.service.status().connected).toBe(false)
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_async',
      appSecret: 'sec_async'
    })
    ctx.transport.status('connected')
    await waitFor(() => ctx.qr.at(-1)?.state === 'success')
    expect(ctx.qr.at(-1)?.message).toBe('应用已创建并连接')
    expect(ctx.qr.some((item) => item.state === 'error')).toBe(false)
    expect(ctx.service.status().connected).toBe(true)
    expect((await ctx.config.read()).appId).toBe('cli_async')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.qr.at(-1)?.state).toBe('success')
  })

  it('emits a QR error when an asynchronous connection fails', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-async-fail', expireIn: 600 })
      return { appId: 'cli_async_fail', appSecret: 'sec_async_fail' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.message === '应用已创建，正在连接飞书…')
    ctx.transport.status('disconnected', 'auth failed')
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toBe('应用已创建，但连接失败：auth failed')
    expect(ctx.qr.some((item) => item.state === 'success')).toBe(false)
    const status = ctx.service.status()
    expect(status.connected).toBe(false)
    expect(status.connecting).toBe(false)
    expect(status.lastError).toContain('auth failed')
  })

  it('stops awaiting connection updates when cancelled', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-cancel-connect', expireIn: 600 })
      return { appId: 'cli_cancel_connect', appSecret: 'sec_cancel_connect' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.message === '应用已创建，正在连接飞书…')
    const cancelled = ctx.service.cancelRegister()
    expect(cancelled.state).toBe('cancelled')
    ctx.transport.status('connected')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.at(-1)?.message).toBe('已取消扫码')
  })

  it('clears awaiting QR connection state when config disables Feishu', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-takeover-disable', expireIn: 600 })
      return { appId: 'cli_awaiting', appSecret: 'sec_awaiting' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.message === '应用已创建，正在连接飞书…')
    const oldHandlers = ctx.transport.handlers
    await ctx.service.updateConfig({ enabled: false })
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.at(-1)?.message).toBe('连接配置已更新，已结束本次扫码等待')
    expect(ctx.service.status().enabled).toBe(false)
    expect(ctx.service.status().connecting).toBe(false)
    expect(ctx.service.status().connected).toBe(false)
    const qrCount = ctx.qr.length
    ctx.service.cancelRegister()
    expect(ctx.qr.length).toBe(qrCount)
    oldHandlers?.onStatus({ state: 'connected' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.service.status().connected).toBe(false)
    expect(ctx.qr.some((item) => item.state === 'success')).toBe(false)
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
  })

  it('serializes registration connection with updateConfig and cancels awaiting', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    let signalStartReached!: () => void
    const startReached = new Promise<void>((resolve) => { signalStartReached = resolve })
    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve })
    ctx.transport.onStartReached = () => signalStartReached()
    ctx.transport.startGate = startGate
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-race', expireIn: 600 })
      return { appId: 'cli_race', appSecret: 'sec_race' }
    })
    await ctx.service.startRegister()
    await startReached
    const oldHandlers = ctx.transport.handlers
    let updateResolved = false
    const updatePromise = ctx.service.updateConfig({ enabled: false }).then(() => {
      updateResolved = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(updateResolved).toBe(false)
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.at(-1)?.message).toBe('连接配置已更新，已结束本次扫码等待')
    releaseStart()
    await updatePromise
    expect(updateResolved).toBe(true)
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.at(-1)?.message).toBe('连接配置已更新，已结束本次扫码等待')
    expect(ctx.service.status().enabled).toBe(false)
    expect(ctx.service.status().connecting).toBe(false)
    expect(ctx.service.status().connected).toBe(false)
    const qrCount = ctx.qr.length
    ctx.service.cancelRegister()
    expect(ctx.qr.length).toBe(qrCount)
    oldHandlers?.onStatus({ state: 'connected' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.service.status().connected).toBe(false)
    expect(ctx.qr.some((item) => item.state === 'success')).toBe(false)
    expect(ctx.qr.at(-1)?.message).toBe('连接配置已更新，已结束本次扫码等待')
  })

  it('does not let a new config update hijack an awaiting QR registration', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.transport.autoConnect = false
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-takeover-creds', expireIn: 600 })
      return { appId: 'cli_first_async', appSecret: 'sec_first_async' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.message === '应用已创建，正在连接飞书…')
    await ctx.service.updateConfig({
      enabled: true,
      appId: 'cli_manual',
      appSecret: 'sec_manual'
    })
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.qr.at(-1)?.message).toBe('连接配置已更新，已结束本次扫码等待')
    expect(ctx.transport.startInputs.at(-1)).toEqual({
      appId: 'cli_manual',
      appSecret: 'sec_manual'
    })
    const qrCount = ctx.qr.length
    ctx.service.cancelRegister()
    expect(ctx.qr.length).toBe(qrCount)
    ctx.transport.status('connected')
    await waitFor(() => ctx.service.status().connected)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.qr.some((item) => item.state === 'success')).toBe(false)
    expect(ctx.qr.at(-1)?.state).toBe('cancelled')
    expect(ctx.service.status().appId).toBe('cli_manual')
  })

  it('records an observable error when rollback persist fails', async () => {
    const ctx = await setup()
    await seedConfig(ctx)
    const originalWrite = ctx.config.write.bind(ctx.config)
    let signalWriteStarted!: () => void
    const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
    let releaseWrite!: () => void
    const gate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let writes = 0
    ctx.config.write = async (config) => {
      writes += 1
      if (writes === 1) {
        signalWriteStarted()
        await gate
        await originalWrite(config)
        return
      }
      if (writes === 2) throw new Error('rollback disk full')
      await originalWrite(config)
    }
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-rollback-fail', expireIn: 600 })
      return { appId: 'cli_cancelled', appSecret: 'sec_cancelled' }
    })
    const statusesBefore = ctx.statuses.length
    await ctx.service.startRegister()
    await writeStarted
    const cancelled = ctx.service.cancelRegister()
    expect(cancelled.state).toBe('cancelled')
    releaseWrite()
    const message = '回滚已取消的飞书配置失败，请重新保存设置'
    await waitFor(() => ctx.service.status().lastError === message)
    expect(ctx.qr.at(-1)?.state).toBe('error')
    expect(ctx.qr.at(-1)?.message).toBe(message)
    expect(
      ctx.statuses.slice(statusesBefore).some((status) => status.lastError === message)
    ).toBe(true)
    const status = ctx.service.status()
    expect(status.appId).toBe('cli_old')
    expect(status.ownerOpenId).toBe('ou_old')
    expect(status.enabled).toBe(true)
    expect(status.configured).toBe(true)
  })

  it('rejects invalid registration results without touching config', async () => {
    const ctx = await setup()
    await ctx.service.initialize()
    ctx.setRegister(async (options) => {
      options.onQrCode({ url: 'https://example.test/qr-invalid', expireIn: 600 })
      return { appId: '   ', appSecret: '   ' }
    })
    await ctx.service.startRegister()
    await waitFor(() => ctx.qr.at(-1)?.state === 'error')
    expect(ctx.qr.at(-1)?.message).toContain('创建飞书应用失败')
    expect(ctx.service.status().enabled).toBe(false)
    expect(ctx.transport.starts).toBe(0)
    const stored = await ctx.config.read()
    expect(stored.enabled).toBe(false)
    expect(stored.appId).toBe('')
    expect(stored.secret).toBe('')
  })

  it('throws when registerApp is not provided', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'csm-feishu-'))
    dirs.push(dir)
    const service = new FeishuService({
      config: new FeishuConfigStore(dir, fakeCipher),
      tasks: { list: () => [], answerAsk: async () => ({ ok: true }) },
      transport: new FakeTransport()
    })
    services.push(service)
    await service.initialize()
    await expect(service.startRegister()).rejects.toThrow('未提供飞书扫码创建接口')
  })
})

function makeApprovalRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'req-1',
    ptyId: 'pty-1',
    sessionId: 'session-1',
    title: '重构项目',
    toolName: 'Bash',
    toolInput: '{"command":"ls"}',
    cwd: 'E:\\repo\\app',
    createdAt: 1000,
    expiresAt: 241000,
    ...overrides
  }
}

function approvalHarness() {
  const pending: ApprovalRequest[] = []
  const resolved: Array<{ id: string; decision: 'allow' | 'deny' }> = []
  const provider = {
    list: () => [...pending],
    resolve: (id: string, decision: 'allow' | 'deny') => {
      resolved.push({ id, decision })
      const index = pending.findIndex((item) => item.id === id)
      if (index < 0) return false
      pending.splice(index, 1)
      return true
    }
  }
  return { pending, resolved, provider }
}

async function withApprovals(away = true) {
  const harness = approvalHarness()
  let awayMode = away
  const ctx = await connected({
    now: () => 1000,
    approvals: harness.provider,
    isAwayMode: () => awayMode
  })
  return {
    ...ctx,
    harness,
    setAway: (value: boolean) => { awayMode = value }
  }
}

async function withApprovalCard(options: { away?: boolean } = {}) {
  const ctx = await withApprovals(options.away ?? true)
  ctx.harness.pending.push(makeApprovalRequest())
  await ctx.service.reconcile()
  await waitFor(() => ctx.transport.sent.length === 1)
  return ctx
}

describe('FeishuService away mode approvals', () => {
  it('sends an approval card once with a deterministic uuid while away', async () => {
    const ctx = await withApprovals(true)
    ctx.harness.pending.push(makeApprovalRequest())
    await ctx.service.reconcile()
    await waitFor(() => ctx.transport.sent.length === 1)
    await ctx.service.reconcile()
    expect(ctx.transport.attempted).toHaveLength(1)
    expect(ctx.transport.sent).toHaveLength(1)
    expect(ctx.transport.sent[0].openId).toBe('ou_owner')
    expect(ctx.transport.sent[0].uuid).toBe(feishuAskUuid('approval', 'req-1'))
    const json = JSON.stringify(ctx.transport.sent[0].card)
    expect(json).toContain('交互会话等待确认 · 重构项目')
    expect(json).toContain('**工具**：Bash')
    expect(json).toContain('"kind":"approval"')
    expect(json).toContain('"decision":"allow"')
    expect(json).toContain('"decision":"deny"')
  })

  it('does not send approval cards while away mode is off', async () => {
    const ctx = await withApprovals(false)
    ctx.harness.pending.push(makeApprovalRequest())
    await ctx.service.reconcile()
    expect(ctx.transport.attempted).toHaveLength(0)
    expect(ctx.transport.sent).toHaveLength(0)
  })

  it('allows an owner approval and returns a resolved card', async () => {
    const ctx = await withApprovalCard()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'allow' }
    })
    expect(ctx.harness.resolved).toEqual([{ id: 'req-1', decision: 'allow' }])
    expect(response.toast).toEqual({ type: 'success', content: '已允许' })
    expect((response.card?.header as { template: string }).template).toBe('green')
    expect(JSON.stringify(response.card)).toContain('已允许此操作')
    expect(JSON.stringify(response.card)).not.toContain('"tag":"button"')
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(0)
  })

  it('denies an owner approval and returns a grey resolved card', async () => {
    const ctx = await withApprovalCard()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'deny' }
    })
    expect(ctx.harness.resolved).toEqual([{ id: 'req-1', decision: 'deny' }])
    expect(response.toast).toEqual({ type: 'success', content: '已拒绝' })
    expect((response.card?.header as { template: string }).template).toBe('grey')
    expect(JSON.stringify(response.card)).toContain('已拒绝此操作')
    expect(JSON.stringify(response.card)).not.toContain('"tag":"button"')
  })

  it('handles duplicate and stale approval callbacks without resolving again', async () => {
    const ctx = await withApprovalCard()
    await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'allow' }
    })
    const duplicate = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'deny' }
    })
    expect(ctx.harness.resolved).toHaveLength(1)
    expect(duplicate.toast).toEqual({ type: 'info', content: '该审批已处理' })
    expect((duplicate.card?.header as { template: string }).template).toBe('green')
    expect(JSON.stringify(duplicate.card)).toContain('已允许此操作')

    const unknown = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_missing',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-missing', decision: 'allow' }
    })
    expect(unknown.card).toBeUndefined()
    expect(unknown.toast).toEqual({ type: 'warning', content: '该审批已处理或已失效' })

    const handledCtx = await withApprovalCard()
    handledCtx.harness.pending.length = 0
    await handledCtx.service.reconcile()
    expect(handledCtx.transport.updated).toHaveLength(1)
    const stale = await handledCtx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'allow' }
    })
    expect(stale.toast).toEqual({ type: 'info', content: '该审批已处理' })
    expect(JSON.stringify(stale.card)).toContain('该审批已处理或已失效')
  })

  it('rejects approval callbacks from operators other than the bound owner', async () => {
    const ctx = await withApprovalCard()
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_stranger',
      messageId: 'om_1',
      actionValue: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'allow' }
    })
    expect(response.toast?.content).toContain('无权回答')
    expect(response.card).toBeUndefined()
    expect(ctx.harness.resolved).toHaveLength(0)
  })

  it('marks the approval card handled when the request disappears in the app', async () => {
    const ctx = await withApprovalCard()
    ctx.harness.pending.length = 0
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(ctx.transport.updated[0].messageId).toBe('om_1')
    expect(JSON.stringify(ctx.transport.updated[0].card)).toContain('已在应用内处理')
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
  })

  it('updates the approval card when away mode is turned off while pending', async () => {
    const ctx = await withApprovalCard()
    ctx.setAway(false)
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
    expect(JSON.stringify(ctx.transport.updated[0].card))
      .toContain('离开模式已关闭，请在应用内处理')
    expect(JSON.stringify(ctx.transport.updated[0].card)).not.toContain('"tag":"button"')
    await ctx.service.reconcile()
    expect(ctx.transport.updated).toHaveLength(1)
  })

  it('does not send approval cards when Feishu is disabled', async () => {
    const ctx = await withApprovals(true)
    await ctx.service.updateConfig({ enabled: false })
    ctx.harness.pending.push(makeApprovalRequest())
    await ctx.service.reconcile()
    expect(ctx.transport.attempted).toHaveLength(0)
  })

  it('sends away notices to the bound owner and records send errors', async () => {
    const ctx = await connected({ now: () => 5000 })
    await ctx.service.sendAwayNotice({ sessionId: 's-1', sessionTitle: '重构项目' })
    expect(ctx.transport.sent).toHaveLength(1)
    expect(ctx.transport.sent[0].openId).toBe('ou_owner')
    expect(ctx.transport.sent[0].uuid).toBe(feishuAskUuid('notice', 's-1:5000'))
    const json = JSON.stringify(ctx.transport.sent[0].card)
    expect(json).toContain('交互会话已回复完成')
    expect(json).toContain('会话「重构项目」已完成这一轮回复，可以回到应用查看结果。需要你决定时会另发提问卡片。')
    ctx.transport.failSends = true
    await expect(
      ctx.service.sendAwayNotice({ sessionId: 's-2', sessionTitle: 'x' })
    ).resolves.toBeUndefined()
    expect(ctx.service.status().lastError).toContain('send failed')
  })
})

function interactiveInput(overrides: Record<string, unknown> = {}) {
  return {
    ptyId: 'pty-1',
    sessionId: 'session-1',
    sessionTitle: '重构项目',
    projectPath: 'E:\\repo\\app',
    ask: { title: '选哪个方案', text: '请选择一个方案继续。', options: ['方案 A', '方案 B'] },
    ...overrides
  }
}

function firstCardAction(card: FeishuCard): { taskId: string; runId: string } {
  const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
  const option = elements.find((item) => item.tag === 'interactive_container') as {
    behaviors: Array<{ value: { taskId: string; runId: string } }>
  } | undefined
  if (option) return option.behaviors[0].value
  const form = elements.find((item) => item.tag === 'form') as {
    elements: Array<{ name: string }>
  }
  const match = /^feishu_text_submit__(.+?)__(.+)$/.exec(form.elements[1].name)
  if (!match) throw new Error('missing action fields')
  return { taskId: match[1], runId: match[2] }
}

async function withInteractive(away = true) {
  const answers: Array<{ ptyId: string; taskId: string; runId: string; text: string }> = []
  let awayMode = away
  const ctx = await connected({
    now: () => 1000,
    isAwayMode: () => awayMode,
    onInteractiveAnswer: (input) => answers.push(input)
  })
  return {
    ...ctx,
    answers,
    setAway: (value: boolean) => { awayMode = value }
  }
}

async function withInteractiveCard() {
  const ctx = await withInteractive(true)
  await ctx.service.sendInteractiveAsk(interactiveInput())
  expect(ctx.transport.sent).toHaveLength(1)
  return ctx
}

describe('FeishuService away mode interactive asks', () => {
  it('sends an interactive ask card to the owner with a prefixed task id', async () => {
    const ctx = await withInteractiveCard()
    expect(ctx.transport.sent[0].openId).toBe('ou_owner')
    const card = ctx.transport.sent[0].card
    const json = JSON.stringify(card)
    expect(json).toContain('【交互会话】选哪个方案')
    expect(json).toContain('来源：交互会话 · 重构项目')
    expect(json).toContain('请选择一个方案继续。')
    expect(json).toContain('方案 A')
    expect(json).toContain('方案 B')
    const header = card.header as { title: { content: string }; template: string }
    expect(header.title.content).toBe('【交互会话】选哪个方案')
    expect(header.template).toBe('blue')
    const { taskId, runId } = firstCardAction(card)
    expect(taskId).toBe(`interactive-${runId}`)
    expect(taskId.length).toBeLessThanOrEqual(80)
    const form = (card.body as { elements: Array<Record<string, unknown>> }).elements.find((item) => item.tag === 'form') as { name: string; elements: Array<{ name?: string }> }
    expect(form.name.length).toBeLessThanOrEqual(100)
    expect(String(form.elements[1].name).length).toBeLessThanOrEqual(100)
    expect(ctx.transport.sent[0].uuid).toBe(feishuAskUuid('interactive', `${runId}:ou_owner`))
  })

  it('does not send interactive ask cards while away mode is off', async () => {
    const ctx = await withInteractive(false)
    await ctx.service.sendInteractiveAsk(interactiveInput())
    expect(ctx.transport.attempted).toHaveLength(0)
    expect(ctx.transport.sent).toHaveLength(0)
  })

  it('records send errors without throwing', async () => {
    const ctx = await withInteractive(true)
    ctx.transport.failSends = true
    await expect(ctx.service.sendInteractiveAsk(interactiveInput())).resolves.toBeUndefined()
    expect(ctx.service.status().lastError).toContain('send failed')
  })

  it('submits a choice answer and calls onInteractiveAnswer', async () => {
    const ctx = await withInteractiveCard()
    const { taskId, runId } = firstCardAction(ctx.transport.sent[0].card)
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 1 }
    })
    expect(ctx.answers).toEqual([{
      ptyId: 'pty-1',
      taskId,
      runId,
      text: '方案 B'
    }])
    expect(response.toast).toEqual({ type: 'success', content: '已提交，会话继续运行' })
    expect((response.card?.header as { template: string }).template).toBe('green')
    expect(JSON.stringify(response.card)).toContain('你选择了「方案 B」')
    expect(JSON.stringify(response.card)).not.toContain('"tag":"form"')
  })

  it('submits a free-text answer and calls onInteractiveAnswer', async () => {
    const ctx = await withInteractiveCard()
    const { taskId, runId } = firstCardAction(ctx.transport.sent[0].card)
    const response = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: undefined,
      actionName: `feishu_text_submit__${taskId}__${runId}`,
      formValue: { answer: '  就按第二个来  ' }
    })
    expect(ctx.answers).toEqual([{
      ptyId: 'pty-1',
      taskId,
      runId,
      text: '就按第二个来'
    }])
    expect(response.toast).toEqual({ type: 'success', content: '已提交，会话继续运行' })
    expect(JSON.stringify(response.card)).toContain('已提交回答：就按第二个来')
  })

  it('rejects non-owner and empty or invalid interactive answers', async () => {
    const ctx = await withInteractiveCard()
    const { taskId, runId } = firstCardAction(ctx.transport.sent[0].card)
    const stranger = await ctx.transport.action({
      operatorOpenId: 'ou_stranger',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 0 }
    })
    expect(stranger.toast?.content).toContain('无权回答')
    expect(stranger.card).toBeUndefined()
    const empty = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: undefined,
      actionName: `feishu_text_submit__${taskId}__${runId}`,
      formValue: { answer: '   ' }
    })
    expect(empty.toast).toEqual({ type: 'warning', content: '请填写回答内容' })
    const badChoice = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 2 }
    })
    expect(badChoice.toast).toEqual({ type: 'warning', content: '无效的选项' })
    expect(ctx.answers).toHaveLength(0)
  })

  it('returns a resolved card for duplicate callbacks and a warning for stale ones', async () => {
    const ctx = await withInteractiveCard()
    const { taskId, runId } = firstCardAction(ctx.transport.sent[0].card)
    const first = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 0 }
    })
    expect(first.toast?.type).toBe('success')
    const duplicate = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 1 }
    })
    expect(duplicate.toast).toEqual({ type: 'info', content: '该问题已处理' })
    expect(JSON.stringify(duplicate.card)).toContain('你选择了「方案 A」')
    expect(ctx.answers).toHaveLength(1)

    const unknown = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_missing',
      actionValue: { v: 1, taskId: 'interactive-missing', runId: 'missing', kind: 'choice', index: 0 }
    })
    expect(unknown.card).toBeUndefined()
    expect(unknown.toast).toEqual({ type: 'warning', content: '该问题已处理或已失效' })

    const mismatched = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId: 'interactive-other', runId, kind: 'choice', index: 0 }
    })
    expect(mismatched.card).toBeUndefined()
    expect(mismatched.toast).toEqual({ type: 'warning', content: '该问题已处理或已失效' })
  })

  it('cancels pending interactive asks when the terminal exits', async () => {
    const ctx = await withInteractiveCard()
    const { taskId, runId } = firstCardAction(ctx.transport.sent[0].card)
    ctx.service.cancelInteractiveAsksForPty('pty-other')
    expect(ctx.transport.updated).toHaveLength(0)
    ctx.service.cancelInteractiveAsksForPty('pty-1')
    expect(ctx.transport.updated).toHaveLength(1)
    expect(ctx.transport.updated[0].messageId).toBe('om_1')
    const updatedJson = JSON.stringify(ctx.transport.updated[0].card)
    expect(updatedJson).toContain('会话已结束，问题已失效')
    expect(updatedJson).not.toContain('interactive_container')
    expect(updatedJson).not.toContain('"tag":"form"')
    ctx.service.cancelInteractiveAsksForPty('pty-1')
    expect(ctx.transport.updated).toHaveLength(1)
    const late = await ctx.transport.action({
      operatorOpenId: 'ou_owner',
      messageId: 'om_1',
      actionValue: { v: 1, taskId, runId, kind: 'choice', index: 0 }
    })
    expect(late.toast).toEqual({ type: 'info', content: '该问题已处理' })
    expect(JSON.stringify(late.card)).toContain('会话已结束，问题已失效')
    expect(ctx.answers).toHaveLength(0)
  })
})
