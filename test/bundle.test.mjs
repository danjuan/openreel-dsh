import assert from 'node:assert/strict'
import test from 'node:test'
import { assertOpenReelLocalArtifact, assertShortDramaBundle } from '../assert-short-drama-bundle.mjs'

test('package excludes full-project templates and retired standalone tools', () => {
  for (const id of [
    'packages/core/src/template/template-engine.ts', 'panels/TemplatesTab.tsx',
    'pi/template-project.ts', 'pi/PiDraftApp.tsx', 'pi/PiTaskCenter.tsx',
    'editor/CompressDialog.tsx', 'services/video-compressor.ts', 'services/auto-save.ts',
    'components\\editor\\SearchModal.tsx', 'packages/agent/src/index.ts',
  ]) assert.throws(() => assertShortDramaBundle('editor', [id]), /retired editor modules/)
  assertShortDramaBundle('editor', [
    'packages/core/src/editing-templates/registry.ts', 'packages/core/src/export/compression.ts',
    'panels/RecipesTab.tsx', 'pi/pi-legacy-visuals.ts', 'dsh/draft.ts', 'dsh/review.ts',
  ])
})

test('embedded client and host reject retired remote dependencies', () => {
  assert.throws(() => assertOpenReelLocalArtifact('client.js', 'https://fonts.googleapis.com/css2'), /external endpoint/)
  assertOpenReelLocalArtifact('client.js', 'data:font/woff2;base64,AAAA')
})

test('web clean only removes disposable output and leaves hand-written declarations intact', async t => {
  const { mkdtemp, mkdir, readFile, writeFile, rm, access } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const root = await mkdtemp(join(tmpdir(), 'openreel-clean-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { scripts } = JSON.parse(await readFile(new URL('../editor/apps/web/package.json', import.meta.url)))
  for (const dir of ['src/types', 'dist', 'node_modules/.vite']) await mkdir(join(root, dir), {recursive:true})
  const source = join(root, 'src/types/asset-imports.d.ts')
  await writeFile(source, 'declare module "*.wasm"')
  execFileSync('sh', ['-c', scripts.clean], { cwd: root })
  assert.equal(await readFile(source, 'utf8'), 'declare module "*.wasm"')
  for (const dir of ['dist','node_modules/.vite']) await assert.rejects(access(join(root,dir)), {code:'ENOENT'})
})
