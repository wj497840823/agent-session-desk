import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function findGitBash(): string | undefined {
  if (process.platform !== 'win32') return undefined
  const candidates = [
    join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git/bin/bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Git/bin/bash.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs/Git/bin/bash.exe')
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  try {
    const output = execFileSync('where', ['bash'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000
    })
    const found = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.toLowerCase().endsWith('bash.exe'))
    if (found && existsSync(found)) return found
  } catch {
    // Git Bash is optional.
  }
  return undefined
}

/**
 * 终端子进程的基础环境变量。
 * 独立成模块以避免 terminal.ts ↔ agents/ 的循环依赖。
 */
export function terminalEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  delete env.ELECTRON_RUN_AS_NODE
  // Never inherit the parent Claude Code session identity. Otherwise the
  // embedded CLI believes it is a child session and disables transcripts.
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_CHILD_SESSION
  delete env.CLAUDE_CODE_SESSION_ID
  delete env.CLAUDE_CODE_PARENT_SESSION_ID
  delete env.CLAUDE_CODE_SESSION_ATTENDED
  delete env.CLAUDE_CODE_MESSAGING_SOCKET
  delete env.CLAUDE_CODE_MESSAGING_TOKEN
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_EXECPATH
  // Effort is chosen per terminal; never let a parent session pin it.
  delete env.CLAUDE_CODE_EFFORT_LEVEL
  // 桌面应用里的内嵌终端不是 tmux/screen/SSH 会话；去掉父进程残留标记，
  // 避免 Claude Code 把剪贴板 OSC 52 包进 tmux/screen 的 DCS 序列或跳过本机 pbcopy。
  delete env.TMUX
  delete env.STY
  delete env.SSH_CONNECTION
  delete env.SSH_TTY
  env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE = '1'
  // Claude's simulated cursor leaves the real cursor parked on the status
  // line. xterm anchors IME composition to that real cursor, so use Claude's
  // native cursor to keep the candidate window beside the input caret.
  env.CLAUDE_CODE_NATIVE_CURSOR = '1'
  // Claude Code 2.1 的全屏渲染器会进入 alternate screen 并开启鼠标上报，
  // 由 CLI 自己的选区网格处理拖拽，但该网格不含 scrollback，且 alt screen
  // 在 xterm 中没有历史缓冲，导致框选对话内容时得到空行/空白。
  // 禁用全屏渲染器后选区交回 xterm，整段历史都能正常复制。
  env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = '1'
  // Claude Code 2.1 的 Agent View / 后台 agent 附着视图会无视上面的变量，
  // 强制进入 alternate screen 并开启鼠标上报，选区仍由 CLI 自己的网格处理，
  // 导致对话回复框选为空行/空白且无法选到 scrollback。内嵌终端不需要 Agent View，
  // 默认关闭，保持 classic renderer，选区交回 xterm。
  env.CLAUDE_CODE_DISABLE_AGENT_VIEW = '1'

  if (process.platform === 'win32') {
    const gitBash = findGitBash()
    if (gitBash) env.CLAUDE_CODE_GIT_BASH_PATH = gitBash
  }

  // Apps launched from Finder/Dock get a minimal PATH. Add the common
  // macOS install locations so claude and its node runtime stay reachable.
  if (process.platform === 'darwin') {
    const extra = [
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      join(homedir(), '.local', 'bin'),
      join(homedir(), '.bun', 'bin')
    ]
    const current = (env.PATH ?? '').split(':').filter(Boolean)
    const missing = extra.filter((dir) => !current.includes(dir))
    if (missing.length > 0) env.PATH = [...missing, ...current].join(':')
  }

  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  // Hook relay traffic goes to loopback; never let a configured proxy carry it.
  const existingNoProxy = env.NO_PROXY ?? env.no_proxy ?? ''
  const noProxy = [...new Set(
    [...existingNoProxy.split(',').map((item) => item.trim()), '127.0.0.1', 'localhost']
      .filter(Boolean)
  )].join(',')
  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
  return env
}
