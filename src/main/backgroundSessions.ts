import { spawn } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildClaudeLaunch, resolveClaudeLauncher, type ClaudeLauncher } from './claudeCli'
import { terminalEnv } from './terminalEnv'

/**
 * Claude Code 2.1 的后台会话（agent view / exit handoff）。
 *
 * CLI 把会话交接到 daemon 后，会话记录仍在原 projects/*.jsonl 里，但 `--resume`
 * 会得到 "That session is running in the background (xxxx). Run `claude attach xxxx`"。
 * 所以在 resume 前先探测：命中后台会话就 `claude stop` 掉（对话保留），再走正常 resume。
 */

export interface BackgroundSession {
  /** `claude attach` / `claude stop` 接受的短 id。 */
  jobId: string
  sessionId: string
  /** ~/.claude/jobs/<jobId>/state.json 的 state；读不到时为 null。 */
  state: string | null
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 说明进程存在但没权限；只有 ESRCH 才是真的没了。
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

interface SessionRecord {
  pid?: number
  sessionId?: string
  jobId?: string
  kind?: string
  cwd?: string
}

/**
 * 找出正在后台运行的、sessionId 匹配的会话。
 * 数据源是 ~/.claude/sessions/<pid>.json（CLI 2.1 的运行中会话登记表）。
 */
export async function findBackgroundSession(
  sessionId: string,
  home: string = homedir()
): Promise<BackgroundSession | null> {
  const dir = join(home, '.claude', 'sessions')
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return null
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue
    let record: SessionRecord
    try {
      record = JSON.parse(await readFile(join(dir, name), 'utf8')) as SessionRecord
    } catch {
      continue
    }
    if (record.kind !== 'bg') continue
    if (record.sessionId !== sessionId) continue
    const jobId = typeof record.jobId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(record.jobId)
      ? record.jobId
      : null
    if (!jobId) continue
    if (
      typeof record.pid === 'number' &&
      (!Number.isInteger(record.pid) || record.pid <= 0 || !isAlive(record.pid))
    ) continue
    let state: string | null = null
    try {
      const raw = JSON.parse(
        await readFile(join(home, '.claude', 'jobs', jobId, 'state.json'), 'utf8')
      ) as { state?: string }
      state = typeof raw.state === 'string' ? raw.state : null
    } catch {
      state = null
    }
    return { jobId, sessionId, state }
  }
  return null
}

/** npm 安装的 Claude Code 在 Windows 上是 .cmd 垫片，必须经 cmd.exe 启动。 */
export function backgroundStopLaunch(
  jobId: string,
  launcher: ClaudeLauncher = resolveClaudeLauncher()
): { file: string; args: string[] } {
  return buildClaudeLaunch(launcher.command, ['stop', jobId])
}

/** 停掉一个后台会话（对话保留，之后可以正常 --resume）。 */
export function stopBackgroundSession(jobId: string): Promise<boolean> {
  const { file, args } = backgroundStopLaunch(jobId)
  return new Promise((done) => {
    try {
      const child = spawn(file, args, {
        stdio: 'ignore',
        windowsHide: true,
        env: terminalEnv()
      })
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 已退出 */ }
        done(false)
      }, 8000)
      child.once('exit', (code) => {
        clearTimeout(timer)
        done(code === 0)
      })
      child.once('error', () => {
        clearTimeout(timer)
        done(false)
      })
    } catch {
      done(false)
    }
  })
}
