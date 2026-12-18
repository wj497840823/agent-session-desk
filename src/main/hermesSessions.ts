import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { HermesPathInfo, HermesSessionSummary } from '@shared/types'

/**
 * 读取 Hermes 会话库 state.db（SQLite）。
 * 使用 Electron 45 自带的 node:sqlite（只读打开，不写库），
 * 避免引入 better-sqlite3 原生依赖。
 *
 * 数据目录可由设置项 settings.hermesHome 覆盖：
 * 留空 / 未配置时使用默认 ~/.hermes；可填 Hermes 主目录
 * （含 state.db 的目录，如 ~/.hermes/profiles/<名称>），
 * 也可直接填 state.db 文件路径。
 */

interface SessionRow {
  id: string
  title: string | null
  cwd: string | null
  started_at: number | null
  message_count: number | null
}

interface DatabaseSyncInstance {
  prepare(sql: string): { all(...params: unknown[]): unknown[] }
  exec?(sql: string): void
  close(): void
}

type DatabaseSyncCtor = new (path: string, opts?: object) => DatabaseSyncInstance

/** 读取表的实际列集合；表不存在或查询失败时返回空集合。 */
function tableColumns(db: DatabaseSyncInstance, table: 'sessions' | 'messages'): Set<string> {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[]
    return new Set(
      rows
        .map((row) => row.name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0)
    )
  } catch {
    return new Set()
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 展开路径开头的 ~。 */
export function expandHome(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

function isDbFile(input: string): boolean {
  return /\.(db|sqlite|sqlite3)$/i.test(input)
}

/** Hermes 主目录（即 HERMES_HOME）。配置可以是主目录，也可以直接是 state.db 路径。 */
export function hermesHomeDir(configured?: string): string {
  const expanded = expandHome(configured ?? '')
  if (!expanded) return join(homedir(), '.hermes')
  const absolute = resolve(expanded)
  return isDbFile(absolute) ? dirname(absolute) : absolute
}

export function hermesStateDbPath(configured?: string): string {
  const expanded = expandHome(configured ?? '')
  if (!expanded) return join(homedir(), '.hermes', 'state.db')
  const absolute = resolve(expanded)
  return isDbFile(absolute) ? absolute : join(absolute, 'state.db')
}

export function hermesDbExists(configured?: string): boolean {
  return existsSync(hermesStateDbPath(configured))
}

/** 解析用户填写的 Hermes 目录，返回实际生效的路径与是否存在。 */
export function describeHermesHome(configured?: string): HermesPathInfo {
  const home = hermesHomeDir(configured)
  const dbPath = hermesStateDbPath(configured)
  return { home, dbPath, exists: existsSync(dbPath) }
}

function loadDatabaseSync(): DatabaseSyncCtor | null {
  try {
    // Electron 主进程与 Node 22.3+ 都提供 process.getBuiltinModule，
    // 不依赖 require 是否存在（vitest 的 ESM 环境下没有 require）。
    const getBuiltin = (process as unknown as {
      getBuiltinModule?: (id: string) => unknown
    }).getBuiltinModule
    const mod =
      (typeof getBuiltin === 'function' ? getBuiltin('node:sqlite') : undefined) ??
      (typeof require === 'function' ? require('node:sqlite') : undefined)
    const ctor = (mod as { DatabaseSync?: unknown } | undefined)?.DatabaseSync
    return typeof ctor === 'function' ? (ctor as DatabaseSyncCtor) : null
  } catch {
    return null
  }
}

export function listHermesSessions(
  limit = 50,
  configuredHome?: string
): HermesSessionSummary[] {
  if (!hermesDbExists(configuredHome)) return []
  const DatabaseSync = loadDatabaseSync()
  if (!DatabaseSync) return []

  let db: DatabaseSyncInstance | null = null
  let dbPath = ''
  try {
    dbPath = hermesStateDbPath(configuredHome)
    db = new DatabaseSync(dbPath, { readOnly: true })
    // Hermes 写入期间可能持有锁，稍作等待避免直接读失败。
    try {
      db.exec?.('PRAGMA busy_timeout = 3000')
    } catch {
      // 忽略：老版本 SQLite 不支持该 PRAGMA 也不影响只读查询。
    }

    // 不同 Hermes 版本的 state.db schema 有差异（如旧版 sessions 表没有 cwd 列），
    // 先探测实际列，再动态拼 SQL，缺列时降级为 NULL / 计数子查询，避免整条查询报错。
    const sessionCols = tableColumns(db, 'sessions')
    if (!sessionCols.has('id')) return []
    const messageCols = tableColumns(db, 'messages')
    const hasMessageRefs = messageCols.has('session_id') && messageCols.has('content')

    const titleExpr = sessionCols.has('title') ? 's.title' : 'NULL'
    const cwdExpr = sessionCols.has('cwd') ? 's.cwd' : 'NULL'
    const startedAtExpr = sessionCols.has('started_at') ? 's.started_at' : 'NULL'
    const countSubquery = hasMessageRefs
      ? '(SELECT COUNT(*) FROM messages m2 WHERE m2.session_id = s.id)'
      : '0'
    const messageCountExpr = sessionCols.has('message_count')
      ? 's.message_count'
      : countSubquery

    let previewExpr = 'NULL'
    if (hasMessageRefs) {
      const roleFilter = messageCols.has('role') ? " AND m.role = 'user'" : ''
      const orderBy = messageCols.has('timestamp') ? ' ORDER BY m.timestamp ASC' : ''
      previewExpr = `(SELECT m.content FROM messages m
                        WHERE m.session_id = s.id${roleFilter}${orderBy} LIMIT 1)`
    }

    const whereClause = sessionCols.has('message_count')
      ? 'WHERE s.message_count > 0'
      : hasMessageRefs
        ? `WHERE ${countSubquery} > 0`
        : ''
    const orderClause = sessionCols.has('started_at') ? 'ORDER BY s.started_at DESC' : ''

    // sessions.title 常为 NULL，用第一条用户消息做标题回退。
    const rows = db
      .prepare(
        `SELECT s.id AS id, ${titleExpr} AS title, ${cwdExpr} AS cwd,
                ${startedAtExpr} AS started_at, ${messageCountExpr} AS message_count,
                ${previewExpr} AS preview
           FROM sessions s
           ${whereClause}
           ${orderClause}
          LIMIT ?`
      )
      .all(limit) as (SessionRow & { preview: string | null })[]
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      cwd: row.cwd?.trim() || homedir(),
      startedAt: row.started_at ? Math.round(Number(row.started_at) * 1000) : 0,
      messageCount: Number(row.message_count) || 0,
      preview: row.preview ? row.preview.replace(/\s+/g, ' ').trim().slice(0, 120) : null
    }))
  } catch (error) {
    console.warn(`[hermes] 读取会话列表失败 (${dbPath || hermesStateDbPath(configuredHome)}): ${errorMessage(error)}`)
    return []
  } finally {
    db?.close()
  }
}

/**
 * 取会话第一条用户消息作为标题回退（Hermes sessions.title 常为 NULL）。
 */
export function hermesSessionPreview(
  sessionId: string,
  configuredHome?: string
): string | null {
  if (!hermesDbExists(configuredHome)) return null
  const DatabaseSync = loadDatabaseSync()
  if (!DatabaseSync) return null
  let db: DatabaseSyncInstance | null = null
  try {
    db = new DatabaseSync(hermesStateDbPath(configuredHome), { readOnly: true })
    try {
      db.exec?.('PRAGMA busy_timeout = 3000')
    } catch {
      // 同上，忽略。
    }
    const messageCols = tableColumns(db, 'messages')
    if (!messageCols.has('session_id') || !messageCols.has('content')) return null
    const roleFilter = messageCols.has('role') ? " AND role = 'user'" : ''
    const orderBy = messageCols.has('timestamp') ? ' ORDER BY timestamp ASC' : ''
    const rows = db
      .prepare(
        `SELECT content FROM messages
          WHERE session_id = ?${roleFilter}${orderBy}
          LIMIT 1`
      )
      .all(sessionId) as { content: string | null }[]
    const content = rows[0]?.content
    if (!content) return null
    return content.replace(/\s+/g, ' ').trim().slice(0, 120)
  } catch (error) {
    console.warn(`[hermes] 读取会话预览失败: ${errorMessage(error)}`)
    return null
  } finally {
    db?.close()
  }
}