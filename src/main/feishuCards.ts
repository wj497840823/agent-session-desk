import { createHash } from 'node:crypto'
import type { FeishuCardColor } from '@shared/types'

export type FeishuCard = Record<string, unknown>

export interface FeishuAskCardInput {
  taskId: string
  runId: string
  taskName: string
  projectPath: string
  title: string
  text: string
  options: string[]
  askedAt: number
  tag?: string
  color?: FeishuCardColor
}

export type FeishuCardOutcome =
  | { kind: 'choice'; label: string }
  | { kind: 'text'; text: string }
  | { kind: 'handled' }
  | { kind: 'deleted' }
  | { kind: 'stale' }
  | { kind: 'sessionEnded' }

export interface FeishuApprovalCardInput {
  requestId: string
  sessionTitle: string
  toolName: string
  toolInput: string
  cwd?: string
  createdAt: number
}

export type FeishuApprovalOutcome =
  | 'allowed'
  | 'denied'
  | 'handled'
  | 'stale'
  | 'away-off'
  | 'expired'

export type FeishuCardAction =
  | { kind: 'choice'; taskId: string; runId: string; index: number }
  | { kind: 'text'; taskId: string; runId: string }
  | { kind: 'approval'; requestId: string; decision: 'allow' | 'deny' }
  | { kind: 'test' }

const MAX_OPTIONS = 5
const MAX_TITLE = 200
const MAX_OPTION = 200
const MAX_CARD_TEXT = 3500
const MAX_PROJECT = 300
const MAX_TAG = 40
const MAX_ANSWER_PREVIEW = 500
const MAX_APPROVAL_TITLE = 150
const MAX_APPROVAL_TOOL = 120
const MAX_APPROVAL_CWD = 300
const MAX_APPROVAL_INPUT = 1500
const MAX_APPROVAL_REQUEST_ID = 100
const MAX_NOTICE_TITLE = 200
const MAX_NOTICE_TEXT = 1000
const TEXT_SUBMIT_PREFIX = 'feishu_text_submit__'
const TEXT_SUBMIT_RE = /^feishu_text_submit__([A-Za-z0-9-]{1,80})__([A-Za-z0-9-]{1,80})$/
const MARKDOWN_ESCAPE_RE = /[&*\[\]()<>_`~#\\]/g
const MARKDOWN_ESCAPE_MAP: Record<string, string> = {
  '&': '&#38;',
  '*': '&#42;',
  '[': '&#91;',
  ']': '&#93;',
  '(': '&#40;',
  ')': '&#41;',
  '<': '&#60;',
  '>': '&#62;',
  '_': '&#95;',
  '`': '&#96;',
  '~': '&#126;',
  '#': '&#35;',
  '\\': '&#92;'
}

function sliceChars(value: string, max: number): string {
  const chars = Array.from(value)
  if (chars.length <= max) return value
  return chars.slice(0, Math.max(0, max)).join('')
}

export function truncate(value: string, max: number): string {
  if (max <= 0) return ''
  if (Array.from(value).length <= max) return value
  return `${sliceChars(value, max - 1)}…`
}

export function escapeMarkdown(value: string): string {
  return value.replace(MARKDOWN_ESCAPE_RE, (char) => MARKDOWN_ESCAPE_MAP[char] ?? char)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatFeishuTime(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function cardTitle(input: Pick<FeishuAskCardInput, 'title' | 'tag'>): string {
  const base = input.title || '需要你回答'
  const title = input.tag ? `【${truncate(input.tag, MAX_TAG)}】${base}` : base
  return truncate(title, MAX_TITLE)
}

function textLimit(value: string): string {
  if (Array.from(value).length <= MAX_CARD_TEXT) return value
  return `${sliceChars(value, MAX_CARD_TEXT)}\n\n（内容已截断，完整内容请在应用中查看）`
}

function metaLine(input: Pick<FeishuAskCardInput, 'taskName' | 'projectPath' | 'askedAt'>): string {
  const project = truncate(input.projectPath, MAX_PROJECT) || '（未知）'
  return `**任务**：${escapeMarkdown(input.taskName)}\n**项目**：${escapeMarkdown(project)}\n**时间**：${formatFeishuTime(input.askedAt)}`
}

export function textSubmitButtonName(taskId: string, runId: string): string {
  return `${TEXT_SUBMIT_PREFIX}${taskId}__${runId}`
}

export function parseTextSubmitName(name: unknown): { taskId: string; runId: string } | null {
  if (typeof name !== 'string') return null
  const match = TEXT_SUBMIT_RE.exec(name)
  if (!match) return null
  return { taskId: match[1], runId: match[2] }
}

export function parseCardAction(value: unknown): FeishuCardAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.kind === 'test') return { kind: 'test' }
  if (record.kind === 'approval') {
    const requestId = typeof record.requestId === 'string' ? record.requestId : ''
    const decision = record.decision
    if (
      !requestId ||
      requestId.length > MAX_APPROVAL_REQUEST_ID ||
      (decision !== 'allow' && decision !== 'deny')
    ) {
      return null
    }
    return { kind: 'approval', requestId, decision }
  }
  const taskId = typeof record.taskId === 'string' ? record.taskId : ''
  const runId = typeof record.runId === 'string' ? record.runId : ''
  if (!taskId || taskId.length > 80 || !runId || runId.length > 80) return null
  if (record.kind === 'choice') {
    const index = record.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= MAX_OPTIONS) return null
    return { kind: 'choice', taskId, runId, index }
  }
  if (record.kind === 'text') return { kind: 'text', taskId, runId }
  return null
}

export function feishuAskUuid(taskId: string, runId: string): string {
  return createHash('sha256').update(`${taskId}:${runId}`).digest('hex').slice(0, 40)
}

export function buildAskCard(input: FeishuAskCardInput): FeishuCard {
  const options = input.options.slice(0, MAX_OPTIONS)
  const optionElements = options.map((raw, index) => {
    const label = truncate(raw, MAX_OPTION)
    return {
      tag: 'interactive_container',
      width: 'fill',
      has_border: true,
      border_color: raw.includes('推荐') ? 'blue' : 'grey',
      corner_radius: '8px',
      padding: '8px 12px 8px 12px',
      behaviors: [{
        type: 'callback',
        value: { v: 1, taskId: input.taskId, runId: input.runId, kind: 'choice', index }
      }],
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: label } }]
    }
  })
  const form = {
    tag: 'form',
    name: `feishu_ask_form_${input.taskId}`,
    elements: [
      {
        tag: 'input',
        name: 'answer',
        input_type: 'multiline_text',
        rows: 2,
        auto_resize: true,
        max_length: 1000,
        label: {
          tag: 'plain_text',
          content: options.length > 0 ? '选项都不合适，就直接写回答' : '直接写下你的回答'
        },
        label_position: 'top',
        placeholder: { tag: 'plain_text', content: '写好点“提交文字”' }
      },
      {
        tag: 'button',
        name: textSubmitButtonName(input.taskId, input.runId),
        form_action_type: 'submit',
        type: 'default',
        text: { tag: 'plain_text', content: '提交文字' }
      }
    ]
  }
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: cardTitle(input) },
      subtitle: { tag: 'plain_text', content: `来源：${truncate(input.taskName, MAX_TITLE)}` },
      template: input.color ?? 'blue'
    },
    body: {
      elements: [
        { tag: 'markdown', content: textLimit(input.text || '（无补充说明）') },
        { tag: 'markdown', content: metaLine(input) },
        ...optionElements,
        form,
        {
          tag: 'markdown',
          content: options.length > 0 ? '点选项直接回答；输入文字后点“提交文字”。' : '输入回答后点“提交文字”。'
        }
      ]
    }
  }
}

function outcomeMessage(outcome: FeishuCardOutcome): string {
  switch (outcome.kind) {
    case 'choice':
      return `你选择了「${escapeMarkdown(truncate(outcome.label, MAX_OPTION))}」`
    case 'text':
      return `已提交回答：${escapeMarkdown(truncate(outcome.text, MAX_ANSWER_PREVIEW))}`
    case 'handled':
      return '已在应用内处理（回答或忽略）'
    case 'deleted':
      return '任务已删除或问题已失效'
    case 'stale':
      return '该问题已处理或已失效'
    case 'sessionEnded':
      return '会话已结束，问题已失效'
  }
}

export function buildResolvedCard(input: FeishuAskCardInput, outcome: FeishuCardOutcome): FeishuCard {
  const submitted = outcome.kind === 'choice' || outcome.kind === 'text'
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: cardTitle(input) },
      subtitle: { tag: 'plain_text', content: `来源：${truncate(input.taskName, MAX_TITLE)}` },
      template: submitted ? 'green' : 'grey'
    },
    body: {
      elements: [
        { tag: 'markdown', content: textLimit(input.text || '（无补充说明）') },
        { tag: 'markdown', content: metaLine(input) },
        { tag: 'markdown', content: `**${outcomeMessage(outcome)}**` }
      ]
    }
  }
}

function approvalTitle(input: Pick<FeishuApprovalCardInput, 'sessionTitle'>): string {
  return `交互会话等待确认 · ${truncate(input.sessionTitle, MAX_APPROVAL_TITLE)}`
}

function approvalMetaLine(input: FeishuApprovalCardInput): string {
  const cwd = truncate(input.cwd ?? '', MAX_APPROVAL_CWD) || '（未知）'
  return `**工具**：${escapeMarkdown(truncate(input.toolName, MAX_APPROVAL_TOOL))}\n**目录**：${escapeMarkdown(cwd)}\n**时间**：${formatFeishuTime(input.createdAt)}`
}

function approvalInputElement(input: FeishuApprovalCardInput): Record<string, unknown> {
  return {
    tag: 'div',
    text: {
      tag: 'plain_text',
      content: truncate(input.toolInput, MAX_APPROVAL_INPUT) || '（无参数）'
    }
  }
}

function approvalOutcomeMessage(outcome: FeishuApprovalOutcome): string {
  switch (outcome) {
    case 'allowed':
      return '已允许此操作'
    case 'denied':
      return '已拒绝此操作'
    case 'handled':
      return '已在应用内处理'
    case 'stale':
      return '该审批已处理或已失效'
    case 'away-off':
      return '离开模式已关闭，请在应用内处理'
    case 'expired':
      return '审批已超时失效'
  }
}

export function buildApprovalCard(input: FeishuApprovalCardInput): FeishuCard {
  const button = (
    label: string,
    type: 'primary' | 'default',
    decision: 'allow' | 'deny'
  ): Record<string, unknown> => ({
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type,
    behaviors: [{
      type: 'callback',
      value: { v: 1, kind: 'approval', requestId: input.requestId, decision }
    }]
  })
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: approvalTitle(input) },
      subtitle: { tag: 'plain_text', content: '来源：交互会话' },
      template: 'orange'
    },
    body: {
      elements: [
        { tag: 'markdown', content: approvalMetaLine(input) },
        approvalInputElement(input),
        button('允许', 'primary', 'allow'),
        button('拒绝', 'default', 'deny'),
        { tag: 'markdown', content: '离开模式已开启 · 仅绑定接收人可操作。' }
      ]
    }
  }
}

export function buildApprovalResolvedCard(
  input: FeishuApprovalCardInput,
  outcome: FeishuApprovalOutcome
): FeishuCard {
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: approvalTitle(input) },
      subtitle: { tag: 'plain_text', content: '来源：交互会话' },
      template: outcome === 'allowed' ? 'green' : 'grey'
    },
    body: {
      elements: [
        { tag: 'markdown', content: approvalMetaLine(input) },
        approvalInputElement(input),
        { tag: 'markdown', content: `**${approvalOutcomeMessage(outcome)}**` }
      ]
    }
  }
}

export function buildNoticeCard(input: { title: string; text: string }): FeishuCard {
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: {
        tag: 'plain_text',
        content: truncate(escapeMarkdown(input.title), MAX_NOTICE_TITLE)
      },
      template: 'wathet'
    },
    body: {
      elements: [
        { tag: 'markdown', content: truncate(escapeMarkdown(input.text), MAX_NOTICE_TEXT) }
      ]
    }
  }
}

export function buildTestCard(): FeishuCard {
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: '飞书决策链路测试' },
      template: 'blue'
    },
    body: {
      elements: [
        { tag: 'markdown', content: '这是一张测试卡片，点击下方按钮确认回调正常。' },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '收到' },
          type: 'primary',
          behaviors: [{ type: 'callback', value: { v: 1, kind: 'test' } }]
        }
      ]
    }
  }
}

export function buildTestDoneCard(): FeishuCard {
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: 'plain_text', content: '飞书决策链路测试' },
      template: 'green'
    },
    body: {
      elements: [{ tag: 'markdown', content: '已收到你的确认，链路正常。' }]
    }
  }
}
