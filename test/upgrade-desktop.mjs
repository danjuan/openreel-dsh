// node test/upgrade-desktop.mjs <dist-dir>
// Exercise the macOS Desktop package manager without launching a GUI or using a user profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { installUpdate } from '../scripts/harness-install.mjs'

if (process.argv.length !== 3) throw new Error('Usage: node test/upgrade-desktop.mjs <dist-dir>')
const cli = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const name = 'dsh-plugin-openreel'
const dist = resolve(process.argv[2])
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const manifest = await json(join(dist, 'package.json'))
assert.equal(manifest.name, name)
const home = await realpath(await mkdtemp(join(tmpdir(), 'openreel desktop test ')))
// Pass only the allowlist to npm, Desktop and the updater, including its rollback CLI.
const env = { HOME: home, DSH_HOME: join(home, '.dsh'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }
const profile = join(env.DSH_HOME, 'profiles', 'desktop')
const pkg = join(profile, 'package.json')
const archives = join(profile, 'plugin-archives')
const installed = join(profile, 'node_modules', name)
const patch = join(profile, 'cordis.patch.yml')
const options = { profile, cli, env }
const bundles = ['@deepseek-ai/dsh-base', name, '@deepseek-ai/dsh-web']
const desktop = (...args) => execFileSync(cli, [
  'plugin', '--profile', 'desktop', ...args, '--offline', '--ignore-scripts',
], { cwd: home, env, stdio: 'pipe' })

// Each build has a distinct payload even when the manifest version is unchanged.
async function pack(version, build) {
  const stage = join(home, 'temporary dist')
  await cp(dist, stage, { recursive: true, dereference: true })
  await writeFile(join(stage, 'package.json'), JSON.stringify({ ...manifest, version }))
  for (const file of ['host.js', 'client.js']) {
    await writeFile(join(stage, file), '\n// Test build ' + build + '\n', { flag: 'a' })
  }
  const [result] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--cache', join(home, 'npm cache'),
  ], { cwd: stage, env, encoding: 'utf8' }))
  const tarball = join(stage, result.filename)
  const digest = await hash(tarball)
  const archive = join(archives, name + '-' + version + '-' + digest.slice(0, 16) + '.tgz')
  await rename(tarball, archive)
  const host = await hash(join(stage, 'host.js'))
  const client = await hash(join(stage, 'client.js'))
  // Neither installation nor recovery should need this development directory.
  await rm(stage, { recursive: true })
  return { version, archive, digest, host, client }
}

async function check(build, selection = bundles) {
  const snapshot = await json(pkg)
  assert.deepEqual(snapshot.dsh.profile.bundles, selection)
  assert.equal(await readFile(patch, 'utf8'), '# Keep desktop settings\n')
  const spec = snapshot.dependencies[name]
  assert.ok(spec.startsWith('file:'))
  assert.equal(resolve(profile, spec.slice(5)), build.archive)
  assert.equal(await hash(build.archive), build.digest)
  assert.equal(await realpath(installed), installed, 'Expected a hoisted copy inside the test profile')
  const metadata = await json(join(installed, 'package.json'))
  assert.equal(metadata.name, name)
  assert.equal(metadata.version, build.version)
  assert.equal(await hash(join(installed, 'host.js')), build.host)
  assert.equal(await hash(join(installed, 'client.js')), build.client)
}

try {
  await mkdir(archives, { recursive: true })
  await writeFile(pkg, JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
  }))
  await writeFile(join(profile, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\n')
  await writeFile(patch, '# Keep desktop settings\n')
  const original = await pack('0.1.0', 'original')
  desktop('add', original.archive)
  await check(original, [name])
  const settings = await json(pkg)
  settings.dsh.profile.bundles = bundles
  await writeFile(pkg, JSON.stringify(settings))

  const rebuilt = await pack('0.1.0', 'rebuilt')
  assert.equal((await installUpdate({ ...options, archive: rebuilt.archive })).changed, true)
  await check(rebuilt)
  const newer = await pack('0.1.1', 'upgrade')
  assert.equal((await installUpdate({ ...options, archive: newer.archive })).changed, true)
  await check(newer)
  assert.equal((await installUpdate({ ...options, archive: newer.archive })).changed, false)
  await check(newer)

  // Reconstruct a missing installation using only the saved profile and local archives.
  await rm(join(profile, 'node_modules'), { recursive: true })
  desktop('install', '--frozen-lockfile')
  await check(newer)
  // Losing the previous archive must not replace a working installation.
  await rename(rebuilt.archive, rebuilt.archive + '.missing')
  await assert.rejects(() => installUpdate({ ...options, rollback: true }), { code: 'ENOENT' })
  await check(newer)
  await rename(rebuilt.archive + '.missing', rebuilt.archive)
  assert.equal((await installUpdate({ ...options, rollback: true })).changed, true)
  await check(rebuilt)

  const missing = join(archives, name + '-0.1.2-0000000000000000.tgz')
  await assert.rejects(() => installUpdate({ ...options, archive: missing }), { code: 'ENOENT' })
  await check(rebuilt)
  const disabled = await json(pkg)
  const selection = bundles.filter(item => item !== name)
  disabled.dsh.profile.bundles = selection
  await writeFile(pkg, JSON.stringify(disabled))
  assert.equal((await installUpdate({ ...options, archive: newer.archive })).changed, true)
  await check(newer, selection)
  console.log('Desktop CLI passed: same-version rebuild, upgrade, repeat, offline reinstall, rollback, missing archives and disabled state.')
} finally {
  await rm(home, { recursive: true, force: true })
}
