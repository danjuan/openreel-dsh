// node test/upgrade-browser.mjs <old_dist> <new_dist>
// Exercise two packaged editors in the same disposable Chrome profile and origin.
// Harness registration is covered separately by harness-browser.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.argv.length !== 4) throw new Error('Usage: node test/upgrade-browser.mjs <old_dist> <new_dist>')
const { chromium } = createRequire(import.meta.url)('playwright')
const [oldBundle, newBundle] = await Promise.all(process.argv.slice(2).map(async path => {
  const dir = resolve(path)
  const { name, version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  assert.equal(name, 'dsh-plugin-openreel')
  return { client: join(dir, 'client.js'), version }
}))
const scope = { workspaceId: 'test-workspace', sessionId: 'test-session', locale: 'zh-CN' }
const templateScope = { ...scope, sessionId: 'legacy-template' }
const home = await mkdtemp(join(tmpdir(), 'openreel-upgrade-'))
const sample = join(home, 'purple.mp4')
const server = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8', 'Cache-Control': 'no-store' })
  response.end('<!doctype html><body style="margin:0"><main></main></body>')
})

// Capture the actual document passed to the sidebar iframe. Only the outer
// slot and React hooks are stubs. The editor runs its own packaged React.
function captureEditor() {
  window.__ModuleLoader__ = {
    load({ id, factory }) {
      if (id !== 'dsh-plugin-openreel') throw new Error('Unexpected plugin')
      const React = {
        createElement(type, props) {
          if (typeof type === 'function') return type(props)
          if (type === 'iframe') window.editorHTML = props.srcDoc
        },
        useSyncExternalStore: (_, get) => get(),
        useRef: current => ({ current }),
        useReducer: (_, initial) => [initial],
        useState: initial => [initial],
        useLayoutEffect() {},
      }
      const plugin = factory(name => {
        if (name !== 'react') throw new Error('Unexpected client dependency ' + name)
        return React
      })
      plugin.apply({
        effect: setup => setup(),
        locale: { register() {}, bind: () => key => key },
        sidebarRightTabs: { register() {} },
        inputTriggers: { registerSource() {} },
        get: () => ({ state: { getSnapshot: () => 'connected' } }),
        slots: {
          inject: (_, register) => register(),
          register: (_, Tab) => Tab({
            sessionId: 'test-session', t: key => key,
            useTabInfo: () => ({ tab: { id: 'test', visible: true, signal: new AbortController().signal } }),
          }),
        },
      })
    },
  }
}

async function withBundle(bundle, run) {
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launchPersistentContext(join(home, 'chrome'), {
    channel: 'chrome', headless: true, acceptDownloads: true, locale: 'zh-CN',
    viewport: { width: 1500, height: 900 }, serviceWorkers: 'block',
  })
  try {
    await browser.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/client.js') return route.fulfill({ path: bundle.client, contentType: 'text/javascript' })
      return url.pathname === '/' ? route.continue() : route.fulfill({ status: 404 })
    })
    const page = browser.pages()[0]
    const errors = []
    page.setDefaultTimeout(20000)
    page.on('pageerror', error => errors.push(error.message.slice(0, 160)))
    await page.goto(origin)
    await page.evaluate(captureEditor)
    await page.addScriptTag({ url: '/client.js' })
    async function open(binding = scope) {
      await page.evaluate(async binding => {
        if (!window.editorHTML) throw new Error('The package did not supply an editor document')
        document.querySelector('iframe')?.contentWindow.openReelDsh.dispose()
        const frame = document.createElement('iframe')
        frame.style.cssText = 'display:block;border:0;width:100vw;height:100vh'
        frame.srcdoc = window.editorHTML
        const loaded = new Promise(resolve => { frame.onload = resolve })
        document.querySelector('main').replaceChildren(frame)
        await loaded
        await frame.contentWindow.openReelDsh.init(binding)
      }, binding)
      const frame = page.locator('iframe')
      const editor = frame.contentFrame()
      const tools = editor.locator('.dsh-tools')
      await tools.waitFor()
      const execute = command => frame.evaluate((iframe, command) => iframe.contentWindow.openReelDsh.execute(
        command, { deadline: Date.now() + 30000, signal: new AbortController().signal, isActive: async () => true },
      ), command)
      return { frame, editor, tools, execute, read: () => execute({ action: 'read' }) }
    }
    const result = await run(page, open)
    assert.deepEqual(errors, [])
    return result
  } finally {
    await browser.close()
  }
}

async function importSample(page, { editor, tools }) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), tools.getByRole('button', { name: '导入素材' }).click(),
  ])
  await chooser.setFiles(sample)
  await tools.getByText('未保存').waitFor()
  const media = editor.locator('[data-pi-panel-toggle="media"]')
  if (await media.count()) await media.click()
  await editor.getByRole('img', { name: 'purple.mp4' }).dblclick()
  await editor.getByRole('button', { name: '匹配视频', exact: true }).click()
  await editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
}

async function saveOriginal(page, open) {
  const workbench = await open()
  const { editor, tools, read, execute } = workbench
  if ((await readFile(oldBundle.client, 'utf8')).includes('openreel-onboarding-complete')) {
    await editor.getByRole('button', { name: '跳过引导' }).first().click()
  }
  await importSample(page, workbench)
  await tools.getByRole('button', { name: '保存草稿' }).click()
  await tools.getByText(/已保存/).waitFor()
  const draft = await read()
  const [clip] = draft.tracks.flatMap(track => track.clips)
  assert.equal(clip.mediaId, draft.media[0].id)
  await execute({ action: 'trim', clipId: clip.id, expectedRevision: draft.revision, inPoint: 0.5, duration: 2 })
  const saved = await read()
  assert.equal(saved.duration, 2)
  assert.equal(saved.revision, draft.revision + 1)
  return saved
}

// The chat summary omits text, settings and effect parameters. Check the actual
// persisted project, then compare decoded frames from both packaged editors.
async function readEditorialContent(frame) {
  return frame.evaluate(async (iframe, binding) => {
    const db = await new Promise((resolve, reject) => {
      const request = iframe.contentWindow.indexedDB.open('openreel.dsh')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const { project } = await new Promise((resolve, reject) => {
        const request = db.transaction('projects').objectStore('projects')
          .get([binding.workspaceId, binding.sessionId])
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const clips = project.timeline.tracks.flatMap(t => t.clips)
      return {
        settings: project.settings,
        text: project.textClips,
        tracks: project.timeline.tracks.map(({ id, type, hidden }) => ({ id, type, hidden })),
        clips: clips.map(({ id, trackId, startTime, duration, inPoint, outPoint, effects, metadata }) =>
          ({ id, trackId, startTime, duration, inPoint, outPoint, effects, recipes: metadata?.appliedTemplates })),
      }
    } finally {
      db.close()
    }
  }, templateScope)
}

async function exportFrame(page, editor, name, time = '1.5') {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 90000 }),
    editor.getByRole('button', { name: '导出', exact: true }).click(),
  ])
  const movie = join(home, name + '.mp4')
  await download.saveAs(movie)
  return execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', time, '-i', movie,
    '-frames:v', '1', '-vf', 'scale=240:135', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
}

async function saveTemplateDraft(page, open) {
  const workbench = await open(templateScope)
  const { editor, tools, frame } = workbench
  await editor.getByRole('button', { name: '更多素材分类' }).click()
  await editor.locator('[data-pi-asset-menu-item="templates"]').click()
  await editor.locator('[data-pi-template-id="builtin-youtube-intro"]').click()
  await editor.locator('[data-pi-template-confirm]').getByRole('button', { name: '应用模板' }).click()
  await editor.locator('[data-pi-asset-tab="media"]').click()
  await importSample(page, workbench)
  await editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().click()
  await editor.getByRole('button', { name: '更多素材分类' }).click()
  await editor.locator('[data-pi-asset-menu-item="recipes"]').click()
  await editor.getByPlaceholder('搜索剪辑方案').fill('Warm Fade')
  await editor.getByRole('button', { name: '应用', exact: true }).click()
  await tools.getByRole('button', { name: '保存草稿' }).click()
  await tools.getByText(/已保存/).waitFor()
  const content = await readEditorialContent(frame)
  assert.ok(content.text.some(item => item.text === '你的频道'))
  assert.ok(content.clips.some(c => c.effects.length && c.recipes?.some(r => r.templateId === 'cinema-warm-fade')))
  return { content, pixels: await exportFrame(page, editor, 'original-template') }
}

async function verifyTemplateDraft(page, open, original) {
  const { editor, tools, frame } = await open(templateScope)
  await editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
  const pixels = await exportFrame(page, editor, 'upgraded-template')
  assert.equal(pixels.length, 240 * 135 * 3)
  assert.equal(pixels.length, original.pixels.length)
  const error = pixels.reduce((sum, channel, i) => sum + Math.abs(channel - original.pixels[i]), 0)
  assert.ok(error / pixels.length < 2, 'Legacy template output changed after upgrade')
  await editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
  // Import a second file to force a real re-save of the loaded project.
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), tools.getByRole('button', { name: '导入素材' }).click(),
  ])
  await chooser.setFiles(join(home, 'upgraded-template.mp4'))
  await tools.getByText('未保存').waitFor()
  await tools.getByRole('button', { name: '保存草稿' }).click()
  await tools.getByText(/已保存/).waitFor()
  assert.deepEqual(await readEditorialContent(frame), original.content)
  console.log('Legacy template text, settings, clip recipe and rendered picture survived upgrade and re-save.')
}

// The first edit of a v1 draft migrates its original Blob. Abort after
// scheduling the writes to verify that the old draft remains readable.
async function probeWrites(frame, abortOnce) {
  return frame.evaluate((iframe, abort) => {
    const w = iframe.contentWindow
    const proto = w.IDBObjectStore.prototype
    const writes = w.testWrites = []
    for (const op of ['add', 'put']) {
      const original = proto[op]
      proto[op] = function(value, key) {
        const result = original.call(this, value, key)
        if (this.name === 'projects') {
          const count = value.project?.mediaLibrary.items.filter(item => item.blob?.size).length ?? 0
          writes.push({ count, media: !!value.blob?.size, version: value.version, recovery: key?.[2] === 'recovery' })
          if (value.project && abort) {
            abort = false
            this.transaction.abort()
          }
        }
        return result
      }
    }
  }, abortOnce)
}

async function verifyUpgrade(page, open, saved) {
  for (const different of [{ sessionId: 'other-session' }, { workspaceId: 'other-workspace' }]) {
    const blank = await (await open({ ...scope, ...different })).read()
    assert.equal(blank.revision, 0)
    assert.deepEqual(blank.media, [])
    assert.deepEqual(blank.tracks, [])
  }
  const restored = await open()
  assert.deepEqual(await restored.read(), saved)
  const fonts = await restored.frame.evaluate(async f => {
    const doc = f.contentDocument
    const faces = await doc.fonts.load('400 16px "DM Sans"', 'OpenReel')
    const fontCSS = [...doc.querySelectorAll('style')].map(s => s.textContent)
      .find(css => css.includes('@font-face') && css.includes('DM Sans')) || ''
    const urls = fontCSS.match(/blob:[^)]+/g) || []
    return { loaded: faces.length, rules: urls.length, files: new Set(urls).size }
  })
  assert.ok(fonts.loaded && fonts.files && fonts.rules > fonts.files, JSON.stringify(fonts))
  console.log('Offline fonts loaded.', fonts)
  const clipId = saved.tracks.flatMap(track => track.clips)[0].id
  const trim = { action: 'trim', clipId, expectedRevision: saved.revision, duration: 1 }
  await probeWrites(restored.frame, true)
  await assert.rejects(restored.execute(trim), /save|abort|transaction/i)
  assert.deepEqual(await restored.read(), saved)
  const migrated = await open()
  assert.deepEqual(await migrated.read(), saved)
  await probeWrites(migrated.frame, false)
  await migrated.execute(trim)
  const writes = await migrated.frame.evaluate(f => f.contentWindow.testWrites)
  assert.equal(writes.filter(w => w.media).length, 1)
  assert.deepEqual(writes.map(w => w.count), [0, 0])
  const changed = await migrated.read()
  console.log('Aborted migration preserved old media. Successful retry wrote one independent source.')
  assert.equal(changed.duration, 1)
  assert.equal(changed.revision, saved.revision + 1)
  const reopened = await open()
  assert.deepEqual(await reopened.read(), changed)
  await probeWrites(reopened.frame, false)
  await reopened.editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
  // The untagged SD fixture exposes different YUV matrix defaults in the
  // native preview and software decoder. Sample the first visible frame.
  const preview = await reopened.editor.locator('[data-pi-preview-frame] canvas').first().evaluate(async canvas => {
    const context = canvas.getContext('2d')
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      const [r, g, b] = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      if (r > 100 && g < 50 && b > 100) return [r, g, b]
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    throw new Error('Recovered clip is not visible in the preview')
  })
  // Export from the recovered draft to prove the original media bytes still
  // decode, not just that a file name survived the restart.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 90000 }),
    reopened.editor.getByRole('button', { name: '导出', exact: true }).click(),
  ])
  const movie = join(home, 'recovered.mp4')
  await download.saveAs(movie)
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', movie]))
  const video = streams.find(s => s.codec_name === 'h264')
  assert.equal(Number(video?.duration), 1)
  assert.deepEqual([video.width, video.height], [480, 270])
  assert.ok(streams.some(s => s.codec_name === 'aac'))
  const pcm = execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', '0.25', '-i', movie,
    '-t', '0.5', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4)
  const hz = samples.reduce((n, value, i) => n + (value > 0 && samples[i - 1] <= 0 ? 2 : 0), 0)
  assert.ok(Math.abs(hz - 440) < 8, 'Recovered audio does not match the 440 Hz source')
  const [r, g, b] = execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', '0.5', '-i', movie,
    '-frames:v', '1', '-vf', 'format=rgb24,crop=1:1:iw/2:ih/2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  assert.ok(r > 100 && g < 50 && b > 100, 'Recovered frame does not match the purple source')

  const delta = Math.max(...[r, g, b].map((channel, i) => Math.abs(channel - preview[i])))
  assert.ok(delta <= 8, `Preview RGB ${preview} and exported RGB ${[r, g, b]} differ by ${delta}/255`)

  // A caption saved behind an opaque clip exists in the timeline but is invisible
  // in the movie. Check foreground pixels against the solid purple fixture.
  const { editor } = reopened
  const tracks = editor.getByTestId('timeline-tracks-scroll')
  await tracks.getByText('purple.mp4').first().click()
  const captions = editor.locator('[data-section-id="auto-captions"]')
  await captions.getByRole('button', { expanded: false }).click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    captions.getByRole('button', { name: /SRT.*VTT/ }).click(),
  ])
  await chooser.setFiles({
    name: 'captions.vtt', mimeType: 'text/vtt',
    buffer: Buffer.from('WEBVTT\n\n00:00:00.100 --> 00:00:00.900\n剪辑 OpenReel\n'),
  })
  // Short timeline blocks may not have room for a visible label at this zoom.
  await tracks.getByText('剪辑 OpenReel').first().waitFor({ state: 'attached' })
  const pixels = await exportFrame(page, editor, 'captioned', '0.5')
  assert.ok(pixels.some((n, i) => i % 3 === 1 && n > 160), 'Caption is obscured by the video')
  console.log('Imported subtitle is visible in the exported movie.')

  const { main, copy } = await storedDrafts(page, true)
  assert.equal(main.version, 2)
  assert.equal(main.revision, changed.revision)
  assert.deepEqual(main.text, [])
  assert.deepEqual(main.media, [{ id: changed.media[0].id, embedded: false }])
  assert.ok(copy.copyId && Number.isFinite(copy.savedAt))
  assert.equal(copy.version, 2)
  assert.equal(copy.revision, main.revision + 1)
  assert.deepEqual(copy.text, ['剪辑 OpenReel'])
  assert.deepEqual(copy.media, main.media)
  const backups = await reopened.frame.evaluate(f => f.contentWindow.testWrites)
  assert.ok(backups.length && backups.every(w => w.recovery && !w.count && !w.media && w.version === 2))

  const recovered = await chooseRecovery(open, '恢复未保存的修改')
  await recovered.editor.getByTestId('timeline-tracks-scroll').getByText('剪辑 OpenReel').first().waitFor({ state: 'attached' })
  await recovered.tools.locator('.dsh-draft-status').filter({ hasText: '未保存' }).waitFor()
  // Chat reads may prompt for a save. Inspect persistence directly until the user saves.
  const pending = await storedDrafts(page)
  assert.deepEqual(pending.main, main)
  assert.deepEqual(pending.copy?.text, copy.text)
  await verifyCaptionHistory(page, open, recovered, copy)
}

// Read the two roots in one read-only transaction. Poll for the debounced
// checkpoint itself rather than sleeping for the configured backup delay.
async function storedDrafts(page, waitForCopy = false) {
  return page.evaluate(async ({ binding, waitForCopy }) => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('openreel.dsh'))
    try {
      const key = [binding.workspaceId, binding.sessionId]
      const deadline = performance.now() + 15000
      let main, copy
      for (;;) {
        const store = db.transaction('projects').objectStore('projects')
        const rows = await Promise.all([read(store.get(key)), read(store.get([...key, 'recovery']))])
        main = rows[0]
        copy = rows[1]
        if (!waitForCopy || copy) break
        if (performance.now() >= deadline) throw new Error("No recovery copy after editing the timeline")
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      const describe = record => record ? {
        version: record.version, revision: record.revision, copyId: record.copyId, savedAt: record.savedAt,
        media: record.project.mediaLibrary.items.map(({ id, blob }) => ({ id, embedded: blob != null })),
        text: (record.project.textClips ?? []).map(clip => clip.text),
      } : null
      return { main: describe(main), copy: describe(copy) }
    } finally {
      db.close()
    }
  }, { binding: scope, waitForCopy })
}

async function chooseRecovery(open, choice) {
  const blank = await open({ ...scope, sessionId: 'other-session' })
  assert.equal((await blank.read()).revision, 0)
  assert.equal(await blank.editor.locator('dialog[open]').count(), 0)
  const reopened = await open()
  const dialog = reopened.editor.getByRole('dialog', { name: '发现未保存的修改' })
  await dialog.waitFor()
  await probeWrites(reopened.frame, false)
  await dialog.getByRole('button', { name: choice, exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  return reopened
}

async function verifyCaptionHistory(page, open, reopened, copy) {
  const { editor } = reopened
  await reopened.tools.getByRole('button', { name: '保存草稿' }).click()
  await reopened.tools.locator(".dsh-draft-status").filter({ hasText: /已保存/ }).waitFor()
  const committed = await storedDrafts(page)
  assert.equal(committed.copy, null)
  assert.equal(committed.main.revision, copy.revision)
  assert.deepEqual(committed.main.text, copy.text)
  assert.deepEqual(committed.main.media, copy.media)
  console.log('Local caption recovery left the saved draft unchanged until explicit save cleared the copy.')
  const captioned = await reopened.read()
  const appended = await reopened.execute({
    action: 'insert', expectedRevision: captioned.revision, duration: 2, mediaId: captioned.media[0].id,
  })
  assert.equal(appended.duration, 3)
  assert.ok(appended.tracks.some(track => track.role === 'captions' && track.editable === false))
  assert.ok(appended.tracks.some(track => track.clips.some(clip => clip.startTime === 1 && clip.duration === 2)))
  const undo = editor.getByRole('button', { name: '撤销', exact: true })
  await undo.click()
  await reopened.tools.locator('.dsh-draft-status').filter({ hasText: '未保存' }).waitFor()
  await reopened.tools.getByRole('button', { name: '保存草稿' }).click()
  await reopened.tools.locator(".dsh-draft-status").filter({ hasText: /已保存/ }).waitFor()
  assert.equal((await reopened.read()).duration, 1)
  await editor.getByRole('button', { name: '重做', exact: true }).click()
  await reopened.tools.locator('.dsh-draft-status').filter({ hasText: '未保存' }).waitFor()
  await reopened.tools.getByRole('button', { name: '保存草稿' }).click()
  await reopened.tools.locator(".dsh-draft-status").filter({ hasText: /已保存/ }).waitFor()
  const redone = await reopened.read()
  assert.equal(redone.duration, 3)
  const changes = await reopened.frame.evaluate(f => f.contentWindow.testWrites)
  assert.ok(changes.length >= 4)
  assert.ok(changes.every(w => !w.media && !w.count && w.version === 2))
  console.log('Subtitle, append, undo and redo saved without rewriting source blobs.')
  console.log('Video append after captions, undo, save and redo passed.')
  for (const width of [390, 440, 768, 1500]) {
    await page.setViewportSize({ width, height: 900 })
    await undo.waitFor()
    await editor.locator('button.pi-timeline-history').first().waitFor({ state: width < 650 ? 'hidden' : 'visible' })
    const box = await reopened.tools.locator('.pi-editor-export').boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify({ width, box }))
  }
  console.log('History controls and export reachable across four viewport widths.')
  await undo.click()
  await reopened.tools.locator('.dsh-draft-status').filter({ hasText: '未保存' }).waitFor()
  const pending = await storedDrafts(page, true)
  assert.equal(pending.main.revision, redone.revision)
  assert.equal(pending.copy.revision, redone.revision + 1)
  const kept = await chooseRecovery(open, '放弃恢复副本')
  await kept.tools.locator('.dsh-draft-status').filter({ hasText: '已保存' }).waitFor()
  assert.deepEqual(await storedDrafts(page), { main: pending.main, copy: null })
  assert.deepEqual(await kept.read(), redone)
  assert.deepEqual(await kept.frame.evaluate(f => f.contentWindow.testWrites), [])
  console.log('Discard removed only the unsaved undo and kept the saved timeline and media.')

  await kept.tools.locator('.dsh-draft-name').click()
  page.once('dialog', dialog => dialog.accept())
  await kept.editor.getByText('保存为旧版草稿格式', { exact: true }).click()
  await kept.editor.getByText('已保存为旧版草稿格式', { exact: true }).first().waitFor()
  const lastWrite = await kept.frame.evaluate(f => f.contentWindow.testWrites.at(-1))
  assert.equal(lastWrite.version, 1)
  assert.equal(lastWrite.count, 1)
}

try {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=purple:duration=3:size=480x270:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { saved, template } = await withBundle(oldBundle, async (page, open) => {
    const saved = await saveOriginal(page, open)
    const template = (await readFile(oldBundle.client, 'utf8')).includes('builtin-youtube-intro')
      ? await saveTemplateDraft(page, open) : null
    return { saved, template }
  })
  // No original file is available when the new editor opens. It must use
  // the actual saved media, independent of the old file chooser and path.
  await rm(sample)
  console.log('Saved the original media and timeline with OpenReel ' + oldBundle.version)
  await withBundle(newBundle, async (page, open) => {
    await verifyUpgrade(page, open, saved)
    if (template) await verifyTemplateDraft(page, open, template)
  })
  console.log('OpenReel ' + newBundle.version + ' restored the draft, isolated other conversations, edited and exported the clip.')
  await withBundle(oldBundle, async (page, open) => {
    const original = await open()
    const result = await original.read()
    assert.equal(result.duration, 3)
    assert.equal(result.media[0].name, 'purple.mp4')
    console.log('Old editor reopened the explicit compatibility save with media and timeline.')
  })
} catch (error) {
  console.error(String(error.stack || error).slice(0, 1200))
  process.exitCode = 1
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
