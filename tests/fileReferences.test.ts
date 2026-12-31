import { describe, expect, it } from 'vitest'
import { attachmentText, findFileReferences, parseFileReference } from '../src/shared/fileReferences'

describe('file references', () => {
  it('accepts local paths and locations but rejects executable URL schemes and control characters', () => {
    expect(parseFileReference('C:\\项目\\report.pdf:12:3')).toEqual({ path: 'C:\\项目\\report.pdf', line: 12, column: 3 })
    expect(parseFileReference('src/app.ts:42')).toEqual({ path: 'src/app.ts', line: 42 })
    expect(parseFileReference('app.ts:42')).toEqual({ path: 'app.ts', line: 42 })
    expect(parseFileReference('file:///C:/My%20Project/a.txt#L9')).toEqual({ path: 'C:/My Project/a.txt', line: 9 })
    for (const text of ['javascript:alert(1)', 'https://example.com/file.txt', 'file://remote/share/file.txt', 'bad\nfile.txt', 'file:///C:/bad%00file.txt']) {
      expect(parseFileReference(text)).toBeNull()
    }
  })

  it('detects Chinese and quoted space-containing paths without turning web URLs into local links', () => {
    const text = '输出 `E:/项目/报告 结果.pdf`，以及 src/main.ts:12:2 和 report.csv。https://example.com/report.pdf'
    const references = findFileReferences(text)
    expect(references.map((item) => item.reference)).toEqual(['E:/项目/报告 结果.pdf', 'src/main.ts:12:2', 'report.csv'])
    for (const item of references) expect(text.slice(item.start, item.end)).toBe(item.reference)
    expect(findFileReferences('version 1.1.0, example.com, person@example.com')).toEqual([])
  })

  it('quotes multiple attachments without injecting terminal control keys or submission', () => {
    const text = attachmentText(['C:\\My Files\\a.txt', 'E:/截图.png'])
    expect(text).toBe('"C:/My Files/a.txt" "E:/截图.png" ')
    expect(text).not.toMatch(/[\r\n]/)
    expect(() => attachmentText(['C:/a\rfile.txt'])).toThrow()
  })

  it('retains full unquoted Windows paths with spaces and strips Java line ranges', () => {
    expect(findFileReferences('结果 C:/My Project/报告 结果.pdf，确认后打开').map((item) => item.reference)).toEqual(['C:/My Project/报告 结果.pdf'])
    expect(parseFileReference('DownloadService.java:62-66')).toEqual({ path: 'DownloadService.java', line: 62 })
    expect(parseFileReference('file:///C:/My%20Project/a.txt#section')).toEqual({ path: 'C:/My Project/a.txt' })
    expect(findFileReferences('Throwable.getMessage() 和 Service.downloadFile()')).toEqual([])
  })

  it('detects more file types, @ mentions, CJK punctuation and paths next to Chinese text', () => {
    const text = '产物 E:/release/app.jar 与 manifest.sha256，已修改src/main/ipc.ts，见（E:/项目/报告 结果.pdf）和「scripts/deploy.sh」；查看@src/shared/types.ts。配置在src/config/app.ts中生效。路径 E:/a/b.ts：说明'
    const references = findFileReferences(text)
    expect(references.map((item) => item.reference)).toEqual([
      'E:/release/app.jar',
      'manifest.sha256',
      'src/main/ipc.ts',
      'E:/项目/报告 结果.pdf',
      'scripts/deploy.sh',
      'src/shared/types.ts',
      'src/config/app.ts',
      'E:/a/b.ts'
    ])
    for (const item of references) expect(text.slice(item.start, item.end)).toBe(item.reference)
    expect(findFileReferences('@src/main/ipc.ts').map((item) => item.reference)).toEqual(['src/main/ipc.ts'])
  })

  it('links explicit paths with any extension, directories, tilde and quoted spaced paths', () => {
    const output = [
      String.raw`- E:\code\eseal\outputs\sm2-api-test\api_response_sm2.json（接口原始响应，含 seal_data、seal_sn）`,
      String.raw`- E:\code\eseal\outputs\sm2-api-test\seal_data_api_sm2.der（解码后的印章 DER，16124 字节）`,
      String.raw`- E:\code\eseal\outputs\sm2-api-test\signed_with_api_sm2_seal.ofd（用该印章签出的 OFD）`,
      String.raw`- E:\code\eseal\outputs\sm2-selfsigned-request\（自签 SM2 证书、私钥、sign_data、请求体数据）`
    ].join('\n')
    const references = findFileReferences(output)
    expect(references.map((item) => item.reference)).toEqual([
      String.raw`E:\code\eseal\outputs\sm2-api-test\api_response_sm2.json`,
      String.raw`E:\code\eseal\outputs\sm2-api-test\seal_data_api_sm2.der`,
      String.raw`E:\code\eseal\outputs\sm2-api-test\signed_with_api_sm2_seal.ofd`,
      'E:\\code\\eseal\\outputs\\sm2-selfsigned-request\\'
    ])
    for (const item of references) expect(output.slice(item.start, item.end)).toBe(item.reference)

    expect(findFileReferences('`E:/My Dir/证书.der` 和 "E:/My Dir/sub dir/"').map((item) => item.reference))
      .toEqual(['E:/My Dir/证书.der', 'E:/My Dir/sub dir/'])
    expect(findFileReferences('查看 E:/My Dir/report.der（临时）和 ~/certs/root.der，其 in src/main 不变')
      .map((item) => item.reference)).toEqual(['E:/My Dir/report.der', '~/certs/root.der', 'src/main'])
    expect(findFileReferences("这是 it's in src/main here's 测试").map((item) => item.reference)).toEqual(['src/main'])
    expect(findFileReferences('裸文件名 cert.der 与 package.ofd 保持普通文本')).toEqual([])
  })
})
