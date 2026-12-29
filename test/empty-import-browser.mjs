// Invoked by upgrade-browser.mjs against the new package. Only the Harness
// attachment transport is simulated. Decode, UI, history and IndexedDB are real.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const binding = { workspaceId: 'test-workspace', sessionId: 'empty-chat-import', locale: 'zh-CN' }
const name = '聊天 视频.mp4'
const chunkSize = 384 * 1024

async function connect(frame, seed, disconnect = false) {
  return frame.evaluate((iframe, { seed, name, chunkSize, disconnect }) => {
    const w = iframe.contentWindow
    const controller = new w.AbortController()
    const inputId = 'a'.repeat(64) + '.' + crypto.randomUUID()
    // Pad a valid MP4 with a top-level free box, keeping all sample offsets
    // intact. Never transfer the whole large fixture in one Playwright call.
    const free = new Uint8Array(33 * 1024 * 1024)
    new DataView(free.buffer).setUint32(0, free.length)
    free.set([102, 114, 101, 101], 4)
    for (let i = chunkSize; i < free.length; i += chunkSize) free[i] = i / chunkSize
    free[free.length - 1] = 0xab
    const mp4 = new Blob([Uint8Array.from(atob(seed), c => c.charCodeAt(0)), free])
    const progress = w.inputProgress = { offset: 0, size: mp4.size, pages: 0 }
    w.openReelDsh.setCaptionBridge({
      signal: controller.signal,
      async readInput(id, offset, signal) {
        if (id !== inputId || signal.aborted || offset !== progress.offset || offset >= mp4.size) {
          throw new Error('Unexpected attachment request')
        }
        const part = mp4.slice(offset, offset + chunkSize)
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result.split(',')[1])
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(part)
        })
        progress.offset += part.size
        progress.pages++
        // The second page arrives after a disconnect. It must be discarded.
        if (disconnect && progress.pages === 2) controller.abort()
        return { name, type: 'video/mp4', size: mp4.size, base64, done: progress.offset === mp4.size }
      },
    })
    return inputId
  }, { seed, name, chunkSize, disconnect })
}

async function checkStage({ editor, read }, expected) {
  assert.deepEqual(await read(), expected)
  await editor.locator(`[data-pi-draft-revision="${expected.revision}"][data-pi-draft-dirty="false"]`).waitFor()
  const media = editor.locator('#pi-media-pane [data-pi-media-id]')
  const clips = editor.getByTestId('timeline-tracks-scroll').locator('[data-or-clip-id]')
  if (expected.media.length) {
    const toggle = editor.locator('[data-pi-panel-toggle="media"][aria-expanded="false"]')
    if (await toggle.count()) await toggle.click()
    await media.getByRole('img', { name, exact: true }).waitFor()
    assert.equal(await media.getAttribute('data-pi-media-id'), expected.media[0].id)
  } else await media.waitFor({ state: 'detached' })
  if (expected.tracks.length) {
    await clips.getByText(name, { exact: true }).waitFor()
    assert.equal(await clips.getAttribute('data-or-clip-id'), expected.tracks[0].clips[0].id)
  } else await clips.waitFor({ state: 'detached' })
}

export async function verifyEmptyImport(open, home, probeWrites, page) {
  const sample = join(home, name)
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:duration=3:size=480x270:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1:sample_rate=48000',
    '-filter_complex', '[1:a][2:a]concat=n=2:v=0:a=1[a]', '-map', '0:v', '-map', '[a]', '-c:a', 'aac',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', sample])
  const seed = (await readFile(sample)).toString('base64')
  const panel = await open(binding)
  const { frame, read, execute } = panel
  const empty = await read()
  assert.deepEqual(empty, { name: empty.name, revision: 0, duration: 0, media: [], tracks: [] })
  await probeWrites(frame, false)
  const aborted = await connect(frame, seed, true)
  await assert.rejects(execute({ action: 'import_media', inputId: aborted, expectedRevision: 0 }), /no longer current/)
  assert.equal(await frame.evaluate(f => f.contentWindow.inputProgress.pages), 2)
  assert.deepEqual(await frame.evaluate(f => f.contentWindow.testWrites), [])
  await checkStage(panel, empty)

  const inputId = await connect(frame, seed)
  const imported = await execute({ action: 'import_media', inputId, expectedRevision: 0 })
  const { mediaId } = imported
  assert.ok(mediaId)
  assert.deepEqual(imported, { action: 'import_media', revision: 1, mediaId })
  const { size, pages, offset } = await frame.evaluate(f => f.contentWindow.inputProgress)
  assert.ok(size > 32 * 1024 * 1024 && offset === size && pages === Math.ceil(size / chunkSize))
  const library = { ...empty, revision: 1, media: [{ id: mediaId, name, type: 'video', duration: 3 }] }
  await checkStage(panel, library)
  const insert = { action: 'insert', mediaId, inputId, expectedRevision: 1 }
  const { clipId } = await execute(insert)
  const placed = await read()
  assert.ok(clipId)
  assert.deepEqual(placed.tracks.map(t => t.clips), [[{ id: clipId, mediaId, startTime: 0, duration: 3, inPoint: 0, outPoint: 3 }]])
  assert.deepEqual(placed, { ...library, revision: 2, duration: 3, tracks: placed.tracks })
  await checkStage(panel, placed)
  assert.equal((await execute({ ...insert, expectedRevision: 2 })).reused, true)

  let revision = placed.revision
  for (const [operation, state] of [['undo', library], ['undo', empty], ['redo', library], ['redo', placed]]) {
    const result = await execute({ action: 'operate', operation, expectedRevision: revision })
    assert.equal(result.status, 'saved')
    await checkStage(panel, { ...state, revision: ++revision })
  }
  // Each action runs in a fresh document. The original source must survive
  // on the redo side after undoing the import, without an embedded copy.
  for (const [operation, state] of [['undo', library], ['undo', empty], ['redo', library], ['redo', placed]]) {
    const next = await open(binding)
    const result = await next.execute({ action: 'operate', operation, expectedRevision: revision })
    assert.equal(result.status, 'saved')
    await checkStage(next, { ...state, revision: ++revision })
  }
  const reopened = await open(binding)
  await checkStage(reopened, { ...placed, revision })
  await probeWrites(reopened.frame, false)
  const rotated = await connect(reopened.frame, seed)
  assert.notEqual(rotated, inputId)
  const retry = await reopened.execute({ action: 'import_media', inputId: rotated, expectedRevision: revision })
  assert.deepEqual(retry, { ...imported, revision, reused: true })
  const again = await reopened.execute({ ...insert, inputId: rotated, expectedRevision: revision })
  assert.equal(again.reused, true)
  assert.equal(again.clipId, clipId)
  await checkStage(reopened, { ...placed, revision })
  assert.deepEqual(await reopened.frame.evaluate(f => f.contentWindow.testWrites), [])
  console.log('Empty draft, simulated chat input: disconnect, retry, visible media and clip, two undo/redo stages, reopen and replay passed.', { size, pages })
  await verifyPortrait(page, open, reopened, clipId, revision)
}

async function verifyPortrait(page, open, panel, clipId, revision) {
  const edit = async command => {
    const result = await panel.execute({ ...command, expectedRevision: revision })
    assert.equal(result.revision, ++revision)
  }
  const operate = (operation, params = {}) => edit({ action: 'operate', operation, params })
  const trim = () => edit({ action: 'trim', clipId, inPoint: 2, duration: 1 })
  async function inspect(offset, cues, effects = []) {
    const items = await panel.execute({ action: 'inspect', operation: 'items' })
    assert.equal(items.revision, revision)
    const source = items.entries.find(item => item.id === clipId)
    assert.deepEqual([source.startTime, source.inPoint, source.duration], [0, offset, 3 - offset])
    assert.deepEqual(source.effects.map(e => e.type), effects)
    assert.deepEqual(items.entries.filter(c => c.caption).map(c => [c.sourceClipId, c.startTime, c.duration]),
      cues.map(t => [clipId, t, 0.5]))
  }
  const last = '00:00:00,250 --> 00:00:00,750\nSYNC'
  await trim()
  await operate('captions.import', { clipId, text: '1\n' + last })
  await operate('effect.add', { clipId, type: 'brightness', settings: { value: 12 } })
  await inspect(2, [0.25], ['brightness'])
  await operate('undo')
  await inspect(2, [0.25])
  await operate('undo')
  await inspect(2, [])
  await operate('undo')
  await inspect(0, [])
  // Start with two linked cues and two different tones. Only the second of
  // each should survive the trim, the change of canvas and a full reload.
  await operate('captions.import', { clipId, text: '1\n00:00:00,250 --> 00:00:00,750\nFIRST\n\n' +
    '2\n00:00:02,250 --> 00:00:02,750\nSYNC\n' })
  await inspect(0, [0.25, 2.25])
  await trim()
  await operate('draft.settings', { width: 360, height: 640, frameRate: 30 })
  await inspect(2, [0.25])
  panel = await open(binding)
  await inspect(2, [0.25])
  const state = await panel.execute({ action: 'inspect', operation: 'state' })
  assert.deepEqual([state.settings.width, state.settings.height, state.settings.frameRate], [360,640,30])
  const plan = await panel.execute({ action: 'export', operation: 'plan', preset: 'mp4' })
  assert.deepEqual([plan.duration, plan.settings.width, plan.settings.height], [1,360,640])
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    panel.execute({ action: 'export', operation: 'start', preset: 'mp4', expectedRevision: revision }),
  ])
  const folder = process.env.OPENREEL_TEST_ARTIFACTS || 'output/playwright'
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'agent-portrait.mp4')
  await download.saveAs(file)
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',file]))
  const video = streams.find(s => s.codec_type === 'video')
  assert.deepEqual([video.width, video.height, Number(video.nb_frames), Number(video.duration)], [360,640,30,1])
  const decode = (time, ...args) => execFileSync('ffmpeg', ['-loglevel','error','-ss',time,'-i',file,...args,'-'])
  const pcm = decode('0.25','-t','0.5','-ac','1','-ar','48000','-f','f32le')
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4)
  const hz = samples.reduce((n, y, i) => n + (y > 0 && samples[i-1] <= 0 ? 2 : 0), 0)
  assert.ok(Math.abs(hz - 880) < 8, 'Expected the last tone after trimming, got ' + hz)
  const pixels = ['0.10','0.50','0.90'].map(time =>
    decode(time,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo')
      .reduce((n,c,i) => n + Number(i % 3 === 1 && c > 160), 0))
  assert.deepEqual(pixels.map(n => n > 25), [false,true,false], 'Subtitle pixels before, during, after: ' + pixels)
  console.log('Trim, caption, brightness and three separate undos passed. Reopened portrait MP4 verified.',
    { frames: 30, hz, pixels })
  await verifyInspector(page, panel, clipId, revision)
}

async function verifyInspector(page, { editor, execute, read }, clipId, revision) {
  const query = operation => execute({ action:'inspect', operation })
  const view = async (operation, params) => {
    const response = await execute({ action:'operate', operation, params, expectedRevision: revision })
    assert.equal(response.revision, revision)
    assert.equal(response.status, 'view')
    return response.workspace
  }
  const add = async (operation, params) => {
    const response = await execute({ action:'operate', operation, params, expectedRevision: revision })
    assert.equal(response.revision, ++revision)
  }
  const { media } = await read()
  const extra = await execute({ action:'insert', mediaId:media[0].id, expectedRevision:revision })
  assert.equal(extra.revision, ++revision)
  await add('effect.add', { clipId, type:'brightness', settings:{ value:12 } })
  await add('track.add', { type:'graphics', name:'Overlay' })
  const trackId = (await query('tracks')).entries.find(t => t.name === 'Overlay').id
  await add('shape.add', { trackId, startTime:0, duration:1, type:'rectangle' })
  await add('svg.add', { trackId, startTime:1, duration:1, icon:'arrow' })
  const { entries } = await query('items')
  const caption = entries.find(item => item.caption)
  const shape = entries.find(item => item.type === 'shape')
  const svg = entries.find(item => item.type === 'svg')
  assert.ok(caption && shape && svg)
  const compared = new Set()
  const discovered = new Set()
  const header = id => editor.locator('#pi-inspector-pane [data-section-id="' + id + '"] > [aria-expanded]').first()
  for (const [ids, expected] of [[[clipId],'auto-captions'], [[caption.id],'text-properties'],
    [[shape.id],'shape-properties'], [[svg.id],'svg-properties'], [[clipId,extra.clipId,caption.id],'batch-actions']]) {
    await view('selection.set', { ids })
    await header(expected).waitFor({ timeout:5000 })
    const { workspace } = await query('state')
    const mounted = await editor.locator('#pi-inspector-pane [data-section-id] > [aria-expanded]').evaluateAll(els =>
      els.map(el => el.parentElement.dataset.sectionId))
    assert.deepEqual(workspace.sections.map(s => s.id), mounted)
    for (const { id,expanded } of workspace.sections) {
      if (compared.has(id)) continue
      // Compare a trusted keyboard action with the Agent from the same state.
      const button = header(id)
      await button.press('Enter', { timeout:5000 })
      const manual = await button.getAttribute('aria-expanded')
      assert.equal(manual, String(!expanded), id)
      await button.press('Enter', { timeout:5000 })
      assert.equal(await button.getAttribute('aria-expanded'), String(expanded), id)
      const result = await view('workspace.section',{ id,enabled:!expanded })
      assert.equal(await button.getAttribute('aria-expanded'),manual,id)
      assert.equal(result.sections.find(s => s.id === id).expanded, !expanded,id)
      await view('workspace.section',{ id,enabled:expanded })
      compared.add(id)
    }
    for (const tab of new Set(workspace.sections.map(s => s.tab).filter(Boolean))) {
      if (discovered.has(tab)) continue
      const state = await view('workspace.tab',{ tab })
      assert.equal(state.inspector,tab)
      assert.ok(state.sections.some(s => s.tab === tab && s.expanded))
      discovered.add(tab)
    }
  }
  const inventory = await readFile(new URL('../docs/agent-coverage.tsv',import.meta.url),'utf8')
  const registered = inventory.split('\n').filter(row => row.split('\t')[1] === 'workspace.section')
    .map(row => row.split('"')[1])
  assert.ok(registered.length > 0)
  assert.deepEqual([...compared].sort(),registered.sort())
  assert.equal(discovered.size,8)
  await page.setViewportSize({width:550,height:820})
  const compact = editor.locator('[data-pi-panel-toggle="inspector"]')
  await compact.waitFor()
  await view('workspace.panel',{ panel:'mediaLibrary',enabled:true })
  await editor.locator('#pi-media-pane').waitFor()
  await view('workspace.panel',{ panel:'inspector',enabled:true })
  await editor.locator('#pi-media-pane').waitFor({ state:'hidden' })
  assert.equal(await compact.getAttribute('aria-expanded'),'true')
  await compact.click()
  assert.equal((await query('state')).workspace.panels.inspector.visible,false)
  await page.setViewportSize({width:1500,height:900})
  assert.equal((await read()).revision, revision)
  console.log('Inspector sections matched manual toggles, including compact panels.', { sections:compared.size, tabs:discovered.size })
}
