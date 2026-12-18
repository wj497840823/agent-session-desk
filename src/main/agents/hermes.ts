import { existsSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentDescriptor } from '@shared/types'
import { terminalEnv } from '../terminalEnv'
import { hermesHomeDir } from '../hermesSessions'
import type { AgentAdapter, AgentLaunchContext, AgentLaunchPlan } from './types'

import { HERMES_SESSION_ID_RE } from '../validation'

export { HERMES_SESSION_ID_RE }

const MAC_HERMES_HINT =
  '未找到 Hermes Agent CLI。请先安装 Hermes（见 https://hermes-agent.nousresearch.com/docs），' +
  '并确认在终端执行 hermes --version 能正常输出；' +
  '如果安装在非标准位置，请设置环境变量 HERMES_CLI_PATH 指向 hermes 可执行文件。'

const WINDOWS_HERMES_HINT =
  '未找到 Windows 版 Hermes Agent CLI。请确认在命令提示符执行 hermes 能正常启动；' +
  '如果安装在非标准位置，请设置环境变量 HERMES_CLI_PATH 指向 hermes 可执行文件。'

export const HERMES_CLI_HINT =
  process.platform === 'darwin' ? MAC_HERMES_HINT : WINDOWS_HERMES_HINT

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function fromWhich(): string[] {
  if (process.platform === 'win32') return []
  try {
    const output = execFileSync('which', ['hermes'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000
    })
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export interface HermesLauncher {
  command: string
  resolved: boolean
}

export function resolveHermesLauncher(): HermesLauncher {
  const configured = process.env.HERMES_CLI_PATH?.trim()
  if (configured && isFile(configured)) {
    return {
      command:
        process.platform === 'win32'
          ? configured.replace(/\//g, '\\')
          : configured,
      resolved: true
    }
  }

  const home = homedir()
  const isWindows = process.platform === 'win32'
  const names = isWindows
    ? ['hermes.exe', 'hermes.cmd', 'hermes.bat', 'hermes']
    : ['hermes']
  const candidates = [
    ...names.map((name) => join(home, '.local', 'bin', name)),
    ...(isWindows && process.env.APPDATA
      ? names.map((name) => join(process.env.APPDATA!, 'npm', name))
      : []),
    ...(process.platform === 'darwin'
      ? [
          '/opt/homebrew/bin/hermes',
          '/usr/local/bin/hermes',
          join(home, '.bun', 'bin', 'hermes'),
          join(home, '.npm-global', 'bin', 'hermes')
        ]
      : [])
  ]

  const seen = new Set<string>()
  const matches = [...candidates, ...fromWhich()].filter((path) => {
    const key = path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return isFile(path)
  })

  if (matches.length > 0) return { command: matches[0], resolved: true }
  return { command: 'hermes', resolved: false }
}

/** node-pty 无法直接执行 npm 的 .cmd shim，包一层 cmd.exe。 */
export function buildHermesLaunch(
  command: string,
  args: string[]
): { file: string; args: string[] } {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    const comspec = process.env.ComSpec || 'cmd.exe'
    return { file: comspec, args: ['/c', command, ...args] }
  }
  return { file: command, args }
}

/**
 * Hermes Agent 引擎：`hermes chat [--resume <id>]`。
 * 会话 ID 由 Hermes 自己生成（时间戳形态），无法预分配，
 * 因此新建会话不传 sessionId，恢复会话用 --resume。
 * 无 hooks relay，活动状态走 PTY 输出解析回退。
 */
export const hermesAdapter: AgentAdapter = {
  id: 'hermes',

  describe(): AgentDescriptor {
    return {
      id: 'hermes',
      label: 'Hermes Agent',
      badge: 'H',
      supportsHooks: false,
      supportsResumeList: true,
      cliHint: HERMES_CLI_HINT,
      available: resolveHermesLauncher().resolved
    }
  },

  isValidSessionId(id: string): boolean {
    return HERMES_SESSION_ID_RE.test(id)
  },

  planLaunch(ctx: AgentLaunchContext): AgentLaunchPlan {
    const { options } = ctx
    const launcher = resolveHermesLauncher()
    if (!launcher.resolved) return { ok: false, message: HERMES_CLI_HINT }

    if (options.forkFromSessionId) {
      return { ok: false, message: 'Hermes 暂不支持分叉会话' }
    }
    if (options.newSessionId) {
      // Hermes 自己生成会话 ID，新会话无需（也无法）预分配。
    }

    const args = ['chat']
    if (options.sessionId) {
      if (!HERMES_SESSION_ID_RE.test(options.sessionId)) {
        return { ok: false, message: '非法 Hermes 会话 ID' }
      }
      args.push('--resume', options.sessionId)
    }

    const launch = buildHermesLaunch(launcher.command, args)
    const env = terminalEnv()
    // Hermes 是 Python CLI，去掉会干扰其 venv 解析的变量。
    delete env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE
    delete env.CLAUDE_CODE_NATIVE_CURSOR
    // 设置面板填写的 Hermes 数据目录：启动进程时作为 HERMES_HOME，
    // 让 CLI 和本应用扫描的是同一个 state.db。
    const configuredHome = ctx.hermesHome?.trim()
    if (configuredHome) {
      env.HERMES_HOME = hermesHomeDir(configuredHome)
    }
    return {
      ok: true,
      file: launch.file,
      args: launch.args,
      env,
      useHooks: false,
      label: 'Hermes 对话'
    }
  }
}
