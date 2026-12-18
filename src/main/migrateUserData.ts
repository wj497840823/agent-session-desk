import { existsSync, renameSync, cpSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/**
 * 产品更名后的数据目录迁移：claude-session-manager → agent-session-desk。
 * 在 app.setPath('userData', ...) 之前调用。
 * - 新目录已存在（含空壳）则不迁移，避免覆盖。
 * - 优先同卷 rename（瞬时）；跨卷失败时回退为递归复制+删除。
 * - 任何失败都只记录日志，不阻断启动（大不了当作全新用户）。
 */
export function migrateLegacyUserData(
  oldDirName = 'claude-session-manager',
  newDirName = 'agent-session-desk'
): { from: string; to: string; migrated: boolean } | null {
  try {
    const appData = app.getPath('appData')
    const oldDir = join(appData, oldDirName)
    const newDir = join(appData, newDirName)
    if (!existsSync(oldDir) || existsSync(newDir)) return null
    try {
      renameSync(oldDir, newDir)
    } catch {
      cpSync(oldDir, newDir, { recursive: true })
      rmSync(oldDir, { recursive: true, force: true })
    }
    return { from: oldDir, to: newDir, migrated: true }
  } catch (error) {
    console.warn('[migrate] 数据目录迁移失败，将以空配置启动:', error)
    return null
  }
}
