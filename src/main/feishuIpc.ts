import { ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc'
import type { ActionResult, FeishuConfigPatch } from '@shared/types'
import type { FeishuService } from './feishu'

function parsePatch(value: unknown): FeishuConfigPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('非法飞书配置参数')
  }
  const record = value as Record<string, unknown>
  const patch: FeishuConfigPatch = {}
  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') throw new Error('非法飞书启用状态')
    patch.enabled = record.enabled
  }
  if (record.appId !== undefined) {
    if (typeof record.appId !== 'string' || record.appId.length > 100) throw new Error('非法 App ID')
    patch.appId = record.appId
  }
  if (record.appSecret !== undefined) {
    if (typeof record.appSecret !== 'string' || record.appSecret.length > 500) {
      throw new Error('非法 App Secret')
    }
    patch.appSecret = record.appSecret
  }
  return patch
}

function externalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

export function registerFeishuIpc(feishu: FeishuService): void {
  ipcMain.handle(IPC.feishuStatus, () => feishu.status())
  ipcMain.handle(IPC.feishuUpdate, (_event, patch: unknown) =>
    feishu.updateConfig(parsePatch(patch)))
  ipcMain.handle(IPC.feishuBindReset, () => feishu.resetBinding())
  ipcMain.handle(IPC.feishuTest, () => feishu.sendTest())
  ipcMain.handle(IPC.feishuRegisterStart, () => feishu.startRegister())
  ipcMain.handle(IPC.feishuRegisterCancel, () => feishu.cancelRegister())
  ipcMain.handle(IPC.feishuOpenUrl, async (_event, raw: unknown): Promise<ActionResult> => {
    const url = externalHttpsUrl(raw)
    if (!url) return { ok: false, message: '只允许打开 https 链接' }
    try {
      await shell.openExternal(url)
      return { ok: true }
    } catch {
      return { ok: false, message: '无法打开链接' }
    }
  })
}
