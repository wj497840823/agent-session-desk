// electron-builder afterPack hook:
// 1. 确保 node-pty 的 spawn-helper 在打包产物中有可执行权限（macOS/Linux 必需，
//    否则 pty.spawn 报 posix_spawnp failed）。
// 2. 对未签名的 .app 做 ad-hoc 签名（Apple Silicon 强制要求至少 ad-hoc 签名才能运行）。
const { existsSync, chmodSync } = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')

exports.default = async function afterPack(context) {
  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = join(context.appOutDir, appName)
  if (context.electronPlatformName !== 'darwin' || !existsSync(appPath)) return

  // 1. spawn-helper 权限
  const archDirs = ['darwin-arm64', 'darwin-x64', 'darwin']
  for (const dir of archDirs) {
    const helper = join(
      appPath,
      'Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds',
      dir,
      'spawn-helper'
    )
    if (existsSync(helper)) {
      chmodSync(helper, 0o755)
      console.log(`  • chmod +x ${dir}/spawn-helper`)
    }
  }

  // 2. ad-hoc 签名（identity=null 时 electron-builder 不签名，arm64 必须补）
  try {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
      stdio: 'inherit'
    })
    console.log('  • ad-hoc codesign done')
  } catch (error) {
    console.warn('  • ad-hoc codesign failed:', error.message)
  }
}
