import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AppServices } from '../src/main/services'
import { ConfigStore } from '../src/main/config'
import { tempDir, writeJsonl } from './helpers'

const mocked = vi.hoisted(() => ({ trash: vi.fn() }))
vi.mock('electron', () => ({ dialog: {}, shell: { trashItem: mocked.trash } }))
const dirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  mocked.trash.mockReset()
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

async function fixture() {
  const dir = await tempDir()
  dirs.push(dir)
  const root = join(dir, 'projects')
  await mkdir(join(root, 'demo'), { recursive: true })
  const ids = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222'
  ]
  for (const id of ids) {
    await writeJsonl(join(root, 'demo', id + '.jsonl'), [
      {
        type: 'user',
        uuid: id,
        sessionId: id,
        cwd: dir,
        message: { role: 'user', content: '原始标题' }
      }
    ])
  }
  const config = new ConfigStore(join(dir, 'config'))
  const service = new AppServices(root, config, () => null)
  await service.getSnapshot()
  return { service, config, ids, keys: ids.map((id) => 'demo/' + id) }
}

it('renames a session and returns the refreshed snapshot', async () => {
  const { service, config, ids, keys } = await fixture()

  const snapshot = await service.renameSession(keys[0], '  自定义名称  ')

  expect(snapshot.sessions.find((session) => session.id === ids[0])).toMatchObject({
    title: '自定义名称',
    titleSource: 'custom'
  })
  expect(await config.readTitles()).toEqual({ [ids[0]]: '自定义名称' })
  expect((await service.getSnapshot()).sessions.find((s) => s.id === ids[0])?.title).toBe(
    '自定义名称'
  )
})

it('clears an override and restores the derived title', async () => {
  const { service, config, ids, keys } = await fixture()
  await service.renameSession(keys[0], '自定义名称')

  const snapshot = await service.renameSession(keys[0], '   ')

  expect(snapshot.sessions.find((session) => session.id === ids[0])).toMatchObject({
    title: '原始标题',
    titleSource: 'first-prompt'
  })
  expect(await config.readTitles()).toEqual({})
})

it('rejects invalid keys, oversized titles and control characters', async () => {
  const { service, config, keys } = await fixture()

  await expect(service.renameSession('demo/not-a-uuid', '名称')).rejects.toThrow('非法会话标识')
  await expect(service.renameSession(keys[0], 'x'.repeat(81))).rejects.toThrow('80')
  await expect(service.renameSession(keys[0], '两行\n标题')).rejects.toThrow('控制字符')
  expect(await config.readTitles()).toEqual({})
})

it('removes the stored title when the session is deleted', async () => {
  const { service, config, ids, keys } = await fixture()
  mocked.trash.mockImplementation(async (path: string) => {
    await rm(path)
  })
  await service.renameSession(keys[1], '待删除')

  await service.deleteSessions([keys[1]])

  expect(await config.readTitles()).toEqual({})
  expect(await config.readFavorites()).toEqual([])
})