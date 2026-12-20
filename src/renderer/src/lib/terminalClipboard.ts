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