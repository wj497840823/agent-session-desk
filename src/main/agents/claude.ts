import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { AgentDescriptor } from '@shared/types'
import {
  buildClaudeLaunch,
  CLAUDE_CLI_HINT,
  resolveClaudeLauncher
} from '../claudeCli'
import { buildClaudeTerminalArgs, INTERACTIVE_ASK_INSTRUCTION } from '../terminalArgs'
import { terminalEnv } from '../terminalEnv'
import { buildHookSettings } from '../hookActivity'
import { isPathInside, SESSION_ID_RE } from '../validation'
import type { AgentAdapter, AgentLaunchContext, AgentLaunchPlan } from './types'

/**
 * Claude Code 引擎：claude --resume/--session-id/--fork-session，
 * 状态经 hooks relay 精确上报，PTY 输出解析仅作回退。
 */
export const claudeAdapter: AgentAdapter = {
  id: 'claude',

  describe(): AgentDescriptor {
    return {
      id: 'claude',
      label: 'Claude Code',
      badge: 'C',
      supportsHooks: true,
      supportsResumeList: true,
      cliHint: CLAUDE_CLI_HINT,
      available: resolveClaudeLauncher().resolved
    }
  },

  isValidSessionId(id: string): boolean {
    return SESSION_ID_RE.test(id)
  },

  validateStart(cwd: string): string | null {
    const claudeDir = resolve(homedir(), '.claude')
    if (cwd === claudeDir || isPathInside(claudeDir, cwd)) {
      return '不能把 Claude 配置目录作为项目文件夹'
    }
    return null
  },

  planLaunch(ctx: AgentLaunchContext): AgentLaunchPlan {
    const { options, cwd, hookUrl, extraEnv, awayMode } = ctx
    const launcher = resolveClaudeLauncher()
    if (!launcher.resolved) return { ok: false, message: CLAUDE_CLI_HINT }

    let args: string[]
    try {
      args = buildClaudeTerminalArgs(options, {
        ...(awayMode ? { appendSystemPrompt: INTERACTIVE_ASK_INSTRUCTION } : {}),
        ...(hookUrl ? { settingsJson: JSON.stringify(buildHookSettings(hookUrl)) } : {})
      })
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }

    const launch = buildClaudeLaunch(launcher.command, args)
    return {
      ok: true,
      file: launch.file,
      args: launch.args,
      env: { ...terminalEnv(), ...extraEnv },
      useHooks: Boolean(hookUrl),
      label: 'Claude 对话'
    }
  }
}
