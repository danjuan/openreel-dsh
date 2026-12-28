import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { cp, mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertOpenReelLocalArtifact } from '../assert-short-drama-bundle.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
process.chdir(root)
const web = join(root, 'editor/apps/web')
const assets = join(web, 'dist')
const out = process.env.OPENREEL_BUILD_DIR || join(root, 'dist')
const { build } = createRequire(realpathSync(join(web, 'node_modules/vite/package.json')))('esbuild')
function run(cwd, program, args) {
  const result = spawnSync(process.execPath, [program, ...args], { cwd, stdio: 'inherit' })
  if (result.status !== 0) throw result.error ?? new Error(program + ' failed')
}

if (!process.argv.includes('--pack-only')) {
  for (const [dir, name] of [['fft','fft'], ['wav','wav'], ['beat-detection','beat']]) {
    run('editor/packages/core', 'node_modules/assemblyscript/bin/asc.js',
      ['src/wasm/' + dir + '/assembly/index.ts', '-o', 'src/wasm/' + dir + '/build/' + name + '.wasm', '--optimize', '--runtime', 'stub'])
  }
  run(web, 'node_modules/vite/bin/vite.js', ['build'])
}
// Harness serves a client module. Embed the built editor with its local fonts,
// styles and WASM so no script server, external origin or runtime install is needed.
const index = await readFile(join(assets, 'index.html'), 'utf8')
const script = index.match(/<script defer src="(.+?\.js)"><\/script>/)
if (!script) throw new Error('Missing editor script')
const js = await readFile(join(assets, script[1]), 'utf8')
const fonts = new Map()
const css = (await readFile(join(assets, 'fonts/google-fonts.css'), 'utf8'))
  .replace(/url\(([^)]*?\.woff2)\)/g, (_, font) => {
    if (!fonts.has(font)) {
      const bytes = readFileSync(join(assets, 'fonts', basename(font)))
      fonts.set(font, { index: fonts.size, data: bytes.toString('base64') })
    }
    return 'url(__FONT_' + fonts.get(font).index + '__)'
  })
// Run inside the editor, so the containing Harness page never has to
// expand the same font bytes once per @font-face rule. The iframe owns
// the blob URLs and the browser releases them when its document unloads.
function installFonts(files, rules) {
  const urls = files.map(data => {
    const raw = atob(data)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return URL.createObjectURL(new Blob([bytes], { type: 'font/woff2' }))
  })
  const style = document.createElement('style')
  style.textContent = rules.replace(/__FONT_(\d+)__/g, (_, i) => urls[i])
  document.head.appendChild(style)
}
const data = JSON.stringify(Array.from(fonts.values(), font => font.data))
const rules = JSON.stringify(css).replace(/</g, '\\u003c')
const fontScript = '<script>(' + installFonts.toString() + ')(' + data + ',' + rules + ')</script>'
const html = index.replace(script[0], '')
  .replace('<link rel="stylesheet" href="./fonts/google-fonts.css" />', () => fontScript)
  .replace('</body>', () => '<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script></body>')
await mkdir(out, { recursive: true })
await Promise.all([
  build({ entryPoints: ['src/host/index.js'], bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile: join(out, 'host.js') }),
  build({ entryPoints: ['src/client/index.js'], bundle: true, platform: 'browser', target: 'chrome125', format: 'iife',
    charset: 'utf8', outfile: join(out, 'client.js'), plugins: [{
      name: 'editor-document',
      setup(api) {
        api.onResolve({ filter: /^\.\/editor\.html$/ }, () => ({ path: 'editor', namespace: 'inline' }))
        const contents = 'export default ' + JSON.stringify(html)
        api.onLoad({ filter: /.*/, namespace: 'inline' }, () => ({ contents, loader: 'js' }))
      },
    }] }),
  ...['package.json', 'cordis.patch.yml', 'locale', 'icon.svg'].map(file => cp('src/' + file, join(out, file), { recursive: true })),
  ...['README.md', 'LICENSE', 'LICENSE-mediabunny', 'THIRD-PARTY-NOTICES.txt', 'UPSTREAM.md'].map(file => cp(file, join(out, file))),
])
for (const file of ['client.js', 'host.js']) {
  assertOpenReelLocalArtifact(file, await readFile(join(out, file), 'utf8'))
}
console.log('Built local Harness plugin in ' + out)
