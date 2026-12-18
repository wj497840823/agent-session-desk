import { readFile } from 'node:fs/promises'
import { parseClaudeViewAsk, type ParsedClaudeAsk } from './ask'

function messageText(message: unknown): string {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return ''
  const content = (message as Record<string, unknown>).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: string; text: string } => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return false
      const record = block as Record<string, unknown>
      return record.type === 'text' && typeof record.text === 'string'
    })
    .map((block) => block.text)
    .join('\n')
}

export async function askFromTranscriptFile(filePath: string): Promise<ParsedClaudeAsk | null> {
  let content: string
  try {
    content = await readFile(filePath, 'utf8')
  } catch {
    return null
  }
  const lines = content.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (!line) continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue
    const entry = record as Record<string, unknown>
    if (entry.type !== 'assistant' || entry.isSidechain) continue
    const text = messageText(entry.message)
    if (!text.trim()) return null
    return parseClaudeViewAsk(text)
  }
  return null
}

export async function askFromStopHookEvent(
  event: unknown
): Promise<ParsedClaudeAsk | null> {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null
  const record = event as Record<string, unknown>
  if (typeof record.last_assistant_message === 'string' && record.last_assistant_message.trim()) {
    return parseClaudeViewAsk(record.last_assistant_message)
  }
  if (typeof record.transcript_path === 'string' && record.transcript_path.trim()) {
    return askFromTranscriptFile(record.transcript_path)
  }
  return null
}