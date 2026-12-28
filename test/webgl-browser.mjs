// Execute the existing shader suites in Chrome, where OffscreenCanvas has
// WebGL2. These suites only need describe/it and Vitest's Chai matchers.
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const editor = fileURLToPath(new URL('../editor', import.meta.url))
const core = resolve(editor, 'packages/core')
const vitest = dirname(realpathSync(resolve(core, 'node_modules/vitest/package.json')))
const { build } = createRequire(realpathSync(resolve(editor, 'apps/web/node_modules/vite/package.json')))('esbuild')
const suites = [
  'video/video-effects-engine.shader.test.ts',
  '../../../apps/web/src/bridges/preview-key-sharpen.test.ts',
  'motion/motion-shader-renderer.uniforms.test.ts',
  'motion/shaders/paper-shaders.test.ts',
]
const registry = `
  import * as chai from 'chai'
  import { JestChaiExpect, setState } from '@vitest/expect'
  chai.use(JestChaiExpect)
  export const expect = chai.expect
  globalThis[Symbol.for('expect-global')] = expect
  setState({ soft: false, assertionCalls: 0 }, expect)
  window.tests = []
  let gpu = false
  export function describe(name, run) { run() }
  describe.skipIf = skip => (name, run) => {
    if (skip) throw Error('WebGL2 unavailable for ' + name)
    gpu = true
    try { run() } finally { gpu = false }
  }
  export const it = (name, run) => window.tests.push({ name, run, gpu })
`
const bundle = await build({
  stdin: { contents: suites.map(file => 'import "./' + file + '"').join('\n'), resolveDir: resolve(core, 'src') },
  bundle: true, write: false, target: 'chrome125', format: 'iife',
  define: { 'process.env.NODE_ENV': '"test"' },
  plugins: [{
    name: 'browser-assertions',
    setup(api) {
      api.onResolve({ filter: /^vitest$/ }, () => ({ namespace: 'tests', path: 'registry' }))
      api.onLoad({ filter: /.*/, namespace: 'tests' }, () => ({ resolveDir: vitest, contents: registry }))
    },
  }],
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const results = await page.evaluate(async () => {
    const results = []
    for (const { name, run, gpu } of window.tests) {
      try {
        await run()
        results.push({ name, gpu })
      } catch (error) {
        results.push({ name, gpu, failure: String(error) })
      }
    }
    return results
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(results.filter(test => test.failure), [])
  const gpu = results.filter(test => test.gpu).length
  assert.ok(gpu >= 20, 'Expected all WebGL2-only cases to run')
  console.log('Chrome shader tests passed', { total: results.length, webgl2: gpu })
} finally {
  await browser.close()
}
