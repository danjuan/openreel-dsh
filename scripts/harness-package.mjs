import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

export const plugin = 'dsh-plugin-openreel'
const editorRequire = createRequire(new URL('../editor/package.json', import.meta.url))
export const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const json = file => JSON.parse(readFileSync(file, 'utf8'))

// Only accept the self-contained application we ship. A local package cannot
// add install hooks or pull any further dependencies into the desktop profile.
export function describe(directory) {
  if (!lstatSync(directory).isDirectory()) throw new Error('Expected a standalone plugin directory.')
  const files = {}
  function visit(relative) {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const name = join(relative, entry.name)
      if (entry.isDirectory() && name === 'locale') visit(name)
      else if (entry.isFile()) files[name] = digest(readFileSync(join(directory, name)))
      else throw new Error('Unexpected link or directory in the plugin.')
    }
  }
  visit('')
  for (const file of ['package.json', 'host.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'locale/en.json']) {
    if (!files[file] || files[file] === digest('')) throw new Error('Missing or empty plugin file: ' + file)
  }
  const pkg = json(join(directory, 'package.json'))
  if (pkg.name !== plugin || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version) ||
      pkg.dsh?.bundle?.patch !== './cordis.patch.yml' || pkg.exports?.['.'] !== './host.js' ||
      pkg.exports?.['./client'] !== './client.js' || !pkg.engines?.dsh ||
      ['scripts', 'dependencies', 'optionalDependencies', 'peerDependencies'].some(key => Object.keys(pkg[key] ?? {}).length)) {
    throw new Error('Expected a standalone OpenReel Harness package.')
  }
  return { version: pkg.version, tree: digest(JSON.stringify(Object.entries(files).sort())) }
}

export function inspectArchive(file) {
  if (!lstatSync(file).isFile()) throw new Error('Expected a regular local OpenReel archive.')
  const content = readFileSync(file)
  const integrity = 'sha512-' + createHash('sha512').update(content).digest('base64')
  const temp = mkdtempSync(join(tmpdir(), 'openreel-check-'))
  try {
    const tar = (...args) => execFileSync('/usr/bin/tar', args, { encoding: 'utf8' })
    const names = tar('-tzf', file).trimEnd().split('\n')
    if (new Set(names).size !== names.length ||
        names.some(name => !/^package\/(locale\/)?[\w-][\w.-]*$/.test(name)) ||
        tar('-tvzf', file).trimEnd().split('\n').some(line => !line.startsWith('-'))) {
      throw new Error('Unsafe archive entry.')
    }
    tar('-xzf', file, '-C', temp)
    return { ...describe(join(temp, 'package')), file, integrity, hash: digest(content) }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function archivePath(profile, name) {
  const dir = join(profile, 'plugin-archives')
  if (basename(name) !== name || !/^dsh-plugin-openreel-[\w.-]+\.tgz$/.test(name) ||
      realpathSync(dir) !== join(realpathSync(profile), 'plugin-archives')) {
    throw new Error('Use an archive in the desktop plugin-archives directory.')
  }
  return join(dir, name)
}

// A new filename avoids reusing pnpm's cached data for a same-version rebuild.
export function publishArchive(profile, packed) {
  mkdirSync(join(profile, 'plugin-archives'), { recursive: true, mode: 0o700 })
  const file = archivePath(profile, plugin + '-' + packed.version + '-' + packed.hash.slice(0, 16) + '.tgz')
  try {
    copyFileSync(packed.file, file, constants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!lstatSync(file).isFile() || digest(readFileSync(file)) !== packed.hash) throw new Error('Archive collision.')
  return file
}

export function installed(profile) {
  const manifest = json(join(profile, 'package.json'))
  const spec = manifest.dependencies?.[plugin]
  if (!spec?.startsWith('file:')) throw new Error('Expected an existing standalone OpenReel installation.')
  const path = resolve(profile, spec.slice(5))
  if (dirname(path) !== join(profile, 'plugin-archives')) throw new Error('OpenReel archive is outside the desktop profile.')
  const archive = inspectArchive(archivePath(profile, basename(path)))
  const dir = join(profile, 'node_modules', plugin)
  if (realpathSync(dir) !== join(realpathSync(profile), 'node_modules', plugin) || describe(dir).tree !== archive.tree) {
    throw new Error('Installed OpenReel files do not match the standalone package.')
  }
  const lock = editorRequire('yaml').parse(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'))
  const entry = lock?.importers?.['.']?.dependencies?.[plugin]
  const resolution = lock?.packages?.[plugin + '@' + entry?.version]?.resolution
  const pointsToArchive = value => typeof value === 'string' && value.startsWith('file:') &&
    resolve(profile, value.slice(5)) === path
  if (entry?.specifier !== spec || !pointsToArchive(entry.version) ||
      !pointsToArchive(resolution?.tarball) || resolution.integrity !== archive.integrity) {
    throw new Error('OpenReel installation and lockfile disagree.')
  }
  return { manifest, archive }
}
