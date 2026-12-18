import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers'

const mocks = vi.hoisted(() => ({ showOpenDialog: vi.fn() }))

vi.mock('electron', () => ({
  dialog: { showOpenDialog: mocks.showOpenDialog },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  ipcMain: { handle: vi.fn() }
}))

import { BackgroundService } from '../src/main/background'
import { ConfigStore } from '../src/main/config'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('BackgroundService size limit', () => {
  it('accepts a 12MB image and rejects a 21MB one', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const src = join(dir, 'src')
    await mkdir(src, { recursive: true })

    const okFile = join(src, 'big12.png')
    await writeFile(okFile, Buffer.alloc(12 * 1024 * 1024, 1))
    const tooBig = join(src, 'big21.png')
    await writeFile(tooBig, Buffer.alloc(21 * 1024 * 1024, 1))

    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [okFile] })
    const service = new BackgroundService(dir, new ConfigStore(dir))
    const ok = await service.pick(null)
    expect(ok).not.toBeNull()
    expect(ok?.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [tooBig] })
    await expect(service.pick(null)).rejects.toThrow(/20MB 以内/)
  }, 30000)
})