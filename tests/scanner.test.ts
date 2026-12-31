import { mkdir, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfigStore } from '../src/main/config'
import { Scanner } from '../src/main/scanner'
import { tempDir, writeJsonl } from './helpers'

const SID1 = '44444444-4444-4444-8444-444444444444'
const SID2 = '55555555-5555-4555-8555-555555555555'
const H1 = '66666666-6666-4666-8666-666666666666'
const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

async function setup() {
  const root = await tempDir()
  const configDir = await tempDir()
  const realProject = await tempDir()
  dirs.push(root, configDir, realProject)
  const projectDir = join(root, 'E--demo')
  await mkdir(projectDir, { recursive: true })
  await writeJsonl(join(projectDir, `${SID1}.jsonl`), [
    {
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-11-13T10:00:00.000Z',
      cwd: realProject,
      sessionId: SID1,
      origin: { kind: 'human' },
      message: { role: 'user', content: '第一个会话' }
    },
    { type: 'ai-title', aiTitle: '会话一', sessionId: SID1 }
  ])
  await writeJsonl(join(projectDir, `${SID2}.jsonl`), [
    {
      type: 'user',
      uuid: 'u2',
      timestamp: '2026-11-14T10:00:00.000Z',
      cwd: realProject,
      sessionId: SID2,
      origin: { kind: 'human' },
      message: { role: 'user', content: '第二个会话' }
    }
  ])
  await mkdir(join(projectDir, SID1), { recursive: true })
  const config = new ConfigStore(configDir)
  await config.setFavorite(SID1, true)
  return { root, configDir, projectDir, realProject, config }
}

describe('Scanner', () => {
  it('scans projects, sessions, favorites and sidecars', async () => {
    const { root, configDir, projectDir, realProject, config } = await setup()
    const result = await new Scanner(
      root,
      config,
      join(configDir, 'history.jsonl')
    ).scan()

    expect(result.snapshot.dataRootExists).toBe(true)
    expect(result.snapshot.projects).toHaveLength(1)
    expect(result.snapshot.projects[0]).toMatchObject({
      key: 'E--demo',
      name: basename(realProject),
      path: realProject,
      sessionCount: 2
    })
    expect(result.snapshot.sessions).toHaveLength(2)

    const first = result.snapshot.sessions.find((session) => session.id === SID1)
    expect(first).toMatchObject({
      title: '会话一',
      favorite: true,
      cwdExists: true,
      hasSidecar: true,
      messageCount: 1
    })
    expect(result.sessionFiles[`E--demo/${SID1}`]).toBe(
      join(projectDir, `${SID1}.jsonl`)
    )
    expect(result.projectPaths['E--demo']).toBe(realProject)
  })

  it('applies custom titles to transcript sessions', async () => {
    const { root, config } = await setup()
    await config.setSessionTitle(SID1, '自定义活动会话')

    const result = await new Scanner(root, config).scan()

    expect(result.snapshot.sessions.find((session) => session.id === SID1)).toMatchObject({
      title: '自定义活动会话',
      titleSource: 'custom'
    })
    expect(result.snapshot.sessions.find((session) => session.id === SID2)?.titleSource).not.toBe(
      'custom'
    )
  })

  it('writes the metadata cache', async () => {
    const { root, configDir, config } = await setup()
    await new Scanner(root, config, join(configDir, 'history.jsonl')).scan()
    const cache = JSON.parse(await readFile(join(configDir, 'cache.json'), 'utf8'))
    expect(Object.keys(cache.sessions)).toHaveLength(2)
    expect(cache.version).toBe(1)
  })

  it('returns an empty snapshot when the data root is missing', async () => {
    const configDir = await tempDir()
    dirs.push(configDir)
    const result = await new Scanner(
      join(configDir, 'missing'),
      new ConfigStore(configDir),
      join(configDir, 'missing-history.jsonl')
    ).scan()
    expect(result.snapshot.dataRootExists).toBe(false)
    expect(result.snapshot.projects).toEqual([])
    expect(result.snapshot.sessions).toEqual([])
  })

  it('ignores legacy history.jsonl records', async () => {
    const { root, configDir, realProject, config } = await setup()
    const historyFile = join(configDir, 'history.jsonl')
    await writeJsonl(historyFile, [
      {
        display: '与 transcript 重复的提示',
        pastedContents: {},
        timestamp: 1000,
        project: realProject,
        sessionId: SID1
      },
      {
        display: '仅历史会话一',
        pastedContents: {},
        timestamp: 2000,
        project: realProject,
        sessionId: H1
      }
    ])

    const result = await new Scanner(root, config, historyFile).scan()
    expect(result.snapshot.transcriptCount).toBe(2)
    expect(result.snapshot.historyOnlyCount).toBe(0)
    expect(result.snapshot.historyFileExists).toBe(false)
    expect(result.snapshot.sessions).toHaveLength(2)
    expect(result.historyRecords).toEqual({})
  })

  it('does not rewrite the metadata cache when nothing changed', async () => {
    const { root, configDir, config } = await setup()
    const historyFile = join(configDir, 'history.jsonl')
    await new Scanner(root, config, historyFile).scan()
    const writeCache = vi.spyOn(config, 'writeCache')
    await new Scanner(root, config, historyFile).scan()
    expect(writeCache).not.toHaveBeenCalled()
    writeCache.mockRestore()
  })

  it('hides sessions superseded by a Claude Code background continuation', async () => {
    // Claude Code 2.1 的 exit handoff / /background 会把会话复制成新 ID，并在老文件
    // 末尾追加 continued-in。老 ID 用 --resume 打不开（"running in the background"），
    // 所以列表只保留接续后的新会话。
    const root = await tempDir()
    const configDir = await tempDir()
    const realProject = await tempDir()
    dirs.push(root, configDir, realProject)
    const projectDir = join(root, 'E--demo')
    await mkdir(projectDir, { recursive: true })
    await writeJsonl(join(projectDir, `${SID1}.jsonl`), [
      {
        type: 'user',
        uuid: 'u1',
        timestamp: '2026-11-13T10:00:00.000Z',
        cwd: realProject,
        sessionId: SID1,
        origin: { kind: 'human' },
        message: { role: 'user', content: '后台会话前的历史' }
      },
      {
        type: 'continued-in',
        timestamp: '2026-11-13T11:00:00.000Z',
        sessionId: SID1,
        continuedInSessionId: SID2
      }
    ])
    await writeJsonl(join(projectDir, `${SID2}.jsonl`), [
      {
        type: 'user',
        uuid: 'u2',
        timestamp: '2026-11-13T11:00:00.000Z',
        cwd: realProject,
        sessionId: SID2,
        origin: { kind: 'human' },
        message: { role: 'user', content: '后台会话继续的历史' }
      }
    ])

    const result = await new Scanner(root, new ConfigStore(configDir)).scan()
    expect(result.snapshot.sessions.map((session) => session.id)).toEqual([SID2])
    expect(result.sessionFiles[`E--demo/${SID1}`]).toBeUndefined()
    expect(result.sessionFiles[`E--demo/${SID2}`]).toBeDefined()
    expect(result.snapshot.projects[0].sessionCount).toBe(1)
  })

  it('keeps a superseded session visible when its continuation is missing', async () => {
    const root = await tempDir()
    const configDir = await tempDir()
    const realProject = await tempDir()
    dirs.push(root, configDir, realProject)
    const projectDir = join(root, 'E--demo')
    await mkdir(projectDir, { recursive: true })
    await writeJsonl(join(projectDir, `${SID1}.jsonl`), [
      {
        type: 'user',
        uuid: 'u1',
        timestamp: '2026-11-13T10:00:00.000Z',
        cwd: realProject,
        sessionId: SID1,
        origin: { kind: 'human' },
        message: { role: 'user', content: '接续目标已被清理' }
      },
      {
        type: 'continued-in',
        timestamp: '2026-11-13T11:00:00.000Z',
        sessionId: SID1,
        continuedInSessionId: SID2
      }
    ])

    const result = await new Scanner(root, new ConfigStore(configDir)).scan()
    expect(result.snapshot.sessions.map((session) => session.id)).toEqual([SID1])
  })

  it('skips local-command stub sessions with no user or assistant records', async () => {
    const root = await tempDir()
    const configDir = await tempDir()
    const realProject = await tempDir()
    dirs.push(root, configDir, realProject)
    const projectDir = join(root, 'E--demo')
    await mkdir(projectDir, { recursive: true })
    await writeJsonl(join(projectDir, `${SID1}.jsonl`), [
      { type: 'ai-title', aiTitle: '空壳会话', sessionId: SID1 }
    ])
    await writeJsonl(join(projectDir, `${SID2}.jsonl`), [
      {
        type: 'user',
        uuid: 'u2',
        timestamp: '2026-11-13T10:00:00.000Z',
        cwd: realProject,
        sessionId: SID2,
        origin: { kind: 'human' },
        message: { role: 'user', content: '真实会话' }
      }
    ])

    const result = await new Scanner(root, new ConfigStore(configDir)).scan()
    expect(result.snapshot.sessions.map((session) => session.id)).toEqual([SID2])
  })

  it('keeps cache stable across rescans when stub and superseded sessions are skipped', async () => {
    const root = await tempDir()
    const configDir = await tempDir()
    const realProject = await tempDir()
    dirs.push(root, configDir, realProject)
    const projectDir = join(root, 'E--demo')
    await mkdir(projectDir, { recursive: true })
    await writeJsonl(join(projectDir, `${SID1}.jsonl`), [
      {
        type: 'user',
        uuid: 'u1',
        timestamp: '2026-11-13T10:00:00.000Z',
        cwd: realProject,
        sessionId: SID1,
        origin: { kind: 'human' },
        message: { role: 'user', content: '被接续的旧会话' }
      },
      {
        type: 'continued-in',
        timestamp: '2026-11-13T11:00:00.000Z',
        sessionId: SID1,
        continuedInSessionId: SID2
      }
    ])
    await writeJsonl(join(projectDir, `${SID2}.jsonl`), [
      {
        type: 'user',
        uuid: 'u2',
        timestamp: '2026-11-13T11:00:00.000Z',
        cwd: realProject,
        sessionId: SID2,
        origin: { kind: 'human' },
        message: { role: 'user', content: '接续后的会话' }
      }
    ])
    await writeJsonl(join(projectDir, `${H1}.jsonl`), [
      { type: 'ai-title', aiTitle: '空壳会话', sessionId: H1 }
    ])
    const config = new ConfigStore(configDir)
    const historyFile = join(configDir, 'history.jsonl')
    const first = await new Scanner(root, config, historyFile).scan()
    expect(first.snapshot.sessions.map((session) => session.id)).toEqual([SID2])
    const cache = JSON.parse(await readFile(join(configDir, 'cache.json'), 'utf8'))
    expect(Object.keys(cache.sessions)).toHaveLength(3)

    const writeCache = vi.spyOn(config, 'writeCache')
    const second = await new Scanner(root, config, historyFile).scan()
    expect(second.snapshot.sessions.map((session) => session.id)).toEqual([SID2])
    expect(writeCache).not.toHaveBeenCalled()
    writeCache.mockRestore()
  })

})
