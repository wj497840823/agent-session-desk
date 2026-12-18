import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import { IPC } from '@shared/ipc'
import { ConfigStore } from './config'

const MAX_BYTES = 20 * 1024 * 1024
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif'
}

export class BackgroundService {
  constructor(
    private readonly dir: string,
    private readonly config: ConfigStore
  ) {}

  private get imagesDir(): string {
    return join(this.dir, 'backgrounds')
  }

  /** 弹文件选择框，把图片拷贝到 userData/backgrounds/ 并写入设置。 */
  async pick(parent: BrowserWindow | null): Promise<{ file: string; dataUrl: string } | null> {
    const options: OpenDialogOptions = {
      title: '选择背景图',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] }],
      properties: ['openFile']
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const source = result.filePaths[0]
    const ext = extname(source).toLowerCase()
    if (!ALLOWED_EXT.has(ext)) throw new Error(`不支持的图片格式：${ext || '(无扩展名)'}`)
    const data = await readFile(source)
    if (data.byteLength > MAX_BYTES) {
      throw new Error(`图片过大（${(data.byteLength / 1024 / 1024).toFixed(1)}MB），请选择 20MB 以内的图片`)
    }
    const name = `background-${randomUUID()}${ext}`
    await mkdir(this.imagesDir, { recursive: true })
    await copyFile(source, join(this.imagesDir, name))
    // 清理旧图，避免无限堆积
    await this.pruneOldImages(name)
    await this.config.updateSettings({ backgroundImage: name })
    const mime = MIME[ext] ?? 'image/png'
    return { file: name, dataUrl: `data:${mime};base64,${data.toString('base64')}` }
  }

  /** 读取当前背景图，返回 dataUrl；未设置或文件丢失返回 null。 */
  async read(): Promise<string | null> {
    const settings = await this.config.readSettings()
    const name = settings.backgroundImage
    if (!name) return null
    try {
      const data = await readFile(join(this.imagesDir, name))
      const ext = extname(name).toLowerCase()
      const mime = MIME[ext] ?? 'image/png'
      return `data:${mime};base64,${data.toString('base64')}`
    } catch {
      return null
    }
  }

  /** 清除背景图设置并删除文件。 */
  async clear(): Promise<void> {
    const settings = await this.config.readSettings()
    await this.config.updateSettings({ backgroundImage: '' })
    if (settings.backgroundImage) {
      await rm(join(this.imagesDir, settings.backgroundImage), { force: true }).catch(() => undefined)
    }
  }

  private async pruneOldImages(keep: string): Promise<void> {
    try {
      const entries = await readdir(this.imagesDir)
      await Promise.all(
        entries
          .filter((name) => name !== keep && name.startsWith('background-'))
          .map((name) => rm(join(this.imagesDir, name), { force: true }))
      )
    } catch {
      // 目录不存在或读取失败时无需清理
    }
  }
}

export function registerBackgroundIpc(service: BackgroundService): void {
  ipcMain.handle(IPC.backgroundPick, (event) =>
    service.pick(BrowserWindow.fromWebContents(event.sender))
  )
  ipcMain.handle(IPC.backgroundRead, () => service.read())
  ipcMain.handle(IPC.backgroundClear, () => service.clear())
}
