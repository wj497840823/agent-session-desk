import * as lark from '@larksuiteoapi/node-sdk'
import type { FeishuCard } from './feishuCards'
import type {
  FeishuCardActionEvent,
  FeishuCredentials,
  FeishuIncomingMessage,
  FeishuRegistrationOptions,
  FeishuRegistrationResult,
  FeishuTransport,
  FeishuTransportHandlers
} from './feishuTransport'

const APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/
const INVALID_APP_ID_MESSAGE = 'App ID 格式不正确，应为 cli_ 后跟 16 位十六进制字符'
const RECONNECT_DELAY_MS = 15_000
const HANDSHAKE_TIMEOUT_MS = 15_000

function parseText(content: string): string {
  try {
    const parsed = JSON.parse(content) as { text?: unknown }
    return typeof parsed.text === 'string' ? parsed.text : ''
  } catch {
    return ''
  }
}

function callbackResponse(response: { toast?: unknown; card?: FeishuCard }): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  if (response.toast) result.toast = response.toast
  if (response.card) result.card = { type: 'raw', data: response.card }
  return result
}

function apiError(result: { code?: number; msg?: string } | undefined, fallback: string): void {
  if (result?.code && result.code !== 0) {
    throw new Error(result.msg || `${fallback}（错误码 ${result.code}）`)
  }
}

function parseFormValue(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string' && value) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return undefined
    }
  }
  return undefined
}

export function createSdkTransport(): FeishuTransport {
  let client: lark.Client | null = null
  let ws: lark.WSClient | null = null
  let handlers: FeishuTransportHandlers | null = null
  let credentials: FeishuCredentials | null = null
  let generation = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const clearReconnectTimer = (): void => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const closeCurrentWs = (): void => {
    const current = ws
    ws = null
    if (current) {
      try { current.close({ force: true }) } catch { /* already closed */ }
    }
  }

  const stopTransport = async (): Promise<void> => {
    clearReconnectTimer()
    generation++
    handlers = null
    credentials = null
    closeCurrentWs()
    client = null
  }

  const scheduleReconnect = (
    gen: number,
    activeCredentials: FeishuCredentials,
    activeHandlers: FeishuTransportHandlers
  ): void => {
    if (gen !== generation || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (gen !== generation) return
      connect(gen, activeCredentials, activeHandlers)
    }, RECONNECT_DELAY_MS)
    reconnectTimer.unref?.()
  }

  const handleFailure = (
    gen: number,
    activeCredentials: FeishuCredentials,
    activeHandlers: FeishuTransportHandlers,
    error: unknown
  ): void => {
    if (gen !== generation) return
    closeCurrentWs()
    const message = error instanceof Error
      ? error.message || '长连接错误'
      : String(error || '长连接错误')
    activeHandlers.onStatus({ state: 'disconnected', error: message })
    scheduleReconnect(gen, activeCredentials, activeHandlers)
  }

  const connect = (
    gen: number,
    activeCredentials: FeishuCredentials,
    activeHandlers: FeishuTransportHandlers
  ): void => {
    if (gen !== generation) return
    closeCurrentWs()
    if (!client) {
      client = new lark.Client({
        appId: activeCredentials.appId,
        appSecret: activeCredentials.appSecret,
        loggerLevel: lark.LoggerLevel.warn
      })
    }
    const dispatcher = new lark.EventDispatcher({ loggerLevel: lark.LoggerLevel.warn }).register({
      'im.message.receive_v1': async (data: any) => {
        if (gen !== generation) return
        const message = data?.message
        const sender = data?.sender
        const openId = sender?.sender_id?.open_id
        if (!message || typeof openId !== 'string') return
        const incoming: FeishuIncomingMessage = {
          chatType: typeof message.chat_type === 'string' ? message.chat_type : '',
          senderOpenId: openId,
          senderIsUser: sender?.sender_type === 'user',
          messageId: typeof message.message_id === 'string' ? message.message_id : '',
          chatId: typeof message.chat_id === 'string' ? message.chat_id : '',
          text: typeof message.content === 'string' ? parseText(message.content) : ''
        }
        await activeHandlers.onMessage(incoming)
      },
      'card.action.trigger': async (data: any) => {
        if (gen !== generation) return {}
        const operatorOpenId = data?.operator?.open_id
        const messageId = data?.context?.open_message_id ?? data?.open_message_id ?? ''
        const action = data?.action
        if (typeof operatorOpenId !== 'string') {
          return callbackResponse({ toast: { type: 'warning', content: '无法识别操作者' } })
        }
        const formValue = parseFormValue(action?.form_value)
        const event: FeishuCardActionEvent = {
          operatorOpenId,
          messageId: typeof messageId === 'string' ? messageId : '',
          actionValue: action?.value,
          actionName: typeof action?.name === 'string' ? action.name : undefined,
          formValue
        }
        const response = await activeHandlers.onCardAction(event)
        return callbackResponse(response)
      }
    } as any)
    let nextWs: lark.WSClient | null = null
    nextWs = new lark.WSClient({
      appId: activeCredentials.appId,
      appSecret: activeCredentials.appSecret,
      loggerLevel: lark.LoggerLevel.warn,
      handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
      onReady: () => {
        if (gen !== generation || ws !== nextWs) return
        activeHandlers.onStatus({ state: 'connected' })
      },
      onError: (error: Error) => {
        if (gen !== generation || ws !== nextWs) return
        handleFailure(gen, activeCredentials, activeHandlers, error)
      },
      onReconnecting: () => {
        if (gen !== generation || ws !== nextWs) return
        activeHandlers.onStatus({ state: 'connecting' })
      },
      onReconnected: () => {
        if (gen !== generation || ws !== nextWs) return
        activeHandlers.onStatus({ state: 'connected' })
      }
    })
    ws = nextWs
    activeHandlers.onStatus({ state: 'connecting' })
    void nextWs.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
      if (gen !== generation || ws !== nextWs) return
      handleFailure(gen, activeCredentials, activeHandlers, error)
    })
  }

  return {
    async start(nextCredentials: FeishuCredentials, nextHandlers: FeishuTransportHandlers) {
      await stopTransport()
      const gen = ++generation
      if (!APP_ID_PATTERN.test(nextCredentials.appId)) {
        throw new Error(INVALID_APP_ID_MESSAGE)
      }
      credentials = nextCredentials
      handlers = nextHandlers
      connect(gen, credentials, handlers)
    },

    async stop() {
      await stopTransport()
    },
    async sendCard({ openId, card, uuid }) {
      if (!client) throw new Error('飞书未连接')
      const result = await client.im.message.create({
        params: { receive_id_type: 'open_id' },
        data: { receive_id: openId, msg_type: 'interactive', content: JSON.stringify(card), uuid }
      })
      apiError(result, '发送卡片失败')
      const messageId = result?.data?.message_id
      if (!messageId) throw new Error('飞书未返回消息编号')
      return { messageId }
    },
    async updateCard({ messageId, card }) {
      if (!client) throw new Error('飞书未连接')
      const result = await client.im.message.patch({
        path: { message_id: messageId },
        data: { content: JSON.stringify(card) }
      })
      apiError(result, '更新卡片失败')
    },
    async replyText({ messageId, text }) {
      if (!client) throw new Error('飞书未连接')
      const result = await client.im.message.reply({
        path: { message_id: messageId },
        data: { msg_type: 'text', content: JSON.stringify({ text }) }
      })
      apiError(result, '回复消息失败')
    }
  }
}

export async function sdkRegisterApp(
  options: FeishuRegistrationOptions
): Promise<FeishuRegistrationResult> {
  const result = await lark.registerApp({
    createOnly: true,
    signal: options.signal,
    addons: {
      scopes: {
        tenant: ['im:message:send_as_bot', 'im:message.p2p_msg:readonly', 'im:message']
      },
      events: { items: { tenant: ['im.message.receive_v1'] } },
      callbacks: { items: ['card.action.trigger'] }
    },
    onQRCodeReady: (info) => options.onQrCode({ url: info.url, expireIn: info.expireIn }),
    onStatusChange: (info) => options.onStatus({ status: info.status })
  })
  return {
    appId: result.client_id,
    appSecret: result.client_secret,
    ...(result.user_info?.open_id ? { ownerOpenId: result.user_info.open_id } : {})
  }
}
