import type { FeishuCard } from './feishuCards'

export interface FeishuCredentials {
  appId: string
  appSecret: string
}

export interface FeishuIncomingMessage {
  chatType: 'p2p' | 'group' | string
  senderOpenId: string
  senderIsUser: boolean
  messageId: string
  chatId: string
  text: string
}

export interface FeishuCardActionEvent {
  operatorOpenId: string
  messageId: string
  actionValue: unknown
  actionName?: string
  formValue?: Record<string, unknown>
}

export interface FeishuCardResponse {
  toast?: { type: 'success' | 'info' | 'warning' | 'error'; content: string }
  card?: FeishuCard
}

export interface FeishuTransportHandlers {
  onMessage(message: FeishuIncomingMessage): void | Promise<void>
  onCardAction(event: FeishuCardActionEvent): Promise<FeishuCardResponse>
  onStatus(status: { state: 'connecting' | 'connected' | 'disconnected'; error?: string }): void
}

export interface FeishuTransport {
  start(credentials: FeishuCredentials, handlers: FeishuTransportHandlers): Promise<void>
  stop(): Promise<void>
  sendCard(input: { openId: string; card: FeishuCard; uuid: string }): Promise<{ messageId: string }>
  updateCard(input: { messageId: string; card: FeishuCard }): Promise<void>
  replyText(input: { messageId: string; text: string }): Promise<void>
}

export interface FeishuRegistrationOptions {
  signal: AbortSignal
  onQrCode(info: { url: string; expireIn: number }): void
  onStatus(info: { status: string }): void
}

export interface FeishuRegistrationResult {
  appId: string
  appSecret: string
  ownerOpenId?: string
}
