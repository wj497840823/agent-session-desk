import type {
  AgentDescriptor,
  AgentEngine,
  TerminalStartOptions
} from '@shared/types'

export interface AgentLaunchContext {
  options: TerminalStartOptions
  /** 已 resolve 的项目目录。 */
  cwd: string
  /** Hook relay URL；仅支持 hooks 的引擎使用，其余引擎忽略。 */
  hookUrl: string | null
  /** 引擎专属额外环境变量（如设置面板里的 Claude API key）。 */
  extraEnv: Record<string, string>
  /** 设置面板里填写的 Hermes 数据目录（空/未填时使用默认 ~/.hermes）。 */
  hermesHome?: string
  /** 离开模式：开启时才注入交互提问系统提示词，供飞书接管提问。 */
  awayMode?: boolean
}

export type AgentLaunchPlan =
  | {
      ok: true
      file: string
      args: string[]
      env: Record<string, string>
      /** 是否注册 hook relay（引擎支持且拿到了 hookUrl）。 */
      useHooks: boolean
      /** 活动上报兜底标题。 */
      label: string
    }
  | { ok: false; message: string }

export interface AgentAdapter {
  readonly id: AgentEngine
  describe(): AgentDescriptor
  /** 该引擎的会话 ID 形态是否合法（UUID vs Hermes 时间戳 ID）。 */
  isValidSessionId(id: string): boolean
  /** 引擎特定的启动前校验（如禁止目录），返回错误消息或 null。 */
  validateStart?(cwd: string): string | null
  planLaunch(ctx: AgentLaunchContext): AgentLaunchPlan
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
