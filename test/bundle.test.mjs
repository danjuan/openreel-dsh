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
