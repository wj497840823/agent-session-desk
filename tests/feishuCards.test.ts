import { describe, expect, it } from 'vitest'
import {
  buildAskCard,
  buildResolvedCard,
  buildTestCard,
  buildTestDoneCard,
  feishuAskUuid,
  formatFeishuTime,
  parseCardAction,
  parseTextSubmitName,
  textSubmitButtonName,
  truncate,
  type FeishuAskCardInput
} from '../src/main/feishuCards'

const input: FeishuAskCardInput = {
  taskId: 'task-1',
  runId: 'run-1',
  taskName: '每日检查',
  projectPath: 'E:\\repo\\app',
  title: '选哪个方案',
  text: '请选择一个方案继续。',
  options: ['方案 A', '推荐 方案 B', '方案 C', '方案 D', '方案 E', '方案 F'],
  askedAt: 1_700_000_000_000
}

describe('feishuCards', () => {
  it('builds an ask card with at most five options and an input form', () => {
    const card = buildAskCard(input)
    const json = JSON.stringify(card)
    expect(json).toContain('选哪个方案')
    expect(json).toContain('请选择一个方案继续。')
    expect(json).toContain('每日检查')
    expect(json).toContain('方案 A')
    expect(json).not.toContain('方案 F')
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
    const options = elements.filter((item) => item.tag === 'interactive_container')
    expect(options).toHaveLength(5)
    expect(options[1].border_color).toBe('blue')
    expect(options[0].border_color).toBe('grey')
    const form = elements.find((item) => item.tag === 'form') as {
      elements: Array<Record<string, unknown>>
    }
    expect(form.elements[0].name).toBe('answer')
    expect(form.elements[1].name).toBe(textSubmitButtonName('task-1', 'run-1'))
  })

  it('uses the free-text label when there are no options', () => {
    const card = buildAskCard({ ...input, options: [] })
    const json = JSON.stringify(card)
    expect(json).toContain('直接写下你的回答')
    expect(json).not.toContain('选项都不合适')
  })

  it('truncates long title, project and text safely', () => {
    const card = buildAskCard({
      ...input,
      title: '标'.repeat(300),
      text: '文'.repeat(5000),
      projectPath: 'E:\\repo\\' + 'p'.repeat(200),
      options: ['选'.repeat(300)]
    })
    const json = JSON.stringify(card)
    expect(json).toContain('内容已截断，完整内容请在应用中查看')
    expect(truncate('abcdef', 4)).toBe('abc…')
    expect(formatFeishuTime(new Date(2026, 11, 18, 9, 5).getTime())).toBe('2026-12-18 09:05')
  })

  it('parses option, text-submit and test action values', () => {
    expect(parseCardAction({ v: 1, taskId: 't', runId: 'r', kind: 'choice', index: 2 }))
      .toEqual({ kind: 'choice', taskId: 't', runId: 'r', index: 2 })
    expect(parseCardAction({ v: 1, taskId: 't', runId: 'r', kind: 'text' }))
      .toEqual({ kind: 'text', taskId: 't', runId: 'r' })
    expect(parseCardAction({ v: 1, kind: 'test' })).toEqual({ kind: 'test' })
    expect(parseCardAction({ kind: 'choice', taskId: 't', runId: 'r', index: 5 })).toBeNull()
    expect(parseCardAction({ kind: 'choice', taskId: '', runId: 'r', index: 0 })).toBeNull()
    expect(parseCardAction(null)).toBeNull()
    const name = textSubmitButtonName('task-1', 'run-1')
    expect(parseTextSubmitName(name)).toEqual({ taskId: 'task-1', runId: 'run-1' })
    expect(parseTextSubmitName('other')).toBeNull()
  })

  it('generates a deterministic idempotency uuid no longer than 50 chars', () => {
    const first = feishuAskUuid('task-1', 'run-1')
    expect(first).toBe(feishuAskUuid('task-1', 'run-1'))
    expect(first).not.toBe(feishuAskUuid('task-1', 'run-2'))
    expect(first.length).toBeLessThanOrEqual(50)
    expect(first).toMatch(/^[0-9a-f]+$/)
  })

  it('builds resolved cards without interactive controls', () => {
    const choice = buildResolvedCard(input, { kind: 'choice', label: '推荐 方案 B' })
    expect(JSON.stringify(choice)).toContain('你选择了「推荐 方案 B」')
    expect((choice.header as { template: string }).template).toBe('green')
    const text = buildResolvedCard(input, { kind: 'text', text: '就按第二个来' })
    expect(JSON.stringify(text)).toContain('已提交回答：就按第二个来')
    for (const outcome of [
      { kind: 'handled' } as const,
      { kind: 'deleted' } as const,
      { kind: 'stale' } as const
    ]) {
      const card = buildResolvedCard(input, outcome)
      const json = JSON.stringify(card)
      expect(json).not.toContain('interactive_container')
      expect(json).not.toContain('"tag":"form"')
      expect((card.header as { template: string }).template).toBe('grey')
    }
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'handled' }))).toContain('已在应用内处理')
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'deleted' }))).toContain('任务已删除或问题已失效')
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'stale' }))).toContain('该问题已处理或已失效')
  })

  it('builds test cards', () => {
    expect(JSON.stringify(buildTestCard())).toContain('飞书决策链路测试')
    expect(JSON.stringify(buildTestCard())).toContain('"kind":"test"')
    expect(JSON.stringify(buildTestDoneCard())).toContain('已收到你的确认，链路正常。')
  })
})