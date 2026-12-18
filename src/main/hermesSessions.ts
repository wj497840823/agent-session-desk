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
  close(): void
}

type DatabaseSyncCtor = new (path: string, opts?: object) => DatabaseSyncInstance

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
  try {
    db = new DatabaseSync(hermesStateDbPath(configuredHome), { readOnly: true })
    // sessions.title 常为 NULL，用第一条用户消息做标题回退。
    const rows = db
      .prepare(
        `SELECT s.id, s.title, s.cwd, s.started_at, s.message_count,
                (SELECT m.content FROM messages m
                  WHERE m.session_id = s.id AND m.role = 'user'
                  ORDER BY m.timestamp ASC LIMIT 1) AS preview
           FROM sessions s
          WHERE s.message_count > 0
          ORDER BY s.started_at DESC
          LIMIT ?`
      )
      .all(limit) as (SessionRow & { preview: string | null })[]
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      cwd: row.cwd?.trim() || homedir(),
      startedAt: row.started_at ? Math.round(row.started_at * 1000) : 0,
      messageCount: row.message_count ?? 0,
      preview: row.preview ? row.preview.replace(/\s+/g, ' ').trim().slice(0, 120) : null
    }))
  } catch {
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
    const rows = db
      .prepare(
        `SELECT content FROM messages
          WHERE session_id = ? AND role = 'user'
          ORDER BY timestamp ASC
          LIMIT 1`
      )
      .all(sessionId) as { content: string | null }[]
    const content = rows[0]?.content
    if (!content) return null
    return content.replace(/\s+/g, ' ').trim().slice(0, 120)
  } catch {
    return null
  } finally {
    db?.close()
  }
}