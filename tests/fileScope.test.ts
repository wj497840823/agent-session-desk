import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AppServices } from '../src/main/services'
import { ConfigStore } from '../src/main/config'
import { ANY_SESSION_ID_RE } from '../src/main/validation'
import { tempDir } from './helpers'

vi.mock('electron', () => ({ dialog: {}, shell: {} }))

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

async function fixture() {
  const dir = await tempDir()
  dirs.push(dir)
  const root = join(dir, 'projects')
  const cwd = join(dir, 'project')
  await mkdir(root, { recursive: true })
  await mkdir(cwd)
  const service = new AppServices(root, new ConfigStore(join(dir, 'config')), () => null)
  return { dir, root, cwd, service }
}

it('resolves a stable file scope from terminal cwd when a Hermes tab has no session id', async () => {
  const { cwd, service } = await fixture()
  const scope = await service.getFileScope({ cwd })
  expect(scope.cwd).toBe(cwd)
  expect(ANY_SESSION_ID_RE.test(scope.sessionId)).toBe(true)
  expect((await service.getFileScope({ cwd })).sessionId).toBe(scope.sessionId)
  await expect(service.getFileScope({ cwd: 'relative/path' })).rejects.toThrow('非法会话标识')
  await expect(service.getFileScope({ cwd: 'E:/bad\npath' })).rejects.toThrow('非法会话标识')
})

it('uses terminal cwd for an active-but-unindexed session and still rejects invalid ids', async () => {
  const { cwd, service } = await fixture()
  const SID = '11111111-1111-4111-8111-111111111111'
  expect(await service.getFileScope({ sessionId: SID, cwd })).toEqual({ sessionId: SID, cwd })
  await expect(service.getFileScope({ sessionId: 'not-a-session', cwd })).rejects.toThrow('非法会话标识')
})