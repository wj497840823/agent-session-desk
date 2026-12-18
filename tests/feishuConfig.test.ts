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

  it('reports a readable error when decryption fails', async () => {
    const dir = await tempDir()
    const store = new FeishuConfigStore(dir, cipher)
    await expect(store.decryptSecret(Buffer.from('plain').toString('base64')))
      .rejects.toThrow('凭证读取失败，请重新填写 App Secret')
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
            askedAt: 9
          }
        },
        'bad-state': { runId: 'r', state: 'unknown', sentAt: 1 },
        'no-run': { state: 'sent', sentAt: 1 }
      }
    })
    expect(parsed.enabled).toBe(true)
    expect(Object.keys(parsed.cards)).toEqual(['task-1'])
    expect(parsed.cards['task-1'].ask?.options).toEqual(['A', 'B'])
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
})