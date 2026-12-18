import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tempDir } from './helpers'
import {
  describeHermesHome,
  hermesHomeDir,
  hermesSessionPreview,
  hermesStateDbPath,
  listHermesSessions
} from '../src/main/hermesSessions'

interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): { run(...params: unknown[]): unknown }
  close(): void
}

function loadSqlite(): (new (path: string) => SqliteDb) | null {
  try {
    const getBuiltin = (process as unknown as {
      getBuiltinModule?: (id: string) => unknown
    }).getBuiltinModule
    const mod =
      (typeof getBuiltin === 'function' ? getBuiltin('node:sqlite') : undefined) ??
      (typeof require === 'function' ? require('node:sqlite') : undefined)
    const ctor = (mod as { DatabaseSync?: unknown } | undefined)?.DatabaseSync
    return typeof ctor === 'function' ? (ctor as new (path: string) => SqliteDb) : null
  } catch {
    return null
  }
}

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('Hermes 数据目录解析', () => {
  it('空路径回落到默认 ~/.hermes', () => {
    expect(hermesHomeDir('')).toBe(join(homedir(), '.hermes'))
    expect(hermesStateDbPath('')).toBe(join(homedir(), '.hermes', 'state.db'))
    expect(hermesHomeDir(undefined)).toBe(join(homedir(), '.hermes'))
  })

  it('支持 ~ 展开', () => {
    expect(hermesHomeDir('~')).toBe(homedir())
    expect(hermesHomeDir('~/custom-hermes')).toBe(join(homedir(), 'custom-hermes'))
    expect(hermesStateDbPath('~/profiles/work')).toBe(
      join(homedir(), 'profiles', 'work', 'state.db')
    )
  })

  it('直接填 state.db 路径也认', () => {
    const dir = resolve('hermes-data')
    const configured = join(dir, 'state.db')
    expect(hermesHomeDir(configured)).toBe(dir)
    expect(hermesStateDbPath(configured)).toBe(configured)
  })

  it('describeHermesHome 报存在性', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const empty = describeHermesHome(dir)
    expect(empty.exists).toBe(false)
    expect(empty.dbPath).toBe(join(dir, 'state.db'))

    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'state.db'), '')
    const found = describeHermesHome(dir)
    expect(found.exists).toBe(true)
  })

  it('listHermesSessions 用自定义目录读库', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    // 无库时返回空数组，不能抛错
    expect(listHermesSessions(10, dir)).toEqual([])
    expect(listHermesSessions(10, join(dir, 'nope'))).toEqual([])
  })

  it('兼容旧版 schema：sessions 缺 cwd 列时仍能列出会话', async () => {
    const DatabaseSync = loadSqlite()
    if (!DatabaseSync) return
    const dir = await tempDir()
    dirs.push(dir)
    const dbPath = join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        source TEXT,
        user_id TEXT,
        model TEXT,
        model_config TEXT,
        system_prompt TEXT,
        parent_session_id TEXT,
        started_at REAL,
        ended_at REAL,
        end_reason TEXT,
        message_count INTEGER,
        title TEXT,
        api_call_count INTEGER
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT,
        role TEXT,
        content TEXT,
        timestamp REAL
      );
    `)
    db.prepare(
      `INSERT INTO sessions (id, source, started_at, message_count, title)
       VALUES (?, ?, ?, ?, ?)`
    ).run('20261218_100536_619d39', 'cli', 1766000000, 3, '旧版标题')
    db.prepare(
      `INSERT INTO sessions (id, source, started_at, message_count, title)
       VALUES (?, ?, ?, ?, ?)`
    ).run('20261218_100000_000000', 'cli', 1765990000, 0, '空会话')
    db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp)
       VALUES (?, ?, ?, ?)`
    ).run('20261218_100536_619d39', 'user', '  你好   旧版本  ', 1766000001)
    db.close()

    const sessions = listHermesSessions(10, dir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].id).toBe('20261218_100536_619d39')
    expect(sessions[0].title).toBe('旧版标题')
    expect(sessions[0].cwd).toBe(homedir())
    expect(sessions[0].messageCount).toBe(3)
    expect(sessions[0].startedAt).toBe(1766000000 * 1000)
    expect(sessions[0].preview).toBe('你好 旧版本')
    expect(hermesSessionPreview('20261218_100536_619d39', dir)).toBe('你好 旧版本')
  })

  it('极端旧 schema：缺少 title/cwd/started_at/role/timestamp 也能降级读取', async () => {
    const DatabaseSync = loadSqlite()
    if (!DatabaseSync) return
    const dir = await tempDir()
    dirs.push(dir)
    const dbPath = join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        message_count INTEGER
      );
      CREATE TABLE messages (
        session_id TEXT,
        content TEXT
      );
    `)
    db.prepare('INSERT INTO sessions (id, message_count) VALUES (?, ?)').run(
      '20261218_100536_abcdef',
      2
    )
    db.prepare('INSERT INTO messages (session_id, content) VALUES (?, ?)').run(
      '20261218_100536_abcdef',
      '最小旧库消息'
    )
    db.close()

    const sessions = listHermesSessions(10, dir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].title).toBeNull()
    expect(sessions[0].cwd).toBe(homedir())
    expect(sessions[0].startedAt).toBe(0)
    expect(sessions[0].messageCount).toBe(2)
    expect(sessions[0].preview).toBe('最小旧库消息')
    expect(hermesSessionPreview('20261218_100536_abcdef', dir)).toBe('最小旧库消息')
  })
})