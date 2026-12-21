import { type Dirent } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, sep } from 'node:path'
import type {
  AppSettings,
  HistoryPrompt,
  ProjectSummary,
  SessionSummary,
  Snapshot
} from '@shared/types'
import { DEFAULT_APP_SETTINGS } from '@shared/types'
import { ConfigStore } from './config'
import { parseSessionMeta, type SessionMeta } from './parser'

export interface ScanResult {
  snapshot: Snapshot
  sessionFiles: Record<string, string>
  projectPaths: Record<string, string>
  historyRecords: Record<string, HistoryPrompt[]>
}

function normalizeProjectPath(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/g, '').toLowerCase()
}

// macOS 的 TCC 会在读取桌面/文稿/下载/图片/音乐/影片等受保护目录时弹权限框。
// 启动扫描不应为了检查 cwd 是否存在而触碰它们，否则每次打开应用都会连环弹窗；
// 等用户真正打开该会话/项目时再走用户触发的访问流程。
const MAC_PROTECTED_DIRS = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies', 'Library']

function isMacProtectedPath(path: string): boolean {
  if (process.platform !== 'darwin' || !path) return false
  const home = homedir()
  const normalized = path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path
  for (const name of MAC_PROTECTED_DIRS) {
    const dir = join(home, name)
    if (normalized === dir || normalized.startsWith(`${dir}${sep}`)) return true
  }
  return false
}

export class Scanner {
  constructor(
    private readonly root: string,
    private readonly configStore: ConfigStore,
    _historyFile: string = join(root, '..', 'history.jsonl'),
    private readonly settings: AppSettings = DEFAULT_APP_SETTINGS
  ) {}

  async scan(): Promise<ScanResult> {
    const [cache, favorites, titles] = await Promise.all([
      this.configStore.readCache(),
      this.configStore.readFavorites(),
      this.configStore.readTitles()
    ])
    const favoriteIds = new Set(favorites)
    const projects: ProjectSummary[] = []
    const sessions: SessionSummary[] = []
    const sessionFiles: Record<string, string> = {}
    const projectPaths: Record<string, string> = {}
    const historyRecords: Record<string, HistoryPrompt[]> = {}
    const projectByPath = new Map<string, ProjectSummary>()
    let skippedFiles = 0
    let dataRootExists = true
    let cacheChanged = false
    const cwdChecks = new Map<string, Promise<boolean>>()
    const cwdExists = (cwd: string): Promise<boolean> => {
      if (!cwd) return Promise.resolve(false)
      if (isMacProtectedPath(cwd)) return Promise.resolve(true)
      let check = cwdChecks.get(cwd)
      if (!check) {
        check = stat(cwd).then((info) => info.isDirectory(), () => false)
        cwdChecks.set(cwd, check)
      }
      return check
    }

    let projectDirs: Dirent[] = []
    try {
      projectDirs = (await readdir(this.root, { withFileTypes: true })).filter(
        (entry) => entry.isDirectory()
      )
    } catch {
      dataRootExists = false
    }

    if (dataRootExists) {
      for (const projectDirEntry of projectDirs) {
        const projectKey = projectDirEntry.name
        const projectDir = join(this.root, projectKey)
        let fileNames: string[] = []
        const sidecars = new Set<string>()
        try {
          const entries = await readdir(projectDir, { withFileTypes: true })
          fileNames = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
            .map((entry) => entry.name)
          for (const entry of entries) {
            if (entry.isDirectory()) sidecars.add(entry.name)
          }
        } catch {
          skippedFiles += 1
          continue
        }

        const sessionsHere: SessionSummary[] = []
        let projectPath = ''
        let lastActivity = 0
        let projectSizeBytes = 0

        // Bound disk concurrency so large archives don't open every file at once.
        for (let offset = 0; offset < fileNames.length; offset += 8) {
          const batch = await Promise.all(fileNames.slice(offset, offset + 8).map(async (fileName) => {
            const filePath = join(projectDir, fileName)
            try {
              const fileStat = await stat(filePath)
              const cached = cache.sessions[filePath]
              let meta: SessionMeta

              if (
                cached &&
                cached.mtimeMs === fileStat.mtimeMs &&
                cached.size === fileStat.size
              ) {
                meta = cached.meta
              } else {
                meta = await parseSessionMeta(filePath, fileStat)
                cache.sessions[filePath] = {
                  mtimeMs: fileStat.mtimeMs,
                  size: fileStat.size,
                  meta
                }
                cacheChanged = true
              }

              const cwd = meta.cwd ?? ''
              const key = `${projectKey}/${meta.sessionId}`
              sessionFiles[key] = filePath
              const customTitle = titles[meta.sessionId]

              const summary: SessionSummary = {
                key,
                id: meta.sessionId,
                projectKey,
                projectPath: cwd,
                title: customTitle ?? meta.title,
                titleSource: customTitle ? 'custom' : meta.titleSource,
                createdAt: meta.createdAt,
                updatedAt: meta.updatedAt,
                messageCount: meta.messageCount,
                sizeBytes: fileStat.size,
                favorite: favoriteIds.has(meta.sessionId),
                cwdExists: await cwdExists(cwd),
                hasSidecar: sidecars.has(meta.sessionId),
                source: 'transcript',
                promptCount: 0
              }
              return summary
            } catch {
              skippedFiles += 1
              return null
            }
          }))
          for (const summary of batch) {
            if (!summary) continue
            if (!projectPath && summary.projectPath) projectPath = summary.projectPath
            sessionsHere.push(summary)
            sessions.push(summary)
            lastActivity = Math.max(lastActivity, summary.updatedAt)
            projectSizeBytes += summary.sizeBytes
          }
        }

        projectPaths[projectKey] = projectPath
        const displayName = projectPath ? basename(projectPath) || projectKey : projectKey
        const project: ProjectSummary = {
          key: projectKey,
          name: displayName,
          path: projectPath,
          sessionCount: sessionsHere.length,
          transcriptCount: sessionsHere.length,
          historyCount: 0,
          lastActivity,
          sizeBytes: projectSizeBytes
        }
        projects.push(project)
        if (projectPath) projectByPath.set(normalizeProjectPath(projectPath), project)
      }
    }

    const historyFileExists = false

    for (const project of projects) {
      project.sessionCount = project.transcriptCount + project.historyCount
    }

    const seenFiles = new Set(Object.values(sessionFiles))
    for (const cachedPath of Object.keys(cache.sessions)) {
      if (!seenFiles.has(cachedPath)) {
        delete cache.sessions[cachedPath]
        cacheChanged = true
      }
    }
    if (cacheChanged) await this.configStore.writeCache(cache)

    const visibleProjects = projects.filter((project) => project.sessionCount > 0)
    visibleProjects.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    sessions.sort((a, b) => b.updatedAt - a.updatedAt)

    const transcriptCount = sessions.filter(
      (session) => session.source === 'transcript'
    ).length
    const historyOnlyCount = sessions.filter(
      (session) => session.source === 'history'
    ).length

    return {
      snapshot: {
        projects: visibleProjects,
        sessions,
        scannedAt: Date.now(),
        skippedFiles,
        dataRoot: this.root,
        dataRootExists,
        historyFileExists,
        transcriptCount,
        historyOnlyCount,
        settings: this.settings
      },
      sessionFiles,
      projectPaths,
      historyRecords
    }
  }
}
