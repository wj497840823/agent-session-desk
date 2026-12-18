import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { askFromStopHookEvent, askFromTranscriptFile } from '../src/main/transcriptAsk'
import { tempDir } from './helpers'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const ASK_TEXT = [
  '我建议先做方案 B。',
  '```claudeview',
  JSON.stringify({
    ask: {
      title: '选哪个方案',
      text: '请选择一个方案继续。',
      options: ['方案 A', '方案 B']
    }
  }),
  '```'
].join('\n')

async function writeLines(lines: Array<unknown | string>): Promise<string> {
  const dir = await tempDir('csm-transcript-')
  dirs.push(dir)
  const file = join(dir, 'session.jsonl')
  const content = lines
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n')
  await writeFile(file, `${content}\n`, 'utf8')
  return file
}

describe('transcriptAsk', () => {
  it('parses the ask block from the last assistant message', async () => {
    const file = await writeLines([
      { type: 'user', message: { role: 'user', content: '帮我选一个' } },
      { type: 'assistant', message: { role: 'assistant', content: ASK_TEXT } }
    ])
    expect(await askFromTranscriptFile(file)).toEqual({
      title: '选哪个方案',
      text: '请选择一个方案继续。',
      options: ['方案 A', '方案 B']
    })
  })

  it('returns null when the last assistant message has no ask block even if an earlier one did', async () => {
    const file = await writeLines([
      { type: 'assistant', message: { role: 'assistant', content: ASK_TEXT } },
      { type: 'user', message: { role: 'user', content: '方案 A' } },
      { type: 'assistant', message: { role: 'assistant', content: '已按方案 A 完成。' } }
    ])
    expect(await askFromTranscriptFile(file)).toBeNull()
  })

  it('skips non-text blocks and sidechain records', async () => {
    const file = await writeLines([
      { type: 'assistant', message: { role: 'assistant', content: ASK_TEXT } },
      {
        type: 'assistant',
        isSidechain: true,
        message: { role: 'assistant', content: ASK_TEXT }
      },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
            { type: 'text', text: '先看看结果。' },
            { type: 'thinking', thinking: '想一下' },
            { type: 'text', text: ASK_TEXT }
          ]
        }
      }
    ])
    expect(await askFromTranscriptFile(file)).toEqual({
      title: '选哪个方案',
      text: '请选择一个方案继续。',
      options: ['方案 A', '方案 B']
    })
  })

  it('prefers last_assistant_message from the Stop hook event', async () => {
    const file = await writeLines([
      { type: 'assistant', message: { role: 'assistant', content: '旧内容' } }
    ])
    expect(await askFromStopHookEvent({
      hook_event_name: 'Stop',
      last_assistant_message: ASK_TEXT,
      transcript_path: file
    })).toEqual({
      title: '选哪个方案',
      text: '请选择一个方案继续。',
      options: ['方案 A', '方案 B']
    })
    expect(await askFromStopHookEvent({
      hook_event_name: 'Stop',
      last_assistant_message: '没有提问',
      transcript_path: file
    })).toBeNull()
    expect(await askFromStopHookEvent({
      hook_event_name: 'Stop',
      transcript_path: file
    })).toBeNull()
  })

  it('falls back to transcript_path when last_assistant_message is absent', async () => {
    const file = await writeLines([
      { type: 'assistant', message: { role: 'assistant', content: ASK_TEXT } }
    ])
    expect(await askFromStopHookEvent({
      hook_event_name: 'Stop',
      transcript_path: file
    })).toEqual({
      title: '选哪个方案',
      text: '请选择一个方案继续。',
      options: ['方案 A', '方案 B']
    })
  })

  it('ignores malformed lines, malformed asks and unreadable files', async () => {
    const file = await writeLines([
      '{not json',
      '[]',
      { type: 'assistant', message: { role: 'assistant', content: '```claudeview\n{bad}\n```' } }
    ])
    expect(await askFromTranscriptFile(file)).toBeNull()
    expect(await askFromTranscriptFile(join(file, 'missing.jsonl'))).toBeNull()
    expect(await askFromStopHookEvent(null)).toBeNull()
    expect(await askFromStopHookEvent({ hook_event_name: 'Stop' })).toBeNull()
  })
})