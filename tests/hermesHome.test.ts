import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers'
import {
  describeHermesHome,
  hermesHomeDir,
  hermesSessionPreview,
  hermesStateDbPath,
  listHermesSessions
} from '../src/main/hermesSessions'

interface SqliteStatement {
  run(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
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

const sqlite = loadSqlite()

function requireSqlite(): new (path: string) => SqliteDb {
  if (!sqlite) throw new Error('node:sqlite 不可用')
  return sqlite
}

function withDb<T>(dbPath: string, run: (db: SqliteDb) => T): T {
  const DatabaseSync = requireSqlite()
  const db = new DatabaseSync(dbPath)
  try {
    return run(db)
  } finally {
    db.close()
  }
}

const dirs: string[] = []
afterEach(async () => {
  const pending = dirs.splice(0)
  for (const dir of pending) await rm(dir, { recursive: true, force: true })
})

async function createStateDb(setup: (db: SqliteDb) => void): Promise<string> {
  const dir = await tempDir()
  dirs.push(dir)
  withDb(join(dir, 'state.db'), setup)
  return dir
}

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
})

describe.skipIf(!sqlite)('Hermes state.db 兼容读取', () => {
  it('兼容旧版 schema：sessions 缺 cwd 列时仍能列出会话', async () => {
    const dir = await createStateDb((db) => {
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
    })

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
    const dir = await createStateDb((db) => {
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
    })

    const sessions = listHermesSessions(10, dir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].title).toBeNull()
    expect(sessions[0].cwd).toBe(homedir())
    expect(sessions[0].startedAt).toBe(0)
    expect(sessions[0].messageCount).toBe(2)
    expect(sessions[0].preview).toBe('最小旧库消息')
    expect(hermesSessionPreview('20261218_100536_abcdef', dir)).toBe('最小旧库消息')
  })

  it('缺少 message_count 列时用消息计数过滤并返回数量', async () => {
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          started_at REAL,
          title TEXT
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
        'INSERT INTO sessions (id, started_at, title) VALUES (?, ?, ?)'
      ).run('20261218_100536_aaaaaa', 1766000000, '有消息')
      db.prepare(
        'INSERT INTO sessions (id, started_at, title) VALUES (?, ?, ?)'
      ).run('20261218_100000_bbbbbb', 1765990000, '空会话')
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES (?, ?, ?, ?)`
      ).run('20261218_100536_aaaaaa', 'user', '第一条', 1766000001)
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES (?, ?, ?, ?)`
      ).run('20261218_100536_aaaaaa', 'assistant', '回复', 1766000002)
    })

    const sessions = listHermesSessions(10, dir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].id).toBe('20261218_100536_aaaaaa')
    expect(sessions[0].messageCount).toBe(2)
    expect(sessions[0].preview).toBe('第一条')
  })

  it('有 message_count 列但旧数据为 NULL/0 时回退到消息计数', async () => {
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          started_at REAL,
          message_count INTEGER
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
        'INSERT INTO sessions (id, started_at, message_count) VALUES (?, ?, ?)'
      ).run('20261218_100536_aaaaaa', 1766000000, null)
      db.prepare(
        'INSERT INTO sessions (id, started_at, message_count) VALUES (?, ?, ?)'
      ).run('20261218_100000_bbbbbb', 1765990000, 0)
      db.prepare(
        'INSERT INTO sessions (id, started_at, message_count) VALUES (?, ?, ?)'
      ).run('20261218_090000_cccccc', 1765980000, 0)
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES (?, ?, ?, ?)`
      ).run('20261218_100536_aaaaaa', 'user', '消息 A', 1766000001)
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES (?, ?, ?, ?)`
      ).run('20261218_100000_bbbbbb', 'user', '消息 B', 1765990001)
    })

    const sessions = listHermesSessions(10, dir)
    expect(sessions.map((item) => item.id)).toEqual([
      '20261218_100536_aaaaaa',
      '20261218_100000_bbbbbb'
    ])
    expect(sessions.map((item) => item.messageCount)).toEqual([1, 1])
  })

  it('缺少 started_at 时按 id 倒序截断，优先返回最新会话', async () => {
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          message_count INTEGER
        );
      `)
      for (const id of [
        '20261218_100000_aaaaaa',
        '20261218_110000_bbbbbb',
        '20261218_120000_cccccc'
      ]) {
        db.prepare('INSERT INTO sessions (id, message_count) VALUES (?, ?)').run(id, 1)
      }
    })

    const sessions = listHermesSessions(2, dir)
    expect(sessions.map((item) => item.id)).toEqual([
      '20261218_120000_cccccc',
      '20261218_110000_bbbbbb'
    ])
  })

  it('兼容声明为大写列名的旧库', async () => {
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          ID TEXT PRIMARY KEY,
          CWD TEXT,
          TITLE TEXT,
          STARTED_AT REAL,
          MESSAGE_COUNT INTEGER
        );
        CREATE TABLE messages (
          ID INTEGER PRIMARY KEY AUTOINCREMENT,
          SESSION_ID TEXT,
          ROLE TEXT,
          CONTENT TEXT,
          TIMESTAMP REAL
        );
      `)
      db.prepare(
        `INSERT INTO sessions (ID, CWD, TITLE, STARTED_AT, MESSAGE_COUNT)
         VALUES (?, ?, ?, ?, ?)`
      ).run('20261218_100536_abcdef', '/tmp/project', '大写列库', 1766000000, 1)
      db.prepare(
        `INSERT INTO messages (SESSION_ID, ROLE, CONTENT, TIMESTAMP)
         VALUES (?, ?, ?, ?)`
      ).run('20261218_100536_abcdef', 'user', '大写列消息', 1766000001)
    })

    const sessions = listHermesSessions(10, dir)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      id: '20261218_100536_abcdef',
      cwd: '/tmp/project',
      title: '大写列库',
      startedAt: 1766000000 * 1000,
      messageCount: 1,
      preview: '大写列消息'
    })
  })

  it('started_at 为 ISO 文本时解析为时间戳，非法文本降级为 0', async () => {
    const iso = '2026-12-18T10:00:00Z'
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          message_count INTEGER,
          started_at TEXT
        );
      `)
      db.prepare(
        'INSERT INTO sessions (id, message_count, started_at) VALUES (?, ?, ?)'
      ).run('20261218_100536_aaaaaa', 1, iso)
      db.prepare(
        'INSERT INTO sessions (id, message_count, started_at) VALUES (?, ?, ?)'
      ).run('20261218_090000_bbbbbb', 1, 'not-a-date')
    })

    const sessions = listHermesSessions(10, dir)
    expect(sessions.find((item) => item.id === '20261218_100536_aaaaaa')?.startedAt)
      .toBe(Date.parse(iso))
    expect(sessions.find((item) => item.id === '20261218_090000_bbbbbb')?.startedAt).toBe(0)
  })

  it('数据库损坏时输出带路径的失败日志', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const dbPath = join(dir, 'state.db')
    await writeFile(dbPath, 'not a sqlite database')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(listHermesSessions(10, dir)).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('读取会话列表失败')
      expect(String(warn.mock.calls[0][0])).toContain(dbPath)

      warn.mockClear()
      expect(hermesSessionPreview('20261218_100536_619d39', dir)).toBeNull()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('读取会话预览失败')
      expect(String(warn.mock.calls[0][0])).toContain(dbPath)
    } finally {
      warn.mockRestore()
    }
  })

  it('数据库被锁时在限定时间内失败并记录日志', async () => {
    const dir = await createStateDb((db) => {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          message_count INTEGER
        );
      `)
      db.prepare('INSERT INTO sessions (id, message_count) VALUES (?, ?)').run(
        '20261218_100536_abcdef',
        1
      )
    })
    const DatabaseSync = requireSqlite()
    const locker = new DatabaseSync(join(dir, 'state.db'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      locker.exec('BEGIN EXCLUSIVE')
      const started = Date.now()
      expect(listHermesSessions(10, dir)).toEqual([])
      const elapsed = Date.now() - started
      expect(elapsed).toBeLessThan(2_000)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('读取会话列表失败')
    } finally {
      try {
        locker.exec('ROLLBACK')
      } catch {
        // The lock may already be released.
      }
      locker.close()
      warn.mockRestore()
    }
  })
})