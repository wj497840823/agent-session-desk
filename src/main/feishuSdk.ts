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

  const stopTransport = async (): Promise<void> => {
    const current = ws
    ws = null
    client = null
    if (current) {
      try { current.close({ force: true }) } catch { /* already closed */ }
    }
  }

  return {
    async start(credentials: FeishuCredentials, nextHandlers: FeishuTransportHandlers) {
      await stopTransport()
      handlers = nextHandlers
      client = new lark.Client({ appId: credentials.appId, appSecret: credentials.appSecret })
      const dispatcher = new lark.EventDispatcher({}).register({
        'im.message.receive_v1': async (data: any) => {
          const message = data?.message
          const sender = data?.sender
          const openId = sender?.sender_id?.open_id
          if (!message || typeof openId !== 'string' || !handlers) return
          const incoming: FeishuIncomingMessage = {
            chatType: typeof message.chat_type === 'string' ? message.chat_type : '',
            senderOpenId: openId,
            senderIsUser: sender?.sender_type === 'user',
            messageId: typeof message.message_id === 'string' ? message.message_id : '',
            chatId: typeof message.chat_id === 'string' ? message.chat_id : '',
            text: typeof message.content === 'string' ? parseText(message.content) : ''
          }
          await handlers.onMessage(incoming)
        },
        'card.action.trigger': async (data: any) => {
          if (!handlers) return {}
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
          const response = await handlers.onCardAction(event)
          return callbackResponse(response)
        }
      } as any)
      ws = new lark.WSClient({
        appId: credentials.appId,
        appSecret: credentials.appSecret,
        loggerLevel: lark.LoggerLevel.warn,
        onReady: () => handlers?.onStatus({ state: 'connected' }),
        onError: (error: Error) =>
          handlers?.onStatus({ state: 'disconnected', error: error?.message || '长连接错误' }),
        onReconnecting: () => handlers?.onStatus({ state: 'connecting' }),
        onReconnected: () => handlers?.onStatus({ state: 'connected' })
      })
      handlers.onStatus({ state: 'connecting' })
      void ws.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
        handlers?.onStatus({
          state: 'disconnected',
          error: error instanceof Error ? error.message : String(error)
        })
      })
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