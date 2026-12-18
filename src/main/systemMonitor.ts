import { cpus, freemem, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { SystemStats } from '@shared/types'

interface CpuTimes {
  idle: number
  total: number
}

/** 读取整机 CPU 累计节拍（所有核心合计）。 */
function readCpuTimes(): CpuTimes {
  let idle = 0
  let total = 0
  for (const cpu of cpus()) {
    const t = cpu.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

/**
 * 系统资源采样广播器：定期采样整机 CPU 利用率与内存占用，推给主窗口渲染左下角波动图。
 *
 * CPU：os.cpus() 两次累计节拍差分，得到采样窗口（默认 3s）内的平均利用率（全核合计，0-100）。
 * 内存：macOS 上 os.freemem() 口径是"完全空闲页"，会把文件缓存算进可用，
 * 与活动监视器差异大。这里改用 vm_stat：
 *   已用 = (active + wired + compressor) * page_size
 * 与活动监视器"已使用内存"（App 内存 + 联动内存 + 被压缩）口径一致。
 * 其他平台回退到 os.freemem。
 */
export class SystemMonitor {
  private timer: ReturnType<typeof setInterval> | null = null
  private disposed = false
  private sampling = false
  private lastCpu: CpuTimes | null = null

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly intervalMs = 3000
  ) {}

  start(): void {
    if (this.timer || this.disposed) return
    // 先取 CPU 基线：第一个采样周期后才有可用的差分窗口，避免用零长度窗口算出假值。
    this.lastCpu = readCpuTimes()
    this.timer = setInterval(() => {
      void this.sample()
    }, this.intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  private async sample(): Promise<void> {
    if (this.disposed || this.sampling) return
    this.sampling = true
    try {
      const cpuPercent = this.computeCpuPercent()
      const memory = process.platform === 'darwin' ? await this.sampleDarwin() : this.sampleFallback()
      if (this.disposed) return
      const window = this.getWindow()
      if (!window || window.isDestroyed()) return
      window.webContents.send(IPC.systemStats, { ...memory, cpuPercent, timestamp: Date.now() } satisfies SystemStats)
    } catch {
      // 采样失败静默跳过，下个周期重试。
    } finally {
      this.sampling = false
    }
  }

  /** 两次读数之间非空闲节拍占比，即窗口内平均 CPU 利用率。 */
  private computeCpuPercent(): number {
    const now = readCpuTimes()
    const prev = this.lastCpu
    this.lastCpu = now
    if (!prev) return 0
    const deltaTotal = now.total - prev.total
    const deltaIdle = now.idle - prev.idle
    if (deltaTotal <= 0) return 0
    const busy = 1 - deltaIdle / deltaTotal
    return Math.min(100, Math.max(0, busy * 100))
  }

  private sampleFallback(): Omit<SystemStats, 'cpuPercent' | 'timestamp'> {
    const total = totalmem()
    const free = freemem()
    const used = total - free
    return {
      usedPercent: total > 0 ? (used / total) * 100 : 0,
      usedBytes: used,
      totalBytes: total
    }
  }

  private sampleDarwin(): Promise<Omit<SystemStats, 'cpuPercent' | 'timestamp'>> {
    return new Promise((resolve, reject) => {
      execFile('/usr/bin/vm_stat', [], { timeout: 5000 }, (error, stdout) => {
        if (error) {
          reject(error)
          return
        }
        try {
          const pageSizeMatch = /page size of (\d+) bytes/.exec(stdout)
          const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096
          const get = (label: string): number => {
            const match = new RegExp(`${label}:\\s+(\\d+)\\.`).exec(stdout)
            return match ? Number(match[1]) : 0
          }
          // 活动监视器"已使用内存" ≈ App内存(active) + 联动内存(wired) + 被压缩(compressor)
          const usedPages =
            get('Pages active') +
            get('Pages wired down') +
            get('Pages occupied by compressor')
          const used = usedPages * pageSize
          const total = totalmem()
          resolve({
            usedPercent: total > 0 ? (used / total) * 100 : 0,
            usedBytes: used,
            totalBytes: total
          })
        } catch (parseError) {
          reject(parseError)
        }
      })
    })
  }
}