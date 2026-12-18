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

export type FeishuCardAction =
  | { kind: 'choice'; taskId: string; runId: string; index: number }
  | { kind: 'text'; taskId: string; runId: string }
  | { kind: 'test' }

const MAX_OPTIONS = 5
const MAX_TITLE = 200
const MAX_OPTION = 200
const MAX_CARD_TEXT = 3500
const MAX_PROJECT = 300
const MAX_TAG = 40
const MAX_ANSWER_PREVIEW = 500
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
