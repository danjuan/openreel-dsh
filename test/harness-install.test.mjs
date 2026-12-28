import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installUpdate } from '../scripts/harness-install.mjs'
import { describe, digest, inspectArchive, installed, plugin, publishArchive } from '../scripts/harness-package.mjs'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'openreel-unit-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, DSH_HOME: join(home, '.dsh'), PATH: process.env.PATH }
  const profile = join(env.DSH_HOME, 'profiles/desktop')
  const dir = join(profile, 'node_modules', plugin)
  const stage = join(home, 'package')
  const file = name => join(profile, name)
  mkdirSync(join(stage, 'locale'), { recursive: true })
  for (const name of ['host.js', 'client.js', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'cordis.patch.yml']) {
    writeFileSync(join(stage, name), 'fixture')
  }
  cpSync(new URL('../src/package.json', import.meta.url), join(stage, 'package.json'))
  function pack(id) {
    const archive = join(home, id + '.tgz')
    const files = ['host.js', 'client.js', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'cordis.patch.yml', 'package.json']
    execFileSync('/usr/bin/tar', ['-czf', archive, ...files.map(f => 'package/' + f)],
      { cwd: home, env: { ...env, COPYFILE_DISABLE: '1' } })
    return inspectArchive(archive)
  }
  const one = pack('first')
  const before = publishArchive(profile, one)
  cpSync(stage, dir, { recursive: true })
  writeFileSync(file('package.json'), JSON.stringify({
    dependencies: { [plugin]: 'file:' + before }, dsh: { profile: { bundles: ['base', plugin] } },
  }))
  const specifier = 'file:' + before
  const version = 'file:plugin-archives/' + before.split('/').at(-1)
  writeFileSync(file('pnpm-lock.yaml'), JSON.stringify({
    lockfileVersion: '9.0',
    importers: { '.': { dependencies: { [plugin]: { specifier, version } } } },
    packages: { [plugin + '@' + version]: { resolution: { integrity: one.integrity, tarball: version } } },
  }))
  writeFileSync(file('cordis.patch.yml'), '# user switches')
  writeFileSync(join(stage, 'host.js'), 'updated')
  const two = pack('second')
  const archive = publishArchive(profile, two)
  const cli = join(home, 'mock-cli')
  const options = { archive, env, cli, profile }
  return { file, before, one, two, stage, dir, options, writeCli: code => writeFileSync(cli, '#!/bin/sh\n' + code, { mode: 0o700 }) }
}

test('the active importer, resolution and integrity must all select the installed archive', t => {
  const { file, options, two } = fixture(t)
  const path = file('pnpm-lock.yaml')
  const original = readFileSync(path, 'utf8')
  for (const change of ['specifier', 'version', 'integrity', 'tarball']) {
    const lock = JSON.parse(original)
    const dep = lock.importers['.'].dependencies[plugin]
    const stale = 'file:plugin-archives/other.tgz'
    const old = lock.packages[plugin + '@' + dep.version]
    lock.packages[plugin + '@' + stale] = structuredClone(old)
    if (change === 'specifier' || change === 'version') dep[change] = stale
    else old.resolution[change] = change === 'integrity' ? two.integrity : stale
    writeFileSync(path, JSON.stringify(lock))
    assert.throws(() => installed(options.profile), /lockfile disagree/)
  }
})

test('recovery keeps both activation settings when another writer changes them', async t => {
  const { file, options, one, writeCli } = fixture(t)
  writeCli('echo new-switches > cordis.patch.yml\nexit 1')
  await assert.rejects(installUpdate(options), /activation.*Backup retained/i)
  assert.equal(installed(options.profile).archive.hash, one.hash)
  assert.equal(readFileSync(file('cordis.patch.yml'), 'utf8'), 'new-switches\n')
  assert.equal(readFileSync(file('.openreel-update/cordis.patch.yml'), 'utf8'), '# user switches')
})

test('pnpm failure or false success restores the exact package and metadata without touching other data', async t => {
  const { file, options, one, writeCli } = fixture(t)
  for (const name of ['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml']) assert.ok(existsSync(file(name)))
  const unrelated = join(options.env.DSH_HOME, 'sessions', 'test')
  mkdirSync(join(options.env.DSH_HOME, 'sessions'))
  writeFileSync(unrelated, 'preserve me')
  for (const exit of [1, 0]) {
    writeCli('echo broken > node_modules/dsh-plugin-openreel/client.js\necho partial > pnpm-lock.yaml\nexit ' + exit)
    await assert.rejects(installUpdate(options), /Restored and verified/)
    assert.equal(installed(options.profile).archive.hash, one.hash)
    assert.equal(readFileSync(unrelated, 'utf8'), 'preserve me')
    assert.equal(readFileSync(file('cordis.patch.yml'), 'utf8'), '# user switches')
    assert.ok(!existsSync(file('.openreel-update')))
  }
})

test('unchanged installs and blocked restarts do not call the installer', async t => {
  const { options, one, before } = fixture(t)
  const prepare = async () => { throw new Error('User cancelled restart') }
  assert.equal((await installUpdate({ ...options, archive: before, prepare })).changed, false)
  await assert.rejects(installUpdate({ ...options, prepare }), /User cancelled restart/)
  await assert.rejects(installUpdate({ ...options, assertStopped() { throw new Error('Still running') } }), /Still running/)
  assert.equal(installed(options.profile).archive.hash, one.hash)
})

test('overlapping updates and archive changes while waiting for quit are rejected', async t => {
  const { options, one } = fixture(t)
  await assert.rejects(installUpdate({ ...options, async prepare() {
    await assert.rejects(installUpdate(options), /in progress/)
    writeFileSync(options.archive, 'unexpected data')
  } }), /archive changed/)
  assert.equal(installed(options.profile).archive.hash, one.hash)
})

test('tampered backups, linked files and mismatched targets cannot update a profile', async t => {
  const { options, stage, file, dir, before } = fixture(t)
  writeFileSync(file('plugin-archives/openreel-previous.json'), JSON.stringify({
    name: before.split('/').at(-1), hash: digest('bad'),
  }))
  await assert.rejects(installUpdate({ ...options, rollback: true }), /previous archive has changed/)
  await assert.rejects(installUpdate({ ...options, profile: stage }), /Unexpected desktop profile/)
  symlinkSync(stage, join(dir, 'foreign'))
  assert.throws(() => describe(dir), /Unexpected link/)
  await assert.rejects(installUpdate(options), /Unexpected link/)
})

test('an unfinished package operation preserves the backup and prevents a racing restore', async t => {
  const { file, options, writeCli } = fixture(t)
  writeCli('mkdir .plugin-manager\necho active > .plugin-manager/run.json\nexit 1')
  await assert.rejects(installUpdate(options), /operation may still be active/)
  assert.ok(existsSync(file('.openreel-update/previous/host.js')))
  await assert.rejects(installUpdate(options), /needs recovery/)
})
