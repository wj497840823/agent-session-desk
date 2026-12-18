import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  DEFAULT_APP_SETTINGS,
  MAX_SESSION_TITLE_LENGTH,
  type AppSettings,
  type AppTheme,
  type SessionClickAction,
  type TerminalPermissionMode
} from '@shared/types'
import type { SessionMeta } from './parser'
import { normalizeClaudeEnv } from '@shared/env'

export interface CachedMeta {
  mtimeMs: number
  size: number
  meta: SessionMeta
}

export interface MetaCache {
  version: 1
  sessions: Record<string, CachedMeta>
}

interface AppConfig {
  version: 1
  favorites: string[]
  titles?: Record<string, string>
  settings?: Partial<AppSettings>
}

const DEFAULT_CONFIG: AppConfig = { version: 1, favorites: [] }

function normalizeTitles(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const titles: Record<string, string> = {}
  for (const [sessionId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') continue
    const title = value.trim().slice(0, MAX_SESSION_TITLE_LENGTH)
    if (title) titles[sessionId] = title
  }
  return titles
}

function withTitles(config: AppConfig, titles: Record<string, string>): AppConfig {
  return {
    version: 1,
    favorites: config.favorites,
    ...(Object.keys(titles).length > 0 ? { titles } : {}),
    ...(config.settings ? { settings: config.settings } : {})
  }
}
const THEMES: AppTheme[] = ['system', 'light', 'dark']
const PERMISSION_MODES: TerminalPermissionMode[] = [
  'follow',
  'manual',
  'auto',
  'acceptEdits',
  'plan',
  'dontAsk',
  'bypassPermissions'
]
const SESSION_CLICK_ACTIONS: SessionClickAction[] = ['continue', 'record']

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? (value as T) : fallback
  } catch {
    return fallback
  }
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, JSON.stringify(value, null, 2), 'utf8')
    await rename(tempPath, filePath)
  } finally {
    await unlink(tempPath).catch(() => undefined)
  }
}

function normalizeSettings(raw: Partial<AppSettings> | undefined): AppSettings {
  const settings = raw ?? {}
  return {
    loadHistory:
      typeof settings.loadHistory === 'boolean'
        ? settings.loadHistory
        : DEFAULT_APP_SETTINGS.loadHistory,
    loadActiveSessions:
      typeof settings.loadActiveSessions === 'boolean'
        ? settings.loadActiveSessions
        : DEFAULT_APP_SETTINGS.loadActiveSessions,
    minimizeToTray:
      typeof settings.minimizeToTray === 'boolean'
        ? settings.minimizeToTray
        : DEFAULT_APP_SETTINGS.minimizeToTray,
    desktopNotifications:
      typeof settings.desktopNotifications === 'boolean'
        ? settings.desktopNotifications
        : DEFAULT_APP_SETTINGS.desktopNotifications,
    terminalCopyOnSelect:
      typeof settings.terminalCopyOnSelect === 'boolean'
        ? settings.terminalCopyOnSelect
        : DEFAULT_APP_SETTINGS.terminalCopyOnSelect,
    terminalRightClickPaste:
      typeof settings.terminalRightClickPaste === 'boolean'
        ? settings.terminalRightClickPaste
        : DEFAULT_APP_SETTINGS.terminalRightClickPaste,
    theme:
      typeof settings.theme === 'string' &&
      THEMES.includes(settings.theme as AppTheme)
        ? (settings.theme as AppTheme)
        : DEFAULT_APP_SETTINGS.theme,
    defaultPermissionMode:
      typeof settings.defaultPermissionMode === 'string' &&
      PERMISSION_MODES.includes(
        settings.defaultPermissionMode as TerminalPermissionMode
      )
        ? (settings.defaultPermissionMode as TerminalPermissionMode)
        : DEFAULT_APP_SETTINGS.defaultPermissionMode,
    terminalFontSize:
      typeof settings.terminalFontSize === 'number' &&
      Number.isInteger(settings.terminalFontSize) &&
      settings.terminalFontSize >= 10 &&
      settings.terminalFontSize <= 24
        ? settings.terminalFontSize
        : DEFAULT_APP_SETTINGS.terminalFontSize,
    sessionClickAction:
      typeof settings.sessionClickAction === 'string' &&
      SESSION_CLICK_ACTIONS.includes(
        settings.sessionClickAction as SessionClickAction
      )
        ? (settings.sessionClickAction as SessionClickAction)
        : DEFAULT_APP_SETTINGS.sessionClickAction,
    localApiEnabled:
      typeof settings.localApiEnabled === 'boolean'
        ? settings.localApiEnabled
        : DEFAULT_APP_SETTINGS.localApiEnabled,
    backgroundImage:
      typeof settings.backgroundImage === 'string' &&
      /^background-[\w.-]+\.(png|jpe?g|webp|gif|avif)$/i.test(settings.backgroundImage)
        ? settings.backgroundImage
        : DEFAULT_APP_SETTINGS.backgroundImage,
    backgroundBlur: clampNumber(settings.backgroundBlur, 0, 24, DEFAULT_APP_SETTINGS.backgroundBlur),
    backgroundDim: clampNumber(settings.backgroundDim, 0, 90, DEFAULT_APP_SETTINGS.backgroundDim),
    terminalOpacity: clampNumber(settings.terminalOpacity, 50, 100, DEFAULT_APP_SETTINGS.terminalOpacity),
    claudeEnv: normalizeClaudeEnv(settings.claudeEnv),
    hermesHome:
      typeof settings.hermesHome === 'string'
        ? settings.hermesHome.trim().slice(0, 1000)
        : DEFAULT_APP_SETTINGS.hermesHome
  }
}

export class ConfigStore {
  private configWrite: Promise<void> = Promise.resolve()

  constructor(private readonly dir: string) {}

  // Serialize the whole read/modify/write transaction, not just the rename.
  private enqueueConfig<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.configWrite.then(operation)
    this.configWrite = pending.then(() => undefined, () => undefined)
    return pending
  }

  get configPath(): string {
    return join(this.dir, 'config.json')
  }

  get cachePath(): string {
    return join(this.dir, 'cache.json')
  }

  async readConfig(): Promise<AppConfig> {
    const config = await readJson<AppConfig>(this.configPath, DEFAULT_CONFIG)
    return {
      version: 1,
      favorites: Array.isArray(config.favorites)
        ? config.favorites.filter((id): id is string => typeof id === 'string')
        : [],
      titles: normalizeTitles(config.titles),
      ...(config.settings && typeof config.settings === 'object'
        ? { settings: config.settings }
        : {})
    }
  }

  async readFavorites(): Promise<string[]> {
    return (await this.readConfig()).favorites
  }

  async readTitles(): Promise<Record<string, string>> {
    return (await this.readConfig()).titles ?? {}
  }

  async readSettings(): Promise<AppSettings> {
    const config = await this.readConfig()
    return normalizeSettings(config.settings)
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return this.enqueueConfig(async () => {
      const config = await this.readConfig()
      const current = normalizeSettings(config.settings)
      const next = normalizeSettings({ ...current, ...patch })
      await writeJsonAtomic(this.configPath, withTitles({
        version: 1,
        favorites: config.favorites,
        settings: next
      }, normalizeTitles(config.titles)))
      return next
    })
  }

  async setFavorite(sessionId: string, favorite: boolean): Promise<string[]> {
    return this.enqueueConfig(async () => {
      const config = await this.readConfig()
      const favorites = new Set(config.favorites)
      if (favorite) favorites.add(sessionId)
      else favorites.delete(sessionId)
      const next = withTitles({
        version: 1,
        favorites: [...favorites],
        ...(config.settings ? { settings: config.settings } : {})
      }, normalizeTitles(config.titles))
      await writeJsonAtomic(this.configPath, next)
      return next.favorites
    })
  }

  async setSessionTitle(
    sessionId: string,
    title: string | null
  ): Promise<Record<string, string>> {
    return this.enqueueConfig(async () => {
      const config = await this.readConfig()
      const titles = normalizeTitles(config.titles)
      const trimmed = title?.trim().slice(0, MAX_SESSION_TITLE_LENGTH) ?? ''
      if (trimmed) titles[sessionId] = trimmed
      else delete titles[sessionId]
      await writeJsonAtomic(this.configPath, withTitles({
        version: 1,
        favorites: config.favorites,
        ...(config.settings ? { settings: config.settings } : {})
      }, titles))
      return titles
    })
  }

  async removeTitles(sessionIds: string[]): Promise<Record<string, string>> {
    return this.enqueueConfig(async () => {
      const config = await this.readConfig()
      const titles = normalizeTitles(config.titles)
      for (const sessionId of sessionIds) delete titles[sessionId]
      await writeJsonAtomic(this.configPath, withTitles({
        version: 1,
        favorites: config.favorites,
        ...(config.settings ? { settings: config.settings } : {})
      }, titles))
      return titles
    })
  }

  async removeFavorites(sessionIds: string[]): Promise<string[]> {
    return this.enqueueConfig(async () => {
      const config = await this.readConfig()
      const favorites = new Set(config.favorites)
      for (const sessionId of sessionIds) favorites.delete(sessionId)
      const next: AppConfig = withTitles({
        version: 1,
        favorites: [...favorites],
        ...(config.settings ? { settings: config.settings } : {})
      }, normalizeTitles(config.titles))
      await writeJsonAtomic(this.configPath, next)
      return next.favorites
    })
  }

  async readCache(): Promise<MetaCache> {
    const cache = await readJson<MetaCache>(this.cachePath, { version: 1, sessions: {} })
    const sessions =
      cache.sessions && typeof cache.sessions === 'object' ? cache.sessions : {}
    return { version: 1, sessions }
  }

  async writeCache(cache: MetaCache): Promise<void> {
    await writeJsonAtomic(this.cachePath, cache)
  }
}
