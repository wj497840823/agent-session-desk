import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FeishuConfigStore,
  defaultFeishuConfig,
  parseStoredFeishuConfig,
  pruneCards,
  type FeishuCardMapping,
  type SecretCipher
} from '../src/main/feishuConfig'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'csm-feishu-'))
  dirs.push(dir)
  return dir
}

const cipher: SecretCipher = {
  async available() { return true },
  async encrypt(plain) { return Buffer.from(`enc:${plain}`).toString('base64') },
  async decrypt(encoded) {
    const value = Buffer.from(encoded, 'base64').toString('utf8')
    if (!value.startsWith('enc:')) throw new Error('corrupt')
    return value.slice(4)
  }
}

function mapping(overrides: Partial<FeishuCardMapping> = {}): FeishuCardMapping {
  return {
    runId: 'run-1',
    toOpenId: 'ou_1',
    messageId: 'om_1',
    state: 'sent',
    sentAt: 100,
    ...overrides
  }
}

describe('FeishuConfigStore', () => {
  it('returns defaults for a missing or corrupt file', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    expect(await store.read()).toEqual(defaultFeishuConfig())
    await writeFile(join(dir, 'feishu.json'), '{broken', 'utf8')
    expect(await store.read()).toEqual(defaultFeishuConfig())
  })

  it('encrypts the secret at rest and round-trips it', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    const config = defaultFeishuConfig()
    config.appId = 'cli_1'
    config.secret = await store.encryptSecret('super-secret')
    await store.write(config)
    const raw = await readFile(join(dir, 'feishu.json'), 'utf8')
    expect(raw).not.toContain('super-secret')
    const loaded = await store.read()
    expect(await store.decryptSecret(loaded.secret)).toBe('super-secret')
  })

  it('rejects saving when the system key store is unavailable', async () => {
    const dir = await tempDir()
    const blocked: SecretCipher = {
      async available() { return false },
      async encrypt() { return '' },
      async decrypt() { throw new Error('no') }
    }
    const store = new FeishuConfigStore(dir, blocked)
    await expect(store.encryptSecret('secret')).rejects.toThrow('系统密钥库不可用')
  })

  it('rejects empty secrets and wraps encryption errors', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    await expect(store.encryptSecret('')).rejects.toThrow('App Secret 不能为空')
    const failing: SecretCipher = {
      async available() { return true },
      async encrypt() { throw new Error('boom') },
      async decrypt() { return '' }
    }
    const failingStore = new FeishuConfigStore(dir, failing)
    await expect(failingStore.encryptSecret('secret'))
      .rejects.toThrow('App Secret 加密失败，请检查系统密钥库')
  })

  it('reports a readable error when decryption fails', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    await expect(store.decryptSecret(Buffer.from('plain').toString('base64')))
      .rejects.toThrow('凭证读取失败，请重新填写 App Secret')
  })

  it('waits for a pending write before reading', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    const config = defaultFeishuConfig()
    config.appId = 'cli_pending'
    const writing = store.write(config)
    expect((await store.read()).appId).toBe('cli_pending')
    await writing
  })

  it('applies back-to-back writes in order without corrupting the file', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    const first = defaultFeishuConfig()
    first.appId = 'cli_first'
    const second = defaultFeishuConfig()
    second.appId = 'cli_second'
    await Promise.all([store.write(first), store.write(second)])
    expect((await store.read()).appId).toBe('cli_second')
    const raw = JSON.parse(await readFile(join(dir, 'feishu.json'), 'utf8'))
    expect(raw.appId).toBe('cli_second')
    expect(raw.version).toBe(1)
  })

  it('keeps the write queue usable after a failed write', async () => {
    const dir = await tempDir()
    const blockedFile = join(dir, 'blocked')
    await writeFile(blockedFile, 'not a directory', 'utf8')
    const store = new FeishuConfigStore(blockedFile, cipher)
    const first = defaultFeishuConfig()
    first.appId = 'cli_first'
    await expect(store.write(first)).rejects.toThrow()
    await rm(blockedFile, { force: true })
    const second = defaultFeishuConfig()
    second.appId = 'cli_second'
    await store.write(second)
    expect((await store.read()).appId).toBe('cli_second')
  })

  it('sanitizes stored cards and keeps ask snapshots', () => {
    const parsed = parseStoredFeishuConfig({
      version: 1,
      enabled: true,
      appId: 'cli_1',
      secret: 'enc',
      ownerOpenId: 'ou_1',
      boundAt: 5,
      cards: {
        'task-1': {
          runId: 'run-1',
          toOpenId: 'ou_1',
          messageId: 'om_1',
          state: 'sent',
          sentAt: 10,
          ask: {
            taskId: 'task-1',
            runId: 'run-1',
            taskName: '检查',
            projectPath: 'E:/repo',
            title: '选哪个',
            text: '说明',
            options: ['A', 'B'],
            askedAt: 9,
            tag: '  生产巡检  ',
            color: 'orange'
          }
        },
        'bad-state': { runId: 'r', state: 'unknown', sentAt: 1 },
        'no-run': { state: 'sent', sentAt: 1 }
      }
    })
    expect(parsed.enabled).toBe(true)
    expect(Object.keys(parsed.cards)).toEqual(['task-1'])
    expect(parsed.cards['task-1'].ask?.options).toEqual(['A', 'B'])
    expect(parsed.cards['task-1'].ask?.tag).toBe('生产巡检')
    expect(parsed.cards['task-1'].ask?.color).toBe('orange')
  })

  it('sanitizes stored ask tags and drops invalid colors', () => {
    const ask = (overrides: Record<string, unknown>) => ({
      version: 1,
      cards: {
        'task-1': {
          runId: 'run-1',
          state: 'sent',
          sentAt: 1,
          ask: {
            taskId: 'task-1',
            runId: 'run-1',
            askedAt: 1,
            tag: overrides.tag,
            color: overrides.color
          }
        }
      }
    })
    const long = parseStoredFeishuConfig(ask({ tag: '标'.repeat(60) }))
    expect(long.cards['task-1'].ask?.tag).toHaveLength(40)
    expect(long.cards['task-1'].ask?.color).toBeUndefined()
    const invalid = parseStoredFeishuConfig(ask({ tag: '   ', color: 'pink' }))
    expect(invalid.cards['task-1'].ask?.tag).toBeUndefined()
    expect(invalid.cards['task-1'].ask?.color).toBeUndefined()
    const valid = parseStoredFeishuConfig(ask({ tag: '巡检', color: 'wathet' }))
    expect(valid.cards['task-1'].ask?.tag).toBe('巡检')
    expect(valid.cards['task-1'].ask?.color).toBe('wathet')
  })

  it('sanitizes oversized options, malformed cards and non-finite numbers', () => {
    const longOption = 'x'.repeat(300)
    const options: unknown[] = [1, longOption, null]
    for (let i = 0; i < 20000; i += 1) options.push(`opt-${i}`)
    options.push('after')
    const parsed = parseStoredFeishuConfig({
      version: 1,
      enabled: 'yes',
      appId: 42,
      secret: 'enc',
      ownerOpenId: null,
      boundAt: Number.POSITIVE_INFINITY,
      cards: {
        'task-1': {
          runId: 'run-1',
          toOpenId: 'ou_1',
          messageId: 'om_1',
          state: 'sent',
          sentAt: Number.NaN,
          resolvedAt: Number.NEGATIVE_INFINITY,
          ask: {
            taskId: 'task-1',
            runId: 'run-1',
            options,
            askedAt: Number.NaN
          }
        },
        'task-2': {
          runId: 'run-2',
          state: 'answered',
          sentAt: 5,
          resolvedAt: Number.POSITIVE_INFINITY
        },
        'bad-card': 'nope'
      }
    })
    expect(parsed.enabled).toBe(false)
    expect(parsed.appId).toBe('')
    expect(parsed.ownerOpenId).toBe('')
    expect(parsed.boundAt).toBe(0)
    const card = parsed.cards['task-1']
    expect(card.sentAt).toBe(0)
    expect(card.resolvedAt).toBeUndefined()
    expect(card.ask?.askedAt).toBe(0)
    expect(card.ask?.options).toEqual([
      longOption.slice(0, 200),
      'opt-0',
      'opt-1',
      'opt-2',
      'opt-3'
    ])
    expect(parsed.cards['task-2'].sentAt).toBe(5)
    expect(parsed.cards['task-2'].resolvedAt).toBeUndefined()
    expect(Object.keys(parsed.cards).sort()).toEqual(['task-1', 'task-2'])

    const arrayCards = [] as unknown[] & { extra?: unknown }
    arrayCards.extra = { runId: 'run-x', state: 'sent', sentAt: 1 }
    expect(parseStoredFeishuConfig({ cards: [] }).cards).toEqual({})
    expect(parseStoredFeishuConfig({ cards: arrayCards }).cards).toEqual({})
    expect(parseStoredFeishuConfig({ cards: 'nope' }).cards).toEqual({})
  })

  it('ignores unsafe card keys and keeps the cards map prototype clean', () => {
    const raw = JSON.parse(
      '{"cards":{"__proto__":{"runId":"r","state":"sent","sentAt":1},"constructor":{"runId":"c","state":"sent","sentAt":1},"prototype":{"runId":"p","state":"sent","sentAt":1},"safe":{"runId":"ok","state":"sent","sentAt":2}}}'
    )
    const parsed = parseStoredFeishuConfig(raw)
    expect(Object.keys(parsed.cards)).toEqual(['safe'])
    expect(Object.getPrototypeOf(parsed.cards)).toBe(Object.prototype)
    expect(Object.hasOwn(parsed.cards, '__proto__')).toBe(false)
    expect(parsed.cards.constructor).toBe(Object)
    expect(({} as Record<string, unknown>).runId).toBeUndefined()
  })

  it('prunes only the oldest resolved cards beyond the limit', () => {
    const cards: Record<string, FeishuCardMapping> = {
      pending: mapping({ state: 'sent', sentAt: 1 }),
      failed: mapping({ state: 'failed', sentAt: 2 }),
      old: mapping({ state: 'closed', sentAt: 1, resolvedAt: 10 }),
      newer: mapping({ state: 'answered', sentAt: 2, resolvedAt: 20 }),
      newest: mapping({ state: 'closed', sentAt: 3, resolvedAt: 30 })
    }
    const pruned = pruneCards(cards, 2)
    expect(Object.keys(pruned).sort()).toEqual(['failed', 'newer', 'newest', 'pending'])
  })

  it('keeps unresolved mappings and the newest 100 resolved cards by default', () => {
    const cards: Record<string, FeishuCardMapping> = {
      pending: mapping({ state: 'sent', sentAt: 1 }),
      failed: mapping({ state: 'failed', sentAt: 2 })
    }
    for (let i = 1; i <= 101; i += 1) {
      cards[`resolved-${i}`] = mapping({
        state: i % 2 === 0 ? 'answered' : 'closed',
        sentAt: i,
        resolvedAt: i
      })
    }
    const pruned = pruneCards(cards)
    expect(Object.keys(pruned).length).toBe(102)
    expect(pruned.pending).toBeDefined()
    expect(pruned.failed).toBeDefined()
    expect(pruned['resolved-1']).toBeUndefined()
    expect(pruned['resolved-2']).toBeDefined()
    expect(pruned['resolved-101']).toBeDefined()
  })
})
