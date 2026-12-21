export interface SelectionClipboard {
  hasSelection(): boolean
  selection(): string
  clearSelection(): void
  cancelPendingCopy(): void
  writeClipboard(text: string): Promise<void>
}

/**
 * 右键粘贴前先完成尚未落盘的“选中自动复制”，并清除选区，
 * 否则有选区时右键只会重新复制选区而不会粘贴。
 */
export async function flushSelectionBeforePaste(
  source: SelectionClipboard,
  copyOnSelect: boolean
): Promise<void> {
  if (!copyOnSelect || !source.hasSelection()) return
  source.cancelPendingCopy()
  const text = source.selection()
  source.clearSelection()
  if (text) await source.writeClipboard(text)
}

/** OSC 52 最大 base64 载荷长度，避免终端输出异常内容占用过多内存。 */
export const MAX_OSC52_ENCODED_LENGTH = 16 * 1024 * 1024

/**
 * 解析 OSC 52 写剪贴板序列的数据部分（即 `52;` 之后的内容，形如 `c;base64`）。
 * 返回解码后的文本；查询（`?`）、空载荷、非法选区或非法 base64 返回 null。
 */
export function decodeOsc52Clipboard(data: string): string | null {
  const divider = data.indexOf(';')
  if (divider < 0) return null
  const selection = data.slice(0, divider)
  if (!/^[cps0-7]?$/.test(selection)) return null
  const rawPayload = data.slice(divider + 1)
  if (!rawPayload || rawPayload.length > MAX_OSC52_ENCODED_LENGTH) return null
  const payload = rawPayload.replace(/\s+/g, '')
  if (!payload || payload === '?') return null
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) return null
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  try {
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return null
  }
}
