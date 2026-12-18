import { describe, expect, it } from 'vitest'
import {
  buildApprovalCard,
  buildApprovalResolvedCard,
  buildAskCard,
  buildNoticeCard,
  buildResolvedCard,
  buildTestCard,
  buildTestDoneCard,
  escapeMarkdown,
  feishuAskUuid,
  formatFeishuTime,
  parseCardAction,
  parseTextSubmitName,
  textSubmitButtonName,
  truncate,
  type FeishuApprovalCardInput,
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

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function markdownContents(card: Record<string, unknown>): string[] {
  const body = card.body as { elements: Array<Record<string, unknown>> }
  return body.elements
    .filter((item) => item.tag === 'markdown')
    .map((item) => String(item.content))
}

describe('feishuCards', () => {
  it('builds an ask card with at most five options and an input form', () => {
    const card = buildAskCard(input)
    expect(card.schema).toBe('2.0')
    const json = JSON.stringify(card)
    expect(json).toContain('选哪个方案')
    expect(json).toContain('请选择一个方案继续。')
    expect(json).toContain('每日检查')
    expect(json).toContain('方案 A')
    expect(json).not.toContain('方案 F')
    expect(json).toContain('点选项直接回答；输入文字后点“提交文字”。')
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
    const options = elements.filter((item) => item.tag === 'interactive_container')
    expect(options).toHaveLength(5)
    expect(options[1].border_color).toBe('blue')
    expect(options[0].border_color).toBe('grey')
    options.forEach((option, index) => {
      const behaviors = option.behaviors as Array<{ type: string; value: unknown }>
      expect(behaviors).toHaveLength(1)
      expect(behaviors[0].type).toBe('callback')
      expect(behaviors[0].value).toEqual({
        v: 1,
        taskId: 'task-1',
        runId: 'run-1',
        kind: 'choice',
        index
      })
    })
    const form = elements.find((item) => item.tag === 'form') as {
      elements: Array<Record<string, unknown>>
    }
    expect(form.elements[0].name).toBe('answer')
    const button = form.elements[1] as { name: string; form_action_type: string }
    expect(button.name).toBe(textSubmitButtonName('task-1', 'run-1'))
    expect(button.form_action_type).toBe('submit')
    expect(parseTextSubmitName(button.name)).toEqual({ taskId: 'task-1', runId: 'run-1' })
  })

  it('uses the free-text label when there are no options', () => {
    const card = buildAskCard({ ...input, options: [] })
    const json = JSON.stringify(card)
    expect(json).toContain('直接写下你的回答')
    expect(json).not.toContain('选项都不合适')
    expect(json).toContain('输入回答后点“提交文字”。')
    expect(json).not.toContain('点选项直接回答')
  })

  it('truncates long title, project and text safely', () => {
    const card = buildAskCard({
      ...input,
      title: '标'.repeat(300),
      text: '文'.repeat(5000),
      projectPath: 'E:/repo/' + 'p'.repeat(400),
      options: ['选'.repeat(300)]
    })
    const json = JSON.stringify(card)
    expect(json).toContain('内容已截断，完整内容请在应用中查看')
    const meta = markdownContents(card)[1]
    const projectLine = meta.split('\n')[1]
    expect(projectLine).toContain('E:/repo/')
    expect(projectLine.endsWith('…')).toBe(true)
    expect(projectLine).not.toContain('p'.repeat(300))
    expect(Array.from(projectLine.slice('**项目**：'.length))).toHaveLength(300)
    expect(truncate('abcdef', 4)).toBe('abc…')
    expect(formatFeishuTime(new Date(2026, 11, 18, 9, 5).getTime())).toBe('2026-12-18 09:05')
  })

  it('shows the full project path in metadata and falls back when empty', () => {
    const full = buildAskCard({ ...input, projectPath: 'E:\\work\\deep\\repo\\app' })
    expect(markdownContents(full)[1]).toContain('**项目**：E:&#92;work&#92;deep&#92;repo&#92;app')
    const empty = buildAskCard({ ...input, projectPath: '' })
    expect(markdownContents(empty)[1]).toContain('**项目**：（未知）')
  })

  it('adds a tag prefix and header color to ask cards', () => {
    const card = buildAskCard({ ...input, tag: '生产巡检', color: 'carmine' })
    const header = card.header as { title: { content: string }; template: string }
    expect(header.title.content).toBe('【生产巡检】选哪个方案')
    expect(header.template).toBe('carmine')
    const plain = buildAskCard(input)
    expect((plain.header as { template: string }).template).toBe('blue')
    expect((plain.header as { title: { content: string } }).title.content).toBe('选哪个方案')

    const long = buildAskCard({
      ...input,
      tag: '标'.repeat(60),
      title: '题'.repeat(300)
    })
    const longHeader = long.header as { title: { content: string } }
    expect(longHeader.title.content.startsWith('【')).toBe(true)
    expect(longHeader.title.content).toContain('…】')
    expect(Array.from(longHeader.title.content)).toHaveLength(200)
    expect(longHeader.title.content.endsWith('…')).toBe(true)
  })

  it('truncates unicode text by code point without splitting surrogate pairs', () => {
    expect(truncate('abc', 3)).toBe('abc')
    expect(truncate('abcd', 4)).toBe('abcd')
    expect(truncate('abcde', 4)).toBe('abc…')
    expect(truncate('abc', 2)).toBe('a…')
    expect(truncate('abc', 1)).toBe('…')
    expect(truncate('abc', 0)).toBe('')
    expect(truncate('😀😀😀😀', 4)).toBe('😀😀😀😀')
    expect(truncate('😀😀😀😀', 3)).toBe('😀😀…')
    expect(truncate('😀abc', 3)).toBe('😀a…')
    for (const max of [0, 1, 2, 3, 4, 5]) {
      const result = truncate('😀😀😀😀😀', max)
      expect(Array.from(result).length).toBeLessThanOrEqual(max)
      expect(hasLoneSurrogate(result)).toBe(false)
    }

    const card = buildAskCard({
      ...input,
      title: '😀'.repeat(250),
      text: '😀'.repeat(4000),
      projectPath: 'E:\\repo\\' + '😀'.repeat(200),
      options: ['😀'.repeat(250)]
    })
    const header = card.header as { title: { content: string } }
    expect(Array.from(header.title.content)).toHaveLength(200)
    expect(header.title.content.endsWith('…')).toBe(true)
    expect(hasLoneSurrogate(header.title.content)).toBe(false)
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
    const option = elements.find((item) => item.tag === 'interactive_container') as {
      elements: Array<{ text: { content: string } }>
    }
    const label = option.elements[0].text.content
    expect(Array.from(label)).toHaveLength(200)
    expect(label.endsWith('…')).toBe(true)
    expect(hasLoneSurrogate(label)).toBe(false)
    const bodyText = String((elements[0] as { content: string }).content)
    expect(bodyText.endsWith('\n\n（内容已截断，完整内容请在应用中查看）')).toBe(true)
    const prefix = bodyText.split('\n\n（内容已截断')[0]
    expect(Array.from(prefix)).toHaveLength(3500)
    expect(hasLoneSurrogate(bodyText)).toBe(false)
    const meta = String((elements[1] as { content: string }).content)
    expect(meta).toContain('😀')
    expect(hasLoneSurrogate(meta)).toBe(false)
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
    expect(choice.schema).toBe('2.0')
    expect(JSON.stringify(choice)).toContain('你选择了「推荐 方案 B」')
    expect((choice.header as { template: string }).template).toBe('green')
    const text = buildResolvedCard(input, { kind: 'text', text: '就按第二个来' })
    expect(text.schema).toBe('2.0')
    expect(JSON.stringify(text)).toContain('已提交回答：就按第二个来')
    for (const outcome of [
      { kind: 'handled' } as const,
      { kind: 'deleted' } as const,
      { kind: 'stale' } as const,
      { kind: 'sessionEnded' } as const
    ]) {
      const card = buildResolvedCard(input, outcome)
      expect(card.schema).toBe('2.0')
      const json = JSON.stringify(card)
      expect(json).not.toContain('interactive_container')
      expect(json).not.toContain('"tag":"form"')
      expect((card.header as { template: string }).template).toBe('grey')
    }
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'handled' }))).toContain('已在应用内处理')
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'deleted' }))).toContain('任务已删除或问题已失效')
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'stale' }))).toContain('该问题已处理或已失效')
    expect(JSON.stringify(buildResolvedCard(input, { kind: 'sessionEnded' }))).toContain('会话已结束，问题已失效')
  })

  it('includes the tag in resolved cards while keeping status colors', () => {
    const tagged = { ...input, tag: '生产巡检', color: 'red' as const }
    const choice = buildResolvedCard(tagged, { kind: 'choice', label: '方案 A' })
    expect((choice.header as { title: { content: string } }).title.content)
      .toBe('【生产巡检】选哪个方案')
    expect((choice.header as { template: string }).template).toBe('green')
    const text = buildResolvedCard(tagged, { kind: 'text', text: '好' })
    expect((text.header as { title: { content: string } }).title.content)
      .toBe('【生产巡检】选哪个方案')
    expect((text.header as { template: string }).template).toBe('green')
    const handled = buildResolvedCard(tagged, { kind: 'handled' })
    expect((handled.header as { title: { content: string } }).title.content)
      .toBe('【生产巡检】选哪个方案')
    expect((handled.header as { template: string }).template).toBe('grey')
  })

  it('escapes markdown with html entities in dynamic metadata and resolved outcomes', () => {
    const escapes: Record<string, string> = {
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
    for (const [char, entity] of Object.entries(escapes)) {
      expect(escapeMarkdown(`a${char}b`)).toBe(`a${entity}b`)
    }
    expect(escapeMarkdown('&amp;')).toBe('&#38;amp;')
    expect(escapeMarkdown('a-b.c!d+e')).toBe('a-b.c!d+e')

    const tricky = buildResolvedCard(
      { ...input, taskName: '# 任务 *重点* & 说明', projectPath: 'E:\\repo\\[app]' },
      { kind: 'choice', label: '**推荐** [链接](x)' }
    )
    expect(tricky.schema).toBe('2.0')
    const contents = markdownContents(tricky)
    expect(contents[1]).toContain('**任务**：&#35; 任务 &#42;重点&#42; &#38; 说明')
    expect(contents[1]).toContain('**项目**：E:&#92;repo&#92;&#91;app&#93;')
    expect(contents[2]).toBe(
      '**你选择了「&#42;&#42;推荐&#42;&#42; &#91;链接&#93;&#40;x&#41;」**'
    )

    const answered = buildResolvedCard(input, { kind: 'text', text: '看 `这里` *重要* \\ <x>' })
    expect(markdownContents(answered)[2]).toContain('看 &#96;这里&#96; &#42;重要&#42; &#92; &#60;x&#62;')

    const question = buildResolvedCard({ ...input, text: '**保留 Markdown**' }, { kind: 'handled' })
    expect(markdownContents(question)[0]).toBe('**保留 Markdown**')
  })

  it('builds test cards', () => {
    const testCard = buildTestCard()
    const doneCard = buildTestDoneCard()
    expect(testCard.schema).toBe('2.0')
    expect(doneCard.schema).toBe('2.0')
    expect(JSON.stringify(testCard)).toContain('飞书决策链路测试')
    expect(JSON.stringify(testCard)).toContain('"kind":"test"')
    expect(JSON.stringify(doneCard)).toContain('已收到你的确认，链路正常。')
    const elements = (testCard.body as { elements: Array<Record<string, unknown>> }).elements
    const button = elements.find((item) => item.tag === 'button') as {
      behaviors: Array<{ type: string; value: unknown }>
    }
    expect(button.behaviors[0].type).toBe('callback')
    expect(parseCardAction(button.behaviors[0].value)).toEqual({ kind: 'test' })
  })
})

const approvalInput: FeishuApprovalCardInput = {
  requestId: 'req-1',
  sessionTitle: '重构项目',
  toolName: 'Bash',
  toolInput: '{"command":"rm -rf tmp"}',
  cwd: 'E:\\repo\\app',
  createdAt: new Date(2026, 11, 18, 9, 5).getTime()
}

describe('feishu approval cards', () => {
  it('builds an approval card with metadata, tool input and allow/deny buttons', () => {
    const card = buildApprovalCard(approvalInput)
    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({ update_multi: true, enable_forward: false })
    const header = card.header as {
      title: { content: string }
      subtitle: { content: string }
      template: string
    }
    expect(header.title.content).toBe('交互会话等待确认 · 重构项目')
    expect(header.subtitle.content).toBe('来源：交互会话')
    expect(header.template).toBe('orange')
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
    const meta = String((elements[0] as { content: string }).content)
    expect(meta).toBe(
      '**工具**：Bash\n**目录**：E:&#92;repo&#92;app\n**时间**：2026-12-18 09:05'
    )
    const inputDiv = elements[1] as { tag: string; text: { tag: string; content: string } }
    expect(inputDiv.tag).toBe('div')
    expect(inputDiv.text).toEqual({
      tag: 'plain_text',
      content: '{"command":"rm -rf tmp"}'
    })
    const buttons = elements.filter((item) => item.tag === 'button') as Array<{
      text: { content: string }
      type: string
      behaviors: Array<{ type: string; value: unknown }>
    }>
    expect(buttons).toHaveLength(2)
    expect(buttons[0].text.content).toBe('允许')
    expect(buttons[0].type).toBe('primary')
    expect(buttons[0].behaviors[0]).toEqual({
      type: 'callback',
      value: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'allow' }
    })
    expect(buttons[1].text.content).toBe('拒绝')
    expect(buttons[1].type).toBe('default')
    expect(buttons[1].behaviors[0]).toEqual({
      type: 'callback',
      value: { v: 1, kind: 'approval', requestId: 'req-1', decision: 'deny' }
    })
    expect(String((elements[4] as { content: string }).content))
      .toBe('离开模式已开启 · 仅绑定接收人可操作。')
  })

  it('uses fallbacks for missing cwd and tool input and truncates long values', () => {
    const empty = buildApprovalCard({
      ...approvalInput,
      cwd: undefined,
      toolInput: ''
    })
    const emptyElements = (empty.body as { elements: Array<Record<string, unknown>> }).elements
    expect(String((emptyElements[0] as { content: string }).content)).toContain('**目录**：（未知）')
    expect((emptyElements[1] as { text: { content: string } }).text.content).toBe('（无参数）')

    const long = buildApprovalCard({
      ...approvalInput,
      sessionTitle: '题'.repeat(300),
      toolName: '工'.repeat(200),
      cwd: 'c'.repeat(500),
      toolInput: '参'.repeat(2000)
    })
    const header = long.header as { title: { content: string } }
    expect(Array.from(header.title.content)).toHaveLength(
      Array.from('交互会话等待确认 · ').length + 150
    )
    const elements = (long.body as { elements: Array<Record<string, unknown>> }).elements
    const meta = String((elements[0] as { content: string }).content)
    expect(meta).toContain(truncate('工'.repeat(200), 120))
    expect(meta).toContain(truncate('c'.repeat(500), 300))
    expect(Array.from((elements[1] as { text: { content: string } }).text.content))
      .toHaveLength(1500)
  })

  it('parses approval action values and rejects malformed ones', () => {
    expect(parseCardAction({
      v: 1,
      kind: 'approval',
      requestId: 'req-1',
      decision: 'allow'
    })).toEqual({ kind: 'approval', requestId: 'req-1', decision: 'allow' })
    expect(parseCardAction({
      v: 1,
      kind: 'approval',
      requestId: 'req-1',
      decision: 'deny'
    })).toEqual({ kind: 'approval', requestId: 'req-1', decision: 'deny' })
    expect(parseCardAction({ kind: 'approval', requestId: '', decision: 'allow' })).toBeNull()
    expect(parseCardAction({ kind: 'approval', requestId: 'r'.repeat(101), decision: 'allow' })).toBeNull()
    expect(parseCardAction({ kind: 'approval', requestId: 42, decision: 'allow' })).toBeNull()
    expect(parseCardAction({ kind: 'approval', requestId: 'req-1', decision: 'maybe' })).toBeNull()
    expect(parseCardAction({ kind: 'approval', requestId: 'req-1' })).toBeNull()
    expect(parseCardAction({ v: 1, kind: 'approval', requestId: 'r'.repeat(100), decision: 'deny' }))
      .toEqual({ kind: 'approval', requestId: 'r'.repeat(100), decision: 'deny' })
  })

  it('builds resolved approval cards for every outcome without buttons', () => {
    const outcomes = [
      ['allowed', '已允许此操作', 'green'],
      ['denied', '已拒绝此操作', 'grey'],
      ['handled', '已在应用内处理', 'grey'],
      ['stale', '该审批已处理或已失效', 'grey'],
      ['away-off', '离开模式已关闭，请在应用内处理', 'grey'],
      ['expired', '审批已超时失效', 'grey']
    ] as const
    for (const [outcome, message, template] of outcomes) {
      const card = buildApprovalResolvedCard(approvalInput, outcome)
      expect(card.schema).toBe('2.0')
      const header = card.header as {
        title: { content: string }
        subtitle: { content: string }
        template: string
      }
      expect(header.title.content).toBe('交互会话等待确认 · 重构项目')
      expect(header.subtitle.content).toBe('来源：交互会话')
      expect(header.template).toBe(template)
      const json = JSON.stringify(card)
      expect(json).toContain(message)
      expect(json).not.toContain('"tag":"button"')
      const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
      expect(elements).toHaveLength(3)
      expect(String((elements[0] as { content: string }).content)).toContain('**工具**：Bash')
      expect((elements[1] as { text: { content: string } }).text.content)
        .toBe('{"command":"rm -rf tmp"}')
      expect(String((elements[2] as { content: string }).content)).toBe(`**${message}**`)
    }
  })

  it('builds a notice card with escaped and truncated title and text', () => {
    const card = buildNoticeCard({
      title: '交互会话等待输入',
      text: '「重构项目」已完成回复，等待你的下一步输入。'
    })
    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({ update_multi: true, enable_forward: false })
    const header = card.header as { title: { content: string }; template: string }
    expect(header.title.content).toBe('交互会话等待输入')
    expect(header.template).toBe('wathet')
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements
    expect(elements).toHaveLength(1)
    expect(String((elements[0] as { content: string }).content))
      .toBe('「重构项目」已完成回复，等待你的下一步输入。')

    const tricky = buildNoticeCard({
      title: '# 标题 *&*',
      text: '**保留** `代码`'
    })
    expect((tricky.header as { title: { content: string } }).title.content)
      .toBe('&#35; 标题 &#42;&#38;&#42;')
    expect(String((tricky.body as { elements: Array<{ content: string }> }).elements[0].content))
      .toBe('&#42;&#42;保留&#42;&#42; &#96;代码&#96;')

    const long = buildNoticeCard({
      title: '标'.repeat(300),
      text: '文'.repeat(2000)
    })
    expect(Array.from((long.header as { title: { content: string } }).title.content))
      .toHaveLength(200)
    expect(Array.from(String((long.body as { elements: Array<{ content: string }> }).elements[0].content)))
      .toHaveLength(1000)
  })
})
