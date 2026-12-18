// Generates a clean demo workspace + synthetic sessions and captures screenshots
// of the compiled app for the usage demo document.
// Run after `npm run build`:
//   ./node_modules/.bin/electron scripts/capture-demo.cjs
const { app, BrowserWindow, ipcMain, Notification } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')

const DEMO_ROOT = 'E:\\demo-workspace'
const PROJECTS_ROOT = path.join(DEMO_ROOT, 'claude-projects')
const WORKSPACE = DEMO_ROOT
const HERMES_HOME = path.join(DEMO_ROOT, 'hermes-data')
const TEMP_ROOT = path.join(os.tmpdir(), 'agent-desk-demo')
const CONFIG_DIR = path.join(TEMP_ROOT, 'userData')
const OUT_DIR = path.join(__dirname, '..', 'docs', 'demo-images')

app.disableHardwareAcceleration()
Notification.prototype.show = function () {}

const now = Date.now()
const iso = (hoursAgo) => new Date(now - hoursAgo * 3600_000).toISOString()
const sec = (hoursAgo) => Math.round((now - hoursAgo * 3600_000) / 1000)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const S = {
  detail: '11111111-1111-4111-8111-111111111111',
  cart: '22222222-2222-4222-8222-222222222222',
  orders: '33333333-3333-4333-8333-333333333333',
  pay: '44444444-4444-4444-8444-444444444444',
  rateLimit: '55555555-5555-4555-8555-555555555555',
  csv: '66666666-6666-4666-8666-666666666666',
  report: '77777777-7777-4777-8777-777777777777'
}
const CWD = {
  shop: path.join(WORKSPACE, 'shop-web'),
  api: path.join(WORKSPACE, 'node-api'),
  report: path.join(WORKSPACE, 'data-report')
}

function userRec(sessionId, cwd, uuid, text, hoursAgo) {
  return { type: 'user', uuid, sessionId, cwd, timestamp: iso(hoursAgo), origin: { kind: 'human' }, message: { role: 'user', content: text } }
}
function assistantRec(sessionId, cwd, uuid, blocks, hoursAgo, usage = { input_tokens: 1830, output_tokens: 420, cache_read_input_tokens: 36800, cache_creation_input_tokens: 1200 }) {
  return {
    type: 'assistant', uuid, sessionId, cwd, timestamp: iso(hoursAgo),
    message: { role: 'assistant', model: 'claude-sonnet-4-5-20250929', content: blocks, usage }
  }
}
function toolResultRec(sessionId, cwd, uuid, toolUseId, content, hoursAgo) {
  return {
    type: 'user', uuid, sessionId, cwd, timestamp: iso(hoursAgo),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }
  }
}
function writeSession(projectKey, sessionId, records) {
  const dir = path.join(PROJECTS_ROOT, projectKey)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
}

function prepareWorkspace() {
  fs.rmSync(DEMO_ROOT, { recursive: true, force: true })
  fs.rmSync(OUT_DIR, { recursive: true, force: true })
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  for (const dir of [CWD.shop, CWD.api, CWD.report, HERMES_HOME]) fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(PROJECTS_ROOT, { recursive: true })

  // --- shop-web files & git repo with pending changes for the Git panel demo ---
  fs.mkdirSync(path.join(CWD.shop, 'src', 'pages'), { recursive: true })
  fs.mkdirSync(path.join(CWD.shop, 'src', 'utils'), { recursive: true })
  fs.mkdirSync(path.join(CWD.shop, 'src', 'components'), { recursive: true })
  fs.writeFileSync(path.join(CWD.shop, 'package.json'), JSON.stringify({
    name: 'shop-web',
    version: '1.4.0',
    private: true,
    scripts: { test: 'vitest run', dev: 'vite' }
  }, null, 2) + '\n')
  fs.writeFileSync(path.join(CWD.shop, 'README.md'), '# shop-web\n\n演示用商城前端项目。\n')
  fs.writeFileSync(path.join(CWD.shop, 'src', 'pages', 'ProductDetail.tsx'), [
    "export function ProductDetail({ product, vipLevel }: Props) {",
    "  const price = formatPrice(product, vipLevel)",
    "  return (",
    "    <section>",
    "      <h1>{product.name}</h1>",
    "      <PriceTag sale={price.sale} member={price.memberPrice} />",
    "    </section>",
    "  )",
    "}",
    ''
  ].join('\n'))
  const priceBefore = [
    "export function formatPrice(product: Product, vipLevel: number) {",
    "  const sale = calcPromo(product.price)",
    "  const finalPrice = calcMember(sale, vipLevel)",
    "  return { base: product.price, sale, finalPrice }",
    "}",
    ''
  ].join('\n')
  fs.writeFileSync(path.join(CWD.shop, 'src', 'utils', 'price.ts'), priceBefore)
  fs.writeFileSync(path.join(CWD.shop, 'src', 'components', 'CartList.tsx'), "export function CartList({ items }: Props) {\n  return <ul>{items.map((item) => <li key={item.id}>{item.title}</li>)}</ul>\n}\n")
  const git = (...args) => execFileSync('git', args, { cwd: CWD.shop, stdio: 'ignore' })
  try {
    git('init')
    git('config', 'user.name', 'Demo User')
    git('config', 'user.email', 'demo@example.com')
    git('config', 'core.autocrlf', 'false')
    git('add', '.')
    git('commit', '-m', 'chore: initial demo project')
    // pending changes after the commit
    fs.writeFileSync(path.join(CWD.shop, 'src', 'utils', 'price.ts'), [
      "export function formatPrice(product: Product, vipLevel: number) {",
      "  const sale = calcPromo(product.price)",
      "  const member = calcMember(sale, vipLevel)",
      "  return {",
      "    base: product.price,",
      "    sale,",
      "    finalPrice: member,",
      "    memberPrice: vipLevel > 0 ? member : undefined",
      "  }",
      "}",
      ''
    ].join('\n'))
    fs.appendFileSync(path.join(CWD.shop, 'README.md'), '\n## 价格计算说明\n\n促销价与会员价的计算顺序见 `src/utils/price.ts`。\n')
    fs.writeFileSync(path.join(CWD.shop, 'src', 'components', 'CouponBadge.tsx'), "export function CouponBadge({ text }: { text: string }) {\n  return <span className=\"coupon-badge\">{text}</span>\n}\n")
  } catch (error) {
    console.warn('git fixture skipped:', error.message)
  }
  fs.writeFileSync(path.join(CWD.api, 'README.md'), '# node-api\n\n演示用订单与用户接口服务。\n')
  fs.writeFileSync(path.join(CWD.report, 'README.md'), '# data-report\n\n演示用销售数据报表脚本。\n')

  // --- Claude transcripts ---
  writeSession('shop-web', S.detail, [
    userRec(S.detail, CWD.shop, 'u-ask', '帮我排查商品详情页的价格显示问题：促销价和原价顺序反了，会员价偶尔不显示。相关代码在 src/pages/ProductDetail.tsx 和 src/utils/price.ts。', 2.2),
    assistantRec(S.detail, CWD.shop, 'a-read', [
      { type: 'text', text: '我先读取价格格式化逻辑和商品详情页组件，确认渲染顺序。' },
      { type: 'tool_use', id: 'tu-read', name: 'Read', input: { file_path: path.join(CWD.shop, 'src', 'pages', 'ProductDetail.tsx') } }
    ], 2.15),
    toolResultRec(S.detail, CWD.shop, 'tr-read', 'tu-read', [
      '     1  export function ProductDetail({ product, vipLevel }: Props) {',
      '     2    const price = formatPrice(product, vipLevel)',
      '     3    return (',
      '     4      <section>',
      '     5        <h1>{product.name}</h1>',
      '     6        <PriceTag sale={price.sale} member={price.memberPrice} />',
      '     7      </section>',
      '     8    )',
      '     9  }'
    ].join('\n'), 2.14),
    assistantRec(S.detail, CWD.shop, 'a-edit', [
      { type: 'text', text: '问题定位到了：会员折扣和促销价的套用顺序写反了，而且旧代码没有返回 `memberPrice` 字段，导致会员价渲染成空。我会调整 `formatPrice` 并补上 `memberPrice`。' },
      {
        type: 'tool_use', id: 'tu-edit', name: 'Edit', input: {
          file_path: path.join(CWD.shop, 'src', 'utils', 'price.ts'),
          old_string: 'const finalPrice = calcMember(sale, vipLevel)\nreturn { base: product.price, sale, finalPrice }',
          new_string: 'const member = calcMember(sale, vipLevel)\nreturn { base: product.price, sale, finalPrice: member, memberPrice: vipLevel > 0 ? member : undefined }'
        }
      }
    ], 2.08),
    toolResultRec(S.detail, CWD.shop, 'tr-edit', 'tu-edit', `The file ${path.join(CWD.shop, 'src', 'utils', 'price.ts')} has been updated successfully.`, 2.07),
    assistantRec(S.detail, CWD.shop, 'a-test', [
      { type: 'text', text: '价格计算顺序已修正。接下来运行商品详情页相关测试确认没有回归。' },
      { type: 'tool_use', id: 'tu-bash', name: 'Bash', input: { command: 'npm test -- ProductDetail', description: '运行商品详情页测试' } }
    ], 2.02),
    toolResultRec(S.detail, CWD.shop, 'tr-bash', 'tu-bash', ' Test Files  1 passed (1)\n      Tests  8 passed (8)\n   Duration  1.24s', 2.0),
    assistantRec(S.detail, CWD.shop, 'a-final', [
      { type: 'text', text: '已修复并验证：\n\n- `sale` 先计算促销价，再在其基础上计算会员价，顺序不再颠倒。\n- 返回 `memberPrice` 字段，仅在有会员等级时渲染，普通用户不再显示错误的会员价。\n- `npm test -- ProductDetail` 8/8 通过。\n\n如果还需要，我可以再补一条针对会员价计算的单元测试。' }
    ], 1.95)
  ])

  writeSession('shop-web', S.cart, [
    userRec(S.cart, CWD.shop, 'u-cart', '购物车页的优惠券校验要同时考虑门槛金额和适用商品，帮我改一下。', 0.8),
    assistantRec(S.cart, CWD.shop, 'a-cart', [{ type: 'text', text: '好的，我会在 `CartList` 中新增优惠券校验逻辑，并补充价格汇总的展示。' }], 0.75)
  ])
  writeSession('shop-web', S.orders, [
    userRec(S.orders, CWD.shop, 'u-orders', '订单列表数据多了以后首屏很卡，帮我重构一下分页组件。', 6),
    assistantRec(S.orders, CWD.shop, 'a-orders', [{ type: 'text', text: '可以把请求聚合和分页状态拆到独立的 hook 中，并给列表行加虚拟滚动。' }], 5.9)
  ])
  writeSession('shop-web', S.pay, [
    userRec(S.pay, CWD.shop, 'u-pay', '接入支付宝沙箱支付，先在本地跑通下单和回调。', 52),
    assistantRec(S.pay, CWD.shop, 'a-pay', [{ type: 'text', text: '我会新增支付适配层，在沙箱环境下使用测试网关并补充回调验签。' }], 51.8)
  ])

  writeSession('node-api', S.rateLimit, [
    userRec(S.rateLimit, CWD.api, 'u-rate', '用户注册接口需要加限流，同一 IP 一分钟最多 5 次请求。', 3),
    assistantRec(S.rateLimit, CWD.api, 'a-rate', [{ type: 'text', text: '可以在注册路由前加中间件，使用滑动窗口计数并返回 429 和 Retry-After。' }], 2.9)
  ])
  writeSession('node-api', S.csv, [
    userRec(S.csv, CWD.api, 'u-csv', '订单导出 CSV 的测试还缺字段转义和空值场景，帮我补齐。', 26),
    assistantRec(S.csv, CWD.api, 'a-csv', [{ type: 'text', text: '已补充特殊字符转义、空值以及大订单量分页导出的测试用例。' }], 25.8)
  ])
  writeSession('data-report', S.report, [
    userRec(S.report, CWD.report, 'u-report', '生成 11 月销售数据日报，按渠道汇总销售额和订单量。', 7),
    assistantRec(S.report, CWD.report, 'a-report', [{ type: 'text', text: '日报脚本已生成，输出 `reports/2026-11-daily.csv`，包含渠道、销售额、订单量和环比。' }], 6.9)
  ])

  // --- app config ---
  const settings = {
    minimizeToTray: true,
    desktopNotifications: false,
    awayMode: false,
    terminalCopyOnSelect: true,
    terminalRightClickPaste: true,
    theme: 'light',
    defaultPermissionMode: 'follow',
    terminalFontSize: 13,
    sessionClickAction: 'record',
    localApiEnabled: false,
    backgroundImage: '',
    backgroundBlur: 0,
    backgroundDim: 30,
    terminalOpacity: 100,
    claudeEnv: {},
    hermesHome: HERMES_HOME
  }
  fs.writeFileSync(path.join(CONFIG_DIR, 'config.json'), JSON.stringify({
    version: 1,
    favorites: [S.pay],
    titles: {
      [S.detail]: '修复商品详情页价格显示异常',
      [S.cart]: '购物车优惠券校验与金额展示',
      [S.orders]: '订单列表分页组件重构',
      [S.pay]: '接入支付宝沙箱支付',
      [S.rateLimit]: '用户注册接口限流',
      [S.csv]: '订单导出 CSV 单测补充',
      [S.report]: '11 月销售数据日报'
    },
    settings
  }, null, 2))

  // --- scheduled tasks fixture ---
  const tasks = [
    {
      id: 'task-risk-daily', name: '每日代码风险巡检', enabled: true,
      projectPath: CWD.shop, type: 'claude',
      prompt: '检查最近提交的代码，列出潜在风险并给出修复建议。',
      permissionMode: 'auto', timeoutMinutes: 60, retryMinutes: 5, maxRetries: 2,
      autoApprove: true, autoAnswerLimit: 3, sessionMode: 'new',
      schedule: { kind: 'daily', time: '09:30' },
      createdAt: now - 7 * 24 * 3600_000, updatedAt: now - 3600_000, nextRun: now + 14 * 3600_000,
      lastRun: {
        id: 'run-risk-1', startedAt: now - 8 * 3600_000, endedAt: now - 8 * 3600_000 + 92_000,
        status: 'success', exitCode: 0, logPath: 'log-risk-1.log',
        outputTail: '已检查 12 个文件，发现 2 处潜在空值风险，已写入巡检报告。'
      },
      runs: []
    },
    {
      id: 'task-report-daily', name: '销售日报汇总', enabled: true,
      projectPath: CWD.report, type: 'command',
      command: 'node scripts/daily-report.js', timeoutMinutes: 30, retryMinutes: 5, maxRetries: 1,
      schedule: { kind: 'daily', time: '18:00' },
      createdAt: now - 14 * 24 * 3600_000, updatedAt: now - 2 * 3600_000, nextRun: now + 3600_000,
      lastRun: {
        id: 'run-report-1', startedAt: now - 23 * 3600_000, endedAt: now - 23 * 3600_000 + 14_000,
        status: 'success', exitCode: 0, logPath: 'log-report-1.log',
        outputTail: 'report generated: reports/2026-11-daily.csv (8 channels)'
      },
      runs: []
    },
    {
      id: 'task-ticket', name: '客户工单巡检', enabled: true,
      projectPath: CWD.api, type: 'claude',
      prompt: '检查待处理工单，发现需要升级的工单时询问我。',
      permissionMode: 'auto', timeoutMinutes: 60, retryMinutes: 5, maxRetries: 2,
      autoApprove: true, autoAnswerLimit: 3, feishuDecision: true,
      feishuTag: '生产巡检', feishuColor: 'orange', sessionMode: 'new',
      schedule: { kind: 'interval', minutes: 120 },
      createdAt: now - 3 * 24 * 3600_000, updatedAt: now - 600_000, nextRun: now + 90 * 60_000,
      pendingAsk: {
        runId: 'run-ticket-2', sessionId: S.rateLimit,
        title: '是否升级该工单优先级？',
        text: '工单 #2048 已等待超过 4 小时，客户为 VIP，建议升级为高优先级。',
        options: ['升级为高优先级（推荐）', '保持当前优先级'],
        askedAt: now - 420_000
      },
      lastRun: {
        id: 'run-ticket-2', startedAt: now - 500_000, endedAt: now - 430_000,
        status: 'success', exitCode: 0, logPath: 'log-ticket-2.log', sessionId: S.rateLimit,
        outputTail: '发现 1 个超时工单，已生成待确认问题。'
      },
      runs: []
    }
  ]
  fs.writeFileSync(path.join(CONFIG_DIR, 'scheduled-tasks.json'), JSON.stringify({ version: 1, tasks }, null, 2))

  // --- Hermes state.db ---
  const { DatabaseSync } = require('node:sqlite')
  const hermesDb = new DatabaseSync(path.join(HERMES_HOME, 'state.db'))
  hermesDb.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, started_at REAL, message_count INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
  `)
  const insertSession = hermesDb.prepare('INSERT INTO sessions (id, title, cwd, started_at, message_count) VALUES (?, ?, ?, ?, ?)')
  const insertMessage = hermesDb.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)')
  const hs = [
    ['20261218_093512_a1b2c3', '整理本周发布清单', CWD.shop, sec(1.2), 6, '帮我整理本周的发布清单，并标注需要回归的功能。'],
    ['20261217_154020_d4e5f6', null, CWD.api, sec(26), 4, '分析近 7 天接口慢查询日志并给出优化建议。'],
    ['20261216_110233_7a8b9c', '生成需求评审会议纪要', CWD.report, sec(50), 8, '根据会议记录生成需求评审纪要，列出待确认问题。']
  ]
  for (const [id, title, cwd, startedAt, count, preview] of hs) {
    insertSession.run(id, title, cwd, startedAt, count)
    insertMessage.run(id, 'user', preview, startedAt)
  }
  hermesDb.close()
}

function setupEnv() {
  prepareWorkspace()
  process.env.AGENT_SESSION_DESK_ROOT = PROJECTS_ROOT
  process.env.AGENT_SESSION_DESK_USER_DATA = CONFIG_DIR
  process.env.CSM_TERMINAL_RENDERER = 'dom'
}

setupEnv()

require('../out/main/index.js')

let win = null
const js = (code) => win.webContents.executeJavaScript(code, true)

async function waitFor(predicate, label, timeout = 10000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try {
      if (await predicate()) return
    } catch { /* retry */ }
    await delay(80)
  }
  throw new Error(`Timed out: ${label}`)
}

async function shot(name) {
  await delay(260)
  await js(`document.activeElement instanceof HTMLElement && document.activeElement.blur()`).catch(() => undefined)
  await delay(60)
  const image = await win.webContents.capturePage()
  const png = image.toPNG()
  fs.writeFileSync(path.join(OUT_DIR, name), png)
  const size = image.getSize()
  console.log(`captured ${name} (${size.width}x${size.height})`)
}

async function clickSelector(selector, label) {
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true })()`)
  if (!ok) throw new Error(`Missing click target: ${label} (${selector})`)
  await delay(120)
}

async function clickText(selector, text, label = text) {
  const ok = await js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim().includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true })()`)
  if (!ok) throw new Error(`Missing text target: ${label} (${selector})`)
  await delay(120)
}

const TERMINAL_SCREEN = [
  '\x1b[2J\x1b[H',
  '\x1b[1;38;5;208m ✻ Claude Code \x1b[0m\x1b[2m — E:\\demo-workspace\\shop-web\x1b[0m\r\n',
  '\r\n',
  '\x1b[1m\x1b[38;5;208m❯\x1b[0m 帮我修复商品详情页的价格显示问题\r\n',
  '\r\n',
  '\x1b[2m●\x1b[0m 我先读取价格格式化逻辑和商品详情页组件，确认渲染顺序。\r\n',
  '\x1b[2m  ⎿  Read src/pages/ProductDetail.tsx\x1b[0m\r\n',
  '\x1b[2m  ⎿  Read src/utils/price.ts\x1b[0m\r\n',
  '\r\n',
  '\x1b[2m●\x1b[0m 已调整价格计算顺序：先计算促销价，再计算会员价，并返回 memberPrice。\r\n',
  '\x1b[2m  ⎿  Edit src/utils/price.ts (+6 -3)\x1b[0m\r\n',
  '\x1b[2m  ⎿  Bash npm test -- ProductDetail (8 passed)\x1b[0m\r\n',
  '\r\n',
  '\x1b[1m已修复并验证：\x1b[0m\r\n',
  '  - sale 先计算促销价，再计算会员价，顺序不再颠倒\r\n',
  '  - 会员价改为 memberPrice 字段，仅在有会员等级时渲染\r\n',
  '  - npm test -- ProductDetail 8/8 通过\r\n',
  '\r\n',
  '\x1b[2m──────────────────────────────────────────────────────────────\x1b[0m\r\n',
  '\x1b[38;5;39m❯\x1b[0m \x1b[2m输入消息… (Shift+Enter 换行，/ 查看命令)\x1b[0m\r\n'
].join('')

let demoTerminal = null
let lastPtyId = ''

function installTerminalMock() {
  ipcMain.removeHandler('terminal:start')
  ipcMain.handle('terminal:start', (_event, options) => {
    const ptyId = `demo-pty-${Date.now()}`
    lastPtyId = ptyId
    demoTerminal = { ptyId, options }
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      win.webContents.send('terminal:data', { ptyId, data: TERMINAL_SCREEN })
      const sessionId = options?.sessionId ?? options?.newSessionId
      if (sessionId) {
        win.webContents.send('terminal:activity', { ptyId, sessionId, activity: 'idle' })
      }
    }, 240)
    return { ok: true, ptyId, cwd: options?.cwd }
  })
  for (const channel of ['terminal:write', 'terminal:resize', 'terminal:stop']) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, () => undefined)
  }
}

async function run() {
  await waitFor(() => BrowserWindow.getAllWindows().length === 1, 'window creation')
  win = BrowserWindow.getAllWindows()[0]
  win.setContentSize(1360, 860)
  win.show()
  win.focus()
  await delay(600)

  await waitFor(() => js(`Boolean(document.querySelector('[data-project-key="shop-web"]'))`), 'projects scanned')
  installTerminalMock()

  // 01 overview: expanded project + rich session detail
  await clickSelector('[data-project-key="shop-web"] .rail-project-main', 'expand shop-web')
  await waitFor(() => js(`Boolean(document.querySelector('.rail-project-sessions .session-row'))`), 'project sessions')
  await js(`(() => { const rows = [...document.querySelectorAll('.rail-project-sessions .session-row')]; const row = rows.find((r) => r.textContent.includes('修复商品详情页价格显示异常')); row?.click(); })()`)
  await waitFor(() => js(`Boolean(document.querySelector('.detail-pane .message'))`), 'session detail')
  await js(`document.querySelectorAll('.tool-group').forEach((d) => { d.open = true })`)
  await delay(250)
  await shot('01-main-overview.png')

  // 02 record + expanded tool calls
  await js(`(() => { const el = document.querySelector('.message-stream'); if (el) el.scrollTop = 150 })()`)
  await delay(200)
  await shot('02-session-record-tools.png')
  await js(`(() => { const el = document.querySelector('.message-stream'); if (el) el.scrollTop = 0 })()`)

  // 03 search results
  await js(`(() => { const input = document.querySelector('.search-box input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, '价格'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await waitFor(() => js(`document.querySelectorAll('.search-hit').length > 0`), 'search results')
  await delay(300)
  await shot('03-search-results.png')
  await js(`document.querySelector('.search-clear')?.click()`)
  await waitFor(() => js(`!document.querySelector('.search-hit')`), 'search cleared')
  await delay(200)

  // 04 new conversation dialog
  await clickSelector('[data-project-key="shop-web"] .rail-project-chat', 'project new chat')
  await waitFor(() => js(`Boolean(document.querySelector('.terminal-start-dialog'))`), 'start dialog')
  await shot('04-new-conversation-dialog.png')
  await clickText('.terminal-start-dialog button', '取消')
  await waitFor(() => js(`!document.querySelector('.terminal-start-dialog')`), 'start dialog closed')

  // 05 embedded terminal via 在应用内对话 (resume selected session, mocked PTY output)
  await clickText('.detail-actions button', '在应用内对话')
  await waitFor(() => js(`Boolean(document.querySelector('.terminal-start-dialog'))`), 'resume dialog')
  await clickText('.terminal-start-dialog button', '开始对话')
  await waitFor(() => js(`Boolean(document.querySelector('.terminal-tab-view.active'))`), 'terminal tab')
  await waitFor(() => js(`document.querySelector('.terminal-tab-view.active')?.textContent.includes('已修复并验证')`), 'terminal output rendered')
  await waitFor(() => js(`document.querySelector('.terminal-tab-view.active .terminal-status')?.textContent.includes('等待输入')`), 'terminal idle status')
  await shot('05-embedded-terminal.png')

  // 06 terminal Claude feature menu
  await clickSelector('.terminal-tab-view.active button[title="Claude 功能：回退 / Skill / MCP"]', 'claude menu')
  await waitFor(() => js(`Boolean(document.querySelector('.terminal-tab-view.active .menu'))`), 'claude menu open')
  await shot('06-terminal-claude-menu.png')
  await clickSelector('.terminal-tab-view.active button[title="Claude 功能：回退 / Skill / MCP"]', 'claude menu close')
  await delay(150)

  // 07 command palette
  await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true, bubbles: true }))`)
  await waitFor(() => js(`Boolean(document.querySelector('.command-palette'))`), 'command palette')
  await shot('07-command-palette.png')
  await js(`document.querySelector('.palette-overlay')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`)
  await waitFor(() => js(`!document.querySelector('.command-palette')`), 'palette closed')

  // 08 project context menu
  await js(`(() => { const el = document.querySelector('[data-project-key="shop-web"]'); const rect = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 120, clientY: rect.top + 12 })); })()`)
  await waitFor(() => js(`Boolean(document.querySelector('.context-menu'))`), 'context menu')
  await shot('08-project-context-menu.png')
  await clickText('.context-menu button', '查看 Git 变更')

  // 09 git panel
  await waitFor(() => js(`Boolean(document.querySelector('.git-panel'))`), 'git panel')
  await waitFor(() => js(`document.querySelectorAll('.git-file-row').length > 0`), 'git files')
  await delay(400)
  await js(`document.querySelector('.git-file-main')?.click()`)
  await waitFor(() => js(`Boolean(document.querySelector('.git-diff'))`), 'git diff')
  await delay(200)
  await shot('09-git-panel.png')
  await clickSelector('.git-panel button[title="关闭"]', 'close git panel')
  await waitFor(() => js(`!document.querySelector('.git-panel')`), 'git panel closed')

  // 10 scheduled tasks
  await clickText('.rail-item', '定时任务')
  await waitFor(() => js(`Boolean(document.querySelector('.scheduled-dialog'))`), 'scheduled dialog')
  await waitFor(() => js(`document.querySelectorAll('.scheduled-list > *').length > 0`), 'scheduled tasks loaded')
  await delay(300)
  await shot('10-scheduled-tasks.png')

  // 11 scheduled task form
  await clickText('.scheduled-dialog button', '新建任务')
  await waitFor(() => js(`Boolean(document.querySelector('.scheduled-form'))`), 'scheduled form')
  await delay(200)
  await shot('11-scheduled-task-form.png')
  await clickSelector('.scheduled-dialog button[title="关闭"]', 'close scheduled dialog')
  await waitFor(() => js(`!document.querySelector('.scheduled-dialog')`), 'scheduled dialog closed')

  // 12-17 settings tabs
  await clickSelector('button[title="设置"]', 'open settings')
  await waitFor(() => js(`Boolean(document.querySelector('.settings-dialog'))`), 'settings dialog')
  await delay(250)
  await shot('12-settings-general.png')
  await clickText('.settings-nav-item', '外观')
  await js(`document.querySelector('.settings-body').scrollTop = 0`)
  await shot('13-settings-appearance.png')
  await clickText('.settings-nav-item', '终端')
  await js(`document.querySelector('.settings-body').scrollTop = 0`)
  await shot('14-settings-terminal.png')
  await clickText('.settings-nav-item', '集成')
  await delay(550)
  await js(`document.querySelector('.settings-body').scrollTop = 0`)
  await shot('15-settings-integrations.png')
  await js(`document.querySelector('.settings-body').scrollTop = 360`)
  await delay(200)
  await shot('16-settings-integrations-localapi.png')
  await clickText('.settings-nav-item', 'Claude')
  await delay(500)
  await js(`document.querySelector('.settings-body').scrollTop = 0`)
  await delay(200)
  await shot('17-settings-claude.png')
  await js(`document.querySelector('.settings-body').scrollTop = 330`)
  await delay(200)
  await shot('18-settings-claude-storage.png')
  await clickSelector('.settings-close', 'close settings')
  await waitFor(() => js(`!document.querySelector('.settings-dialog')`), 'settings closed')

  // 19 hermes view
  await clickSelector('.agent-pill.hermes', 'switch to hermes')
  await delay(350)
  await waitFor(() => js(`Boolean(document.querySelector('.rail-section-toggle'))`), 'hermes rail')
  await js(`document.querySelector('.rail-section-toggle')?.click()`)
  await waitFor(() => js(`document.querySelectorAll('.hermes-session-row').length > 0`), 'hermes sessions')
  await delay(200)
  await shot('19-hermes-view.png')
  await clickSelector('.hermes-session-row', 'hermes resume dialog')
  await waitFor(() => js(`Boolean(document.querySelector('.terminal-start-dialog'))`), 'hermes start dialog')
  await shot('20-hermes-resume-dialog.png')
  await clickText('.terminal-start-dialog button', '取消')
  await waitFor(() => js(`!document.querySelector('.terminal-start-dialog')`), 'hermes dialog closed')
  await clickSelector('.agent-pill.claude', 'switch back to claude')
  await delay(250)

  // 21 activity sessions list
  await js(`window.api.updateSettings({ loadActiveSessions: true })`)
  await js(`window.api.refresh()`)
  win.webContents.send('data:changed')
  await delay(300)
  await waitFor(() => js(`[...document.querySelectorAll('.rail-item')].some((el) => el.textContent.includes('活动会话'))`), 'activity item')
  await clickText('.rail-item', '活动会话')
  await waitFor(() => js(`Boolean(document.querySelector('.embedded-sessions .session-row'))`), 'activity session list')
  await shot('21-activity-sessions.png')

  // 22 inbox panel with approval / ask / task fixtures
  ipcMain.removeHandler('inbox:list')
  ipcMain.handle('inbox:list', () => [
    {
      kind: 'approval', id: 'demo-approval-1', ptyId: lastPtyId || 'demo-pty',
      sessionId: S.detail, title: '修复商品详情页价格显示异常', toolName: 'Bash',
      toolInput: JSON.stringify({ command: 'npm test -- ProductDetail', description: '运行商品详情页测试' }, null, 2),
      cwd: CWD.shop, createdAt: Date.now() - 30_000, expiresAt: Date.now() + 55 * 60_000
    },
    {
      kind: 'ask', id: 'task-ticket:run-ticket-2', taskId: 'task-ticket', taskName: '客户工单巡检',
      projectPath: CWD.api, runId: 'run-ticket-2', title: '是否升级该工单优先级？',
      text: '工单 #2048 已等待超过 4 小时，客户为 VIP，建议升级为高优先级。',
      options: ['升级为高优先级（推荐）', '保持当前优先级'],
      askedAt: Date.now() - 420_000, sessionId: S.rateLimit
    },
    {
      kind: 'task', id: 'run-risk-1', taskId: 'task-risk-daily', taskName: '每日代码风险巡检',
      projectPath: CWD.shop, runId: 'run-risk-1', status: 'success', endedAt: Date.now() - 8 * 3600_000,
      outputTail: '已检查 12 个文件，发现 2 处潜在空值风险，已写入巡检报告。'
    }
  ])
  win.webContents.send('approvals:changed', [])
  await waitFor(() => js(`document.querySelector('.approval-chip:not(.away-toggle)')?.textContent.includes('待处理 3')`), 'inbox chip')
  await clickSelector('.approval-chip:not(.away-toggle)', 'open inbox')
  await waitFor(() => js(`Boolean(document.querySelector('.approval-panel'))`), 'inbox panel')
  await waitFor(() => js(`document.querySelectorAll('.approval-card').length === 3`), 'inbox items')
  await delay(300)
  await shot('22-inbox-panel.png')
  await clickSelector('.approval-panel button[title="关闭"]', 'close inbox')

  console.log('DONE')
}

app.whenReady().then(async () => {
  try {
    await run()
    app.exit(0)
  } catch (error) {
    console.error('CAPTURE_FAILED', error && error.stack ? error.stack : error)
    app.exit(1)
  }
})