import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FEISHU_CARD_COLORS, type FeishuCardColor } from '@shared/types'
import type { FeishuAskCardInput } from './feishuCards'

export interface SecretCipher {
  available(): Promise<boolean>
  encrypt(plain: string): Promise<string>
  decrypt(encoded: string): Promise<string>
}

export type FeishuCardState = 'sent' | 'failed' | 'answered' | 'closed'

export interface FeishuCardMapping {
  runId: string
  toOpenId: string
  messageId: string
  state: FeishuCardState
  answer?: string
  answerKind?: 'choice' | 'text'
  ask?: FeishuAskCardInput
  sentAt: number
  resolvedAt?: number
  lastError?: string
}

export interface StoredFeishuConfig {
  version: 1
  enabled: boolean
  appId: string
  secret: string
  ownerOpenId: string
  boundAt: number
  cards: Record<string, FeishuCardMapping>
}

export function defaultFeishuConfig(): StoredFeishuConfig {
  return {
    version: 1,
    enabled: false,
    appId: '',
    secret: '',
    ownerOpenId: '',
    boundAt: 0,
    cards: {}
  }
}

function sanitizeString(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function isSafeCardKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

function sanitizeAsk(value: unknown): FeishuAskCardInput | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const taskId = sanitizeString(record.taskId, 80)
  const runId = sanitizeString(record.runId, 80)
  if (!taskId || !runId) return undefined
  const options = Array.isArray(record.options)
    ? record.options
      .filter((item): item is string => typeof item === 'string')
      .slice(0, 5)
      .map((item) => item.slice(0, 200))
    : []
  const tag = typeof record.tag === 'string' ? record.tag.trim().slice(0, 40) : ''
  const color = typeof record.color === 'string' &&
    FEISHU_CARD_COLORS.includes(record.color as FeishuCardColor)
    ? record.color as FeishuCardColor
    : undefined
  return {
    taskId,
    runId,
    taskName: sanitizeString(record.taskName, 100) || '定时任务',
    projectPath: sanitizeString(record.projectPath, 500),
    title: sanitizeString(record.title, 200) || '需要你回答',
    text: sanitizeString(record.text, 4000),
    options,
    askedAt: typeof record.askedAt === 'number' && Number.isFinite(record.askedAt)
      ? record.askedAt
      : 0,
    ...(tag ? { tag } : {}),
    ...(color ? { color } : {})
  }
}

function sanitizeCard(value: unknown): FeishuCardMapping | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const runId = sanitizeString(record.runId, 80)
  const state = record.state
  if (!runId) return null
  if (state !== 'sent' && state !== 'failed' && state !== 'answered' && state !== 'closed') {
    return null
  }
  const ask = sanitizeAsk(record.ask)
  return {
    runId,
    toOpenId: sanitizeString(record.toOpenId, 100),
    messageId: sanitizeString(record.messageId, 120),
    state,
    ...(typeof record.answer === 'string' ? { answer: record.answer.slice(0, 4000) } : {}),
    ...(record.answerKind === 'choice' || record.answerKind === 'text'
      ? { answerKind: record.answerKind }
      : {}),
    ...(ask ? { ask } : {}),
    sentAt: typeof record.sentAt === 'number' && Number.isFinite(record.sentAt) ? record.sentAt : 0,
    ...(typeof record.resolvedAt === 'number' && Number.isFinite(record.resolvedAt)
      ? { resolvedAt: record.resolvedAt }
      : {}),
    ...(typeof record.lastError === 'string' ? { lastError: record.lastError.slice(0, 500) } : {})
  }
}

export function parseStoredFeishuConfig(value: unknown): StoredFeishuConfig {
  const base = defaultFeishuConfig()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base
  const record = value as Record<string, unknown>
  const cards: Record<string, FeishuCardMapping> = {}
  if (record.cards && typeof record.cards === 'object' && !Array.isArray(record.cards)) {
    for (const [taskId, raw] of Object.entries(record.cards as Record<string, unknown>)) {
      const card = sanitizeCard(raw)
      if (card && taskId) {
        const key = taskId.slice(0, 80)
        if (isSafeCardKey(key)) cards[key] = card
      }
    }
  }
  return {
    version: 1,
    enabled: record.enabled === true,
    appId: sanitizeString(record.appId, 100),
    secret: sanitizeString(record.secret, 4000),
    ownerOpenId: sanitizeString(record.ownerOpenId, 100),
    boundAt: typeof record.boundAt === 'number' && Number.isFinite(record.boundAt) ? record.boundAt : 0,
    cards
  }
}

export function pruneCards(
  cards: Record<string, FeishuCardMapping>,
  maxClosed = 100
): Record<string, FeishuCardMapping> {
  const entries = Object.entries(cards)
  const closed = entries
    .filter(([, card]) => card.state === 'closed' || card.state === 'answered')
    .sort((left, right) =>
      (right[1].resolvedAt ?? right[1].sentAt) - (left[1].resolvedAt ?? left[1].sentAt)
    )
  if (closed.length <= maxClosed) return cards
  const dropped = new Set(closed.slice(maxClosed).map(([taskId]) => taskId))
  const next: Record<string, FeishuCardMapping> = {}
  for (const [taskId, card] of entries) {
    if (!dropped.has(taskId) && isSafeCardKey(taskId)) next[taskId] = card
  }
  return next
}

export class FeishuConfigStore {
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly userData: string,
    private readonly cipher: SecretCipher
  ) {}

  get filePath(): string {
    return join(this.userData, 'feishu.json')
  }

  async read(): Promise<StoredFeishuConfig> {
    await this.writeQueue
    try {
      const raw = await readFile(this.filePath, 'utf8')
      return parseStoredFeishuConfig(JSON.parse(raw))
    } catch {
      return defaultFeishuConfig()
    }
  }

  async write(config: StoredFeishuConfig): Promise<void> {
    const next = this.writeQueue.then(() => this.writeNow(config))
    this.writeQueue = next.then(() => undefined, () => undefined)
    return next
  }

  private async writeNow(config: StoredFeishuConfig): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(config, null, 2), 'utf8')
      await rename(temp, this.filePath)
    } finally {
      await unlink(temp).catch(() => undefined)
    }
  }

  async encryptSecret(plain: string): Promise<string> {
    if (!plain) throw new Error('App Secret 不能为空')
    if (!(await this.cipher.available())) {
      throw new Error('系统密钥库不可用，无法保存 App Secret')
    }
    try {
      return await this.cipher.encrypt(plain)
    } catch (error) {
      throw new Error('App Secret 加密失败，请检查系统密钥库', { cause: error })
    }
  }

  async decryptSecret(encoded: string): Promise<string> {
    if (!encoded) throw new Error('未保存 App Secret')
    try {
      return await this.cipher.decrypt(encoded)
    } catch {
      throw new Error('凭证读取失败，请重新填写 App Secret')
    }
  }
}
