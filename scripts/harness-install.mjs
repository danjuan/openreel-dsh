import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { basename, join, resolve } from 'node:path'
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { archivePath, digest, inspectArchive, installed, json, plugin } from './harness-package.mjs'

const pointer = 'plugin-archives/openreel-previous.json'
const metadata = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'node_modules/.modules.yaml', 'node_modules/.pnpm/lock.yaml',
  'node_modules/.pnpm-workspace-state-v1.json',
]

function regularFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw new Error('Unexpected profile file: ' + basename(path))
  return Boolean(stat)
}

function fingerprint(profile, name) {
  const path = join(profile, name)
  return regularFile(path) ? digest(readFileSync(path)) : null
}

export function previousArchive(profile) {
  if (!regularFile(join(profile, pointer))) throw new Error('No previous OpenReel archive has been recorded.')
  const { name, hash } = json(join(profile, pointer))
  const archive = inspectArchive(archivePath(profile, name))
  if (archive.hash !== hash) throw new Error('The previous archive has changed.')
  return archive
}

function compatibleManifest(original, current) {
  const expected = structuredClone(original)
  expected.dependencies[plugin] = current.dependencies?.[plugin]
  return isDeepStrictEqual(current, expected)
}

// Only the package and package-manager metadata are in this transaction.
// Session files, IndexedDB, media and the user's Cordis patches are never written.
function backup(profile, temp) {
  // Keep an original for manual comparison only. Never roll back a user edit.
  for (const name of [...metadata, 'cordis.patch.yml']) {
    const file = join(profile, name)
    if (existsSync(file) && realpathSync(file) !== join(realpathSync(profile), name)) {
      throw new Error('Refusing to replace metadata outside this profile.')
    }
    if (regularFile(file)) copyFileSync(file, join(temp, basename(name)))
  }
  cpSync(join(profile, 'node_modules', plugin), join(temp, 'previous'), { recursive: true })
}

function restore(profile, temp, before) {
  // A timed-out CLI may have a pnpm child still writing the profile.
  if (existsSync(join(profile, '.plugin-manager/run.json'))) {
    throw new Error('A package manager operation may still be active.')
  }
  const manifest = join(profile, 'package.json')
  if (existsSync(manifest) && !compatibleManifest(before.manifest, json(manifest))) {
    throw new Error('Other profile settings changed concurrently.')
  }
  for (const name of metadata) {
    const file = join(profile, name)
    const saved = join(temp, basename(name))
    const present = regularFile(file)
    if (existsSync(saved)) {
      const restoring = saved + '.restore'
      copyFileSync(saved, restoring)
      renameSync(restoring, file)
    } else if (present) {
      renameSync(file, join(temp, 'failed-' + basename(name)))
    }
  }
  const target = join(profile, 'node_modules', plugin)
  if (lstatSync(target, { throwIfNoEntry: false })) renameSync(target, join(temp, 'failed-package'))
  cpSync(join(temp, 'previous'), target, { recursive: true })
  if (installed(profile).archive.hash !== before.archive.hash) throw new Error('Recovery verification failed.')
}

export async function installUpdate({ profile, archive, rollback = false, cli, env = process.env,
  prepare = async () => {}, assertStopped = () => {} }) {
  const home = env.DSH_HOME || join(env.HOME, '.dsh')
  if (resolve(home, 'profiles/desktop') !== profile) throw new Error('Unexpected desktop profile.')
  const temp = join(profile, '.openreel-update')
  try {
    mkdirSync(temp, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('An update is in progress or needs recovery. Check ' + temp)
    throw error
  }
  let keepBackup = false
  try {
    const before = installed(profile)
    const next = rollback ? previousArchive(profile) : inspectArchive(archivePath(profile, basename(archive)))
    if (!rollback && next.file !== archive) throw new Error('Archive must belong to this desktop profile.')
    if (before.archive.tree === next.tree) return { changed: false, version: before.archive.version }
    await prepare()
    assertStopped()
    const current = installed(profile)
    if (!isDeepStrictEqual(before, current)) throw new Error('Profile changed while preparing the update. Try again.')
    const patch = fingerprint(profile, 'cordis.patch.yml')
    backup(profile, temp)
    const previous = join(temp, 'previous.json')
    writeFileSync(previous, JSON.stringify({ name: basename(before.archive.file), hash: before.archive.hash }) + '\n')
    if (digest(readFileSync(next.file)) !== next.hash) throw new Error('Update archive changed.')
    assertStopped()
    try {
      const run = spawnSync(cli, ['plugin', '--profile', 'desktop', 'add', next.file, '--offline', '--ignore-scripts'],
        { env, cwd: profile, encoding: 'utf8', timeout: 150000, maxBuffer: 1024 * 1024 })
      if (run.error) throw run.error
      if (run.status !== 0) throw new Error('Harness plugin install failed (' + (run.signal ?? run.status) + ').')
      const after = installed(profile)
      if (after.archive.hash !== next.hash || !compatibleManifest(before.manifest, after.manifest) ||
          fingerprint(profile, 'cordis.patch.yml') !== patch) {
        throw new Error('Installed package, plugin order or activation changed unexpectedly.')
      }
      renameSync(previous, join(profile, pointer))
      return { changed: true, version: next.version, previous: before.archive.version }
    } catch (error) {
      try {
        assertStopped()
        restore(profile, temp, before)
        if (fingerprint(profile, 'cordis.patch.yml') !== patch) {
          throw new Error('Package restored. Activation settings changed. Compare cordis.patch.yml with the backup before restarting.')
        }
      } catch (failure) {
        keepBackup = true
        throw new Error(error.message + ' Recovery stopped: ' + failure.message + ' Backup retained in ' + temp)
      }
      throw new Error(error.message + ' Restored and verified OpenReel ' + before.archive.version + '.')
    }
  } finally {
    if (!keepBackup) rmSync(temp, { recursive: true, force: true })
  }
}
