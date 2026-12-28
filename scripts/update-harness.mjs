import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, inspectArchive, installed, publishArchive } from './harness-package.mjs'
import { installUpdate, previousArchive } from './harness-install.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const app = '/Applications/DeepSeek Harness.app'
const cli = join(app, 'Contents/Resources/runtime/cli/bin/dsh')
const profile = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles/desktop')

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').slice(-1200).trim()
    throw new Error(command + ' failed. ' + detail)
  }
  return result.stdout?.trim()
}

function syncMain() {
  const git = (...args) => run('git', args, { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('仓库有未提交改动或不在 main 分支。请先处理，或用 --local 更新当前代码。')
  }
  const remote = git('remote', 'get-url', 'origin')
  if (!/^(https:\/\/github\.com\/|git@github\.com:)danjuan\/openreel-dsh(\.git)?$/.test(remote)) {
    throw new Error('请核对 origin 仓库地址，或用 --local 更新当前代码。')
  }
  console.log('正在检查 GitHub 私有仓库的 main 分支…')
  const useGh = remote.startsWith('https:') && spawnSync('gh', ['auth', 'status', '--hostname', 'github.com'],
    { stdio: 'ignore' }).status === 0
  git(...(useGh ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : []),
    'fetch', '--no-tags', 'origin', 'refs/heads/main')
  const target = git('rev-parse', 'FETCH_HEAD')
  if (target === git('rev-parse', 'HEAD')) return false
  git('merge-base', '--is-ancestor', 'HEAD', target)
  git('merge', '--ff-only', target)
  return true
}

function ensureDependencies() {
  const editor = join(root, 'editor')
  const lock = join(editor, 'node_modules/.pnpm/lock.yaml')
  if (!existsSync(lock) || !readFileSync(lock).equals(readFileSync(join(editor, 'pnpm-lock.yaml'))) ||
      !existsSync(join(editor, 'apps/web/node_modules/vite/package.json')) ||
      !existsSync(join(editor, 'node_modules/yaml/package.json'))) {
    console.log('正在按锁文件准备编辑器依赖…')
    const hasCorepack = spawnSync('corepack', ['--version'], { stdio: 'ignore' }).status === 0
    run(hasCorepack ? 'corepack' : 'pnpm', [
      ...(hasCorepack ? ['pnpm'] : []), 'install', '--frozen-lockfile', '--ignore-scripts',
    ], { cwd: editor })
  }
}

function build(temp) {
  console.log('正在执行类型检查、插件和编辑器测试及构建…')
  run('npm', ['run', 'check'])
  const stage = join(temp, 'package')
  run(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, OPENREEL_BUILD_DIR: stage } })
  const built = describe(stage)
  for (const file of ['client.js', 'host.js']) run(process.execPath, ['--check', join(stage, file)])
  const [packed] = JSON.parse(run('npm', ['pack', '--json', '--offline', '--ignore-scripts',
    '--cache', join(temp, 'cache'), '--pack-destination', temp], { cwd: stage }))
  const candidate = inspectArchive(join(temp, packed.filename))
  if (candidate.tree !== built.tree) throw new Error('Packed plugin does not match the build.')
  return candidate
}

function running() {
  const result = spawnSync('/usr/bin/pgrep', ['-f', '^/Applications/DeepSeek Harness[.]app/Contents/MacOS/DeepSeek Harness( |$)'])
  if (result.status === 1) return false
  if (result.status === 0) return true
  throw new Error('无法确认 Harness 的运行状态，已停止更新。')
}

function assertStopped() {
  if (running()) throw new Error('Harness 尚未完全退出，已停止更新。')
}

async function quitDesktop() {
  if (!process.stdin.isTTY) throw new Error('请先保存草稿并正常退出 Harness，再执行更新。')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  let answer
  const abort = new AbortController()
  terminal.once('SIGINT', () => abort.abort())
  try {
    answer = await terminal.question('请先保存全部草稿并等待任务结束。准备好后按回车正常重启 Harness，输入 q 取消更新。', { signal: abort.signal })
  } finally {
    terminal.close()
  }
  if (typeof answer !== 'string' || answer.trim()) throw new Error('更新已取消。')
  if (running()) run('/usr/bin/osascript', ['-e', 'tell application id "com.deepseek.dsh" to quit'], { timeout: 45000 })
  for (let i = 0; i < 60 && running(); i++) await delay(500)
  assertStopped()
}

async function main() {
  const [option, ...extra] = process.argv.slice(2)
  if (extra.length || ![undefined, '--local', '--check', '--rollback'].includes(option)) {
    throw new Error('Usage: npm run update:harness [-- --local | --check | --rollback]')
  }
  if (process.platform !== 'darwin' || !existsSync(cli)) throw new Error('找不到 macOS 版 DeepSeek Harness。')
  if (!option && syncMain()) {
    // Re-enter after a fast-forward so updater fixes ship with the new build.
    run(process.execPath, ['scripts/update-harness.mjs', '--local'], { stdio: 'inherit' })
    return
  }
  if (option !== '--rollback') ensureDependencies()
  else if (!existsSync(join(root, 'editor/node_modules/yaml/package.json'))) {
    throw new Error('回滚需要本地锁文件解析器，请先在 editor 目录按锁文件安装依赖。')
  }
  const current = installed(profile).archive
  const temp = mkdtempSync(join(tmpdir(), 'openreel-build-'))
  let restart = false
  try {
    const rollback = option === '--rollback'
    const candidate = rollback ? previousArchive(profile) : build(temp)
    console.log('当前版本 ' + current.version + '，目标版本 ' + candidate.version + '。')
    if (current.tree === candidate.tree) {
      console.log('插件内容一致，无需更新或重启。')
      return
    }
    if (option === '--check') {
      console.log('本地构建与已安装版本不同。检查完成，未改动 Harness。')
      return
    }
    const archive = rollback ? candidate.file : publishArchive(profile, candidate)
    const result = await installUpdate({
      profile, cli, archive, rollback, assertStopped,
      async prepare() {
        if (running()) {
          await quitDesktop()
          restart = true
        }
      },
    })
    console.log('OpenReel ' + result.version + ' 安装校验通过。已保留原会话、草稿和素材。')
  } finally {
    rmSync(temp, { recursive: true, force: true })
    if (restart && !existsSync(join(profile, '.openreel-update')) && !running()) run('/usr/bin/open', [app])
  }
}

main().catch(error => {
  console.error('OpenReel 更新未完成。' + error.message)
  process.exitCode = 1
})
