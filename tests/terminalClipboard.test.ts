import { expect, it, vi } from 'vitest'
import {
  decodeOsc52Clipboard,
  flushSelectionBeforePaste
} from '../src/renderer/src/lib/terminalClipboard'

function fixture(selection: string) {
  const cancelPendingCopy = vi.fn()
  const clearSelection = vi.fn()
  const writeClipboard = vi.fn().mockResolvedValue(undefined)
  const source = {
    hasSelection: () => selection.length > 0,
    selection: () => selection,
    clearSelection,
    cancelPendingCopy,
    writeClipboard
  }
  return { source, cancelPendingCopy, clearSelection, writeClipboard }
}

it('flushes the current selection to the clipboard and clears it before right-click paste', async () => {
  const { source, cancelPendingCopy, clearSelection, writeClipboard } = fixture('selected text')
  await flushSelectionBeforePaste(source, true)
  expect(cancelPendingCopy).toHaveBeenCalledTimes(1)
  expect(writeClipboard).toHaveBeenCalledWith('selected text')
  expect(clearSelection).toHaveBeenCalledTimes(1)
})

it('leaves selection and clipboard untouched when copy-on-select is off or nothing is selected', async () => {
  const disabled = fixture('selected text')
  await flushSelectionBeforePaste(disabled.source, false)
  expect(disabled.cancelPendingCopy).not.toHaveBeenCalled()
  expect(disabled.writeClipboard).not.toHaveBeenCalled()
  expect(disabled.clearSelection).not.toHaveBeenCalled()

  const empty = fixture('')
  await flushSelectionBeforePaste(empty.source, true)
  expect(empty.cancelPendingCopy).not.toHaveBeenCalled()
  expect(empty.writeClipboard).not.toHaveBeenCalled()
  expect(empty.clearSelection).not.toHaveBeenCalled()
})

function osc52(text: string): string {
  return `c;${Buffer.from(text, 'utf-8').toString('base64')}`
}

it('decodes OSC 52 clipboard payloads including UTF-8 text', () => {
  expect(decodeOsc52Clipboard(osc52('hello world'))).toBe('hello world')
  expect(decodeOsc52Clipboard(osc52('中文复制 ✅\n第二行'))).toBe('中文复制 ✅\n第二行')
  expect(decodeOsc52Clipboard(`;${Buffer.from('no selection', 'utf-8').toString('base64')}`)).toBe('no selection')
  expect(decodeOsc52Clipboard(`p;${Buffer.from('primary', 'utf-8').toString('base64').replace(/=+$/, '')}`)).toBe('primary')
})

it('ignores OSC 52 queries, empty or invalid payloads', () => {
  expect(decodeOsc52Clipboard('c;?')).toBeNull()
  expect(decodeOsc52Clipboard('c;')).toBeNull()
  expect(decodeOsc52Clipboard('c;***')).toBeNull()
  expect(decodeOsc52Clipboard('x;aGVsbG8=')).toBeNull()
  expect(decodeOsc52Clipboard('missing-divider')).toBeNull()
})
