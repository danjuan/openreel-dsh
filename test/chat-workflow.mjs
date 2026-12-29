// Runs after the existing revision-8 fixture. This peer only sees the same
// declarations and tool results as a model. It cannot drive the editor UI.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { editingSkill } from '../src/host/skill.js'

const fileName = 'chat video.mp4'
const line = '仅在编辑器中可见的字幕'
const secondLine = '第二条测试字幕'
const started = 'OpenReel intake ready'
const finished = 'OpenReel undo verified'
const firstPrompt = 'OpenReel intake test'
const secondPrompt = 'OpenReel verify test'
const batchPrompt = 'OpenReel batch test'
const undoPrompt = 'OpenReel batch undo'
const redoPrompt = 'OpenReel batch redo'
const batchFiles = ['批量 1.mp4', '批量 2.mp4']
const batchSaved = 'OpenReel batch saved'
const batchUndone = 'OpenReel batch undone'
const batchRestored = 'OpenReel batch restored'
const call = (action, args) => ({ name: 'openreel', input: { action, ...args } })

// Observe what reached the provider before it answered. An old skill result,
// a catalog entry or a follow-up tool call cannot satisfy this check.
export function injectedEditingSkill(turns, prompt) {
  const text = turns.filter(b => b.type === 'text').map(b => b.text).join('\n')
  const offset = text.lastIndexOf(prompt)
  assert.ok(offset >= 0, 'Missing current test prompt')
  const current = text.slice(offset)
  const sections = current.split('<skill_content name="openreel-editing">')
  assert.equal(sections.length - 1, 1, 'Expected one OpenReel skill on this turn')
  const body = sections[1].split('</skill_content>')[0]
  assert.ok(body.includes('<skill_instructions>\n' + editingSkill.content + '\n</skill_instructions>'),
    'Incomplete editing instructions in first model request')
  return body
}

// A final screenshot would miss a dialog that flashed during transcription.
// Keep references to approval dialogs only in this test's browser context.
export async function watchCaptionConfirmations(frame) {
  const handle = await frame.evaluateHandle(iframe => {
    const doc = iframe.contentDocument
    const selector = 'dialog.dsh-captions'
    const seen = new Set(doc.querySelectorAll(selector))
    const check = changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.matches(selector)) seen.add(node)
        for (const dialog of node.querySelectorAll(selector)) seen.add(dialog)
      }
    }
    const observer = new MutationObserver(check)
    observer.observe(doc, { subtree: true, childList: true })
    return () => {
      check(observer.takeRecords())
      observer.disconnect()
      if (doc !== iframe.contentDocument) throw new Error('The observed editor was replaced.')
      return seen.size
    }
  })
  return async () => {
    try { return await handle.evaluate(stop => stop()) }
    finally { await handle.dispose() }
  }
}

export async function dropVideos(page, paths) {
  const files = await Promise.all(paths.map(async path => ({
    name: basename(path), bytes: (await readFile(path)).toString('base64'),
  })))
  const drop = await page.evaluateHandle(files => {
    const transfer = new DataTransfer()
    for (const { name, bytes } of files) {
      const data = Uint8Array.from(atob(bytes), character => character.charCodeAt(0))
      transfer.items.add(new File([data], name, { type: 'video/mp4' }))
    }
    return transfer
  }, files)
  try {
    for (const type of ['dragenter', 'dragover', 'drop']) await page.locator('body').dispatchEvent(type, { dataTransfer: drop })
  } finally {
    await drop.dispose()
  }
  for (const { name } of files) await page.locator(`[title="${name}"]`).filter({ hasText: /MP4/ }).first().waitFor()
}

// The narrow player puts this button in a popover. Each inspection refreshes
// all refs, so locate and use each button before inspecting the next one.
function* turnGridOff(expectedRevision) {
  function* button(query) {
    const page = yield call('inspect', { operation: 'controls', query })
    assert.equal(page.revision, expectedRevision)
    return page.entries.find(item => item.role === 'button' && item.label === query && !item.disabled)
  }
  function* click(control) {
    assert.ok(control?.ref)
    const result = yield call('operate', { operation: 'control.click', expectedRevision, params: { ref: control.ref } })
    assert.equal(result.status, 'dispatched')
    assert.equal(result.revision, expectedRevision)
  }
  let grid = yield* button('构图网格')
  if (!grid) {
    const options = yield* button('更多预览选项')
    yield* click(options)
    grid = yield* button('构图网格')
  }
  assert.equal(grid?.pressed, 'true')
  yield* click(grid)
  const state = yield call('inspect', { operation: 'state' })
  assert.equal(state.revision, expectedRevision)
  assert.equal(state.preview.showCompositionGrid, false)
}

// The two cues start 0.25 s and 1.5 s into the original media. Inspect actual
// overlay entries after every commit, including each undo. The edit response
// alone describes only the source clip and a caption count.
function* editCaptions(source, revision) {
  const { id: clipId, startTime, inPoint, duration } = source
  const full = [[0.25, 0.75], [1.5, 0.5]]
  function* inspect(start, offset, length, ranges) {
    const page = yield call('inspect', { operation: 'items', query: clipId })
    assert.equal(page.revision, revision)
    const clip = page.entries.find(c => c.id === clipId)
    assert.deepEqual([clip.mediaId, clip.startTime, clip.inPoint, clip.duration], [source.mediaId, start, offset, length])
    const captions = page.entries.filter(item => item.sourceClipId === clipId).sort((a, b) => a.startTime - b.startTime)
    assert.deepEqual(captions.map(c => [c.caption, c.startTime, c.duration]), ranges.map(([t, d]) => [true, start + t, d]))
    return captions.map(c => c.id)
  }
  function* edit(action, params) {
    const result = yield call(action, { expectedRevision: revision, ...params })
    assert.equal(result.revision, revision + 1)
    revision = result.revision
  }
  const original = yield* inspect(startTime, inPoint, duration, full)
  assert.equal(new Set(original).size, 2)
  yield* edit('move', { clipId, startTime: startTime + 2 })
  assert.deepEqual(yield* inspect(startTime + 2, inPoint, duration, full), original)
  yield* edit('operate', { operation: 'undo' })
  assert.deepEqual(yield* inspect(startTime, inPoint, duration, full), original)
  yield* edit('trim', { clipId, inPoint: inPoint + 0.5, duration: 0.75 })
  assert.deepEqual(yield* inspect(startTime, inPoint + 0.5, 0.75, [[0, 0.5]]), original.slice(0, 1))
  yield* edit('operate', { operation: 'undo' })
  assert.deepEqual(yield* inspect(startTime, inPoint, duration, full), original)
  // Undo just the caption save, leaving the imported media and insertion.
  yield* edit('operate', { operation: 'undo' })
  assert.deepEqual(yield* inspect(startTime, inPoint, duration, []), [])
  return revision
}

function* place(input, revision) {
  const imported = yield call('import_media', { inputId: input.inputId, expectedRevision: revision })
  assert.equal(imported.revision, revision + 1)
  assert.ok(imported.mediaId)
  const fromInput = { inputId: input.inputId, mediaId: imported.mediaId }
  const inserted = yield call('insert', { ...fromInput, expectedRevision: imported.revision })
  assert.equal(inserted.revision, imported.revision + 1)
  const clips = inserted.tracks.flatMap(track => track.clips).filter(c => c.mediaId === imported.mediaId)
  assert.equal(clips.length, 1)
  const clipId = clips[0].id
  assert.equal(inserted.clipId, clipId)
  return { fromInput, source: clips[0], revision: inserted.revision }
}

function* waitForCaption(task) {
  assert.equal(task.status, 'running')
  assert.ok(task.jobId)
  let job = task
  for (let i = 0; i < 60 && ['running', 'saving'].includes(job.status); i++) {
    job = yield call('job', { operation: 'status', jobId: task.jobId })
    assert.equal(job.jobId, task.jobId)
  }
  return job
}

function* batchCaptions(revision) {
  const files = yield call('inputs')
  assert.deepEqual(files.inputs.map(input => input.name).sort(), batchFiles)
  const sources = []
  for (const input of files.inputs) {
    const placed = yield* place(input, revision)
    sources.push(placed.source)
    revision = placed.revision
  }
  const clipIds = sources.map(clip => clip.id)
  assert.notEqual(clipIds[0], clipIds[1])
  const task = yield call('caption_start', { clipIds, expectedRevision: revision, language: 'zh' })
  assert.deepEqual(task.clipIds, clipIds)
  const job = yield* waitForCaption(task)
  assert.equal(job.status, 'completed')
  assert.equal(job.captionCount, 4)
  assert.deepEqual(job.clipIds, clipIds)
  assert.deepEqual([job.totalClips, job.completedClips, job.skippedClipIds], [2, 2, []])
  assert.equal(job.savedRevision, revision + 1)
  assert.equal(job.revision, job.savedRevision)
  revision = job.savedRevision

  function* check(withCaptions) {
    const ids = []
    for (const source of sources) {
      const items = yield call('inspect', { operation: 'items', query: source.id })
      assert.equal(items.revision, revision)
      assert.ok(items.entries.some(item => item.id === source.id && item.mediaId === source.mediaId))
      const cues = items.entries.filter(item => item.sourceClipId === source.id).sort((a, b) => a.startTime - b.startTime)
      assert.deepEqual(cues.map(c => [c.caption, c.startTime, c.duration]), withCaptions
        ? [[true, source.startTime + 0.25, 0.75], [true, source.startTime + 1.5, 0.5]] : [])
      ids.push(...cues.map(cue => cue.id))
    }
    return ids
  }
  const ids = yield* check(true)
  assert.equal(new Set(ids).size, 4)
  yield { type: 'text', text: batchSaved }
  const undo = yield call('operate', { operation: 'undo', expectedRevision: revision })
  assert.equal(undo.revision, revision + 1)
  revision = undo.revision
  assert.deepEqual(yield* check(false), [])
  yield { type: 'text', text: batchUndone }
  const redo = yield call('operate', { operation: 'redo', expectedRevision: revision })
  assert.equal(redo.revision, revision + 1)
  revision = redo.revision
  assert.deepEqual(yield* check(true), ids)
  return { type: 'text', text: batchRestored }
}

// Consume one actual result per step. No synthetic IDs, paths, clip metadata,
// revision numbers, upload authorization or subtitle text go into tool calls.
function* script(desktopFile, skill) {
  assert.match(skill, /inputs[\s\S]*import_media[\s\S]*caption_start/)
  const before = yield call('read')
  assert.equal(before.revision, desktopFile ? 0 : 8)
  assert.ok(!before.media.some(item => item.name === (desktopFile || fileName)))
  const files = yield call('inputs')
  assert.equal(files.inputs.length, 1)
  const [input] = files.inputs
  assert.equal(input.name, desktopFile || fileName)
  const { fromInput, source, revision: expectedRevision } = yield* place(input, before.revision)
  const clipId = source.id
  const retried = yield call('insert', { ...fromInput, expectedRevision })
  assert.equal(retried.reused, true)
  assert.equal(retried.clipId, clipId)
  assert.equal(retried.revision, expectedRevision)
  const grid = yield call('operate', { expectedRevision, operation: 'preview.grid', params: { enabled: true } })
  assert.equal(grid.revision, expectedRevision)
  const state = yield call('inspect', { operation: 'state' })
  assert.equal(state.revision, expectedRevision)
  assert.equal(state.preview.showCompositionGrid, true)
  const task = yield call('caption_start', { clipId, expectedRevision, language: 'zh' })
  assert.equal(task.revision, expectedRevision)
  assert.equal(task.clipId, clipId)
  assert.ok(task.jobId)
  if (desktopFile) {
    const job = yield* waitForCaption(task)
    if (job.status === 'settings_required') assert.equal(job.revision, expectedRevision)
    else {
      assert.equal(job.status, 'completed')
      assert.equal(job.captionCount, 3)
      assert.equal(job.savedRevision, expectedRevision + 1)
    }
    return { type:'text', text:started + ' ' + job.status }
  }
  const status = () => call('job', { operation: 'status', jobId: task.jobId })
  const pending = yield status()
  assert.ok(['loading', 'awaiting_upload', 'settings_required'].includes(pending.status))
  assert.equal(pending.revision, expectedRevision)
  yield { type: 'text', text: started }

  const saved = yield status()
  assert.equal(saved.status, 'completed')
  assert.equal(saved.captionCount, 2)
  assert.equal(saved.savedRevision, expectedRevision + 1)
  const repeated = yield call('inputs')
  assert.equal(repeated.inputs.length, 1)
  const [reference] = repeated.inputs
  assert.equal(reference.name, input.name)
  assert.notEqual(reference.inputId, input.inputId)
  const duplicate = yield call('import_media', { expectedRevision: saved.savedRevision, inputId: reference.inputId })
  assert.equal(duplicate.revision, saved.savedRevision)
  assert.equal(duplicate.mediaId, fromInput.mediaId)
  assert.equal(duplicate.reused, true)
  yield* turnGridOff(duplicate.revision)
  const undone = yield* editCaptions(source, duplicate.revision)
  assert.equal(undone, saved.savedRevision + 5)
  const check = yield call('read')
  assert.equal(check.revision, undone)
  assert.equal(check.media.filter(item => item.name === fileName).length, 1)
  assert.ok(check.tracks.some(track => track.clips.some(clip => clip.id === clipId)))
  yield { type: 'text', text: finished }
  return yield* batchCaptions(undone)
}

export function createChatScenario(desktopFile, verified) {
  let steps
  const followUps = new Map([[started, secondPrompt], [finished, batchPrompt], [batchSaved, undoPrompt], [batchUndone, redoPrompt]])
  let last
  let sequence = 0
  return function reply(request, turns, fail) {
    const tagged = tag => turns.some(b => b.type === 'text' && b.text.includes(tag))
    if (!tagged(firstPrompt) && ![...followUps.values()].some(tagged)) return
    try {
      if (!steps) {
        assert.ok(request.tools?.some(tool => tool.name === 'skill'))
        steps = script(desktopFile, injectedEditingSkill(turns, firstPrompt))
        verified('intake')
      }
      let data
      if (last?.name) {
        const block = turns.findLast(b => b.type === 'tool_result' && b.tool_use_id === last.id)
        if (!block || block.is_error) return fail('Missing or failed ' + (last.input.action || last.name))
        const raw = typeof block.content === 'string' ? block.content :
          block.content.filter(b => b.type === 'text').map(b => b.text).join('')
        if (raw.includes(line) || raw.includes(secondLine) || raw.includes('127.0.0.1:') || /"(?:base64|attachmentId)"/.test(raw)) {
          return fail('Private data in tool response')
        }
        data = JSON.parse(raw)
      } else if (last && (!followUps.has(last.text) || !tagged(followUps.get(last.text)))) {
        return last
      } else if (last?.text === finished) {
        injectedEditingSkill(turns, batchPrompt)
        verified('batch')
      }
      const next = steps.next(data).value
      if (next.type === 'text') return (last = next)
      if (!request.tools?.some(tool => tool.name === next.name)) return fail('Missing ' + next.name + ' tool.')
      last = { type: 'tool_use', id: 'openreel_chat_' + (++sequence), ...next }
      return last
    } catch (error) {
      const location = error.stack?.match(/chat-workflow\.mjs:\d+/)?.[0] || 'chat-workflow'
      return fail('Invalid ' + (last?.input?.action || last?.name || 'chat') + ' result at step ' + sequence +
        ' (' + error.name + ' at ' + location + ')')
    }
  }
}

// Check durable editor state independently of tool output. This disposable
// profile has a single draft and no personal media.
export async function stored(frame, sourceName = fileName) {
  return frame.evaluate(async (iframe, name) => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(iframe.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const store = db.transaction('projects').objectStore('projects')
      const keys = await read(store.getAllKeys())
      const draft = await read(store.get(keys.find(key => key.length === 2)))
      const media = draft.project.mediaLibrary.items.filter(item => item.name === name)
      const clips = draft.project.timeline.tracks.flatMap(track => track.clips).filter(clip => clip.mediaId === media[0]?.id)
      const captions = draft.project.textClips.filter(item => clips[0] && item.metadata?.captionSourceClipId === clips[0].id)
      const otherTitles = draft.project.textClips.filter(item => !captions.includes(item))
        .map(item => [item.id, item.text, item.startTime, item.duration, item.metadata?.captionSourceClipId])
        .sort(([a], [b]) => a.localeCompare(b))
      return { revision: draft.revision, media: media.length, clips: clips.length, captions: captions.map(item => item.text), otherTitles }
    } finally {
      db.close()
    }
  }, sourceName)
}

export async function testChatWorkflow({ page, frame, editor, composer, selectExpert }, model, sample, artifacts) {
  const file = sample(fileName, 'testsrc2=alpha=255', 3, 510)
  const uploads = []
  const expectedUpload = ['POST', '/transcribe', true, true]
  const service = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    uploads.push([request.method, request.url, body.includes('audio/flac'), body.includes('fLaC')])
    // Distinguish the two clips by their FLAC sample count. A swapped or
    // duplicated response must fail even when the number of cues is correct.
    const header = body.indexOf('fLaC')
    if (header < 0 || body.length < header + 26) return response.writeHead(400).end()
    const seconds = Number(body.readBigUInt64BE(header + 18) & ((1n << 36n) - 1n)) / 16000
    const suffix = seconds > 3.5 ? '乙' : ''
    response.writeHead(200, { 'Content-Type': 'application/x-subrip' })
      .end('1\n00:00:00,250 --> 00:00:01,000\n' + line + suffix +
        '\n\n2\n00:00:01,500 --> 00:00:02,000\n' + secondLine + suffix + '\n')
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const endpoint = 'http://127.0.0.1:' + service.address().port
  const saved = revision => editor.locator(`[data-pi-draft-revision="${revision}"][data-pi-draft-dirty="false"]`)
  async function send(message, expected) {
    await composer.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' ' + message)
    await page.keyboard.press('Enter')
    await page.getByText(expected, { exact: true }).or(page.getByText(/OpenReel E2E failed:/)).last()
      .waitFor({ timeout: 45000 })
    assert.equal(model.error, undefined)
  }
  try {
    await saved(8).waitFor()
    const { otherTitles } = await stored(frame)
    assert.ok(otherTitles.length >= 3)
    const overlay = editor.locator('.pi-preview div[aria-label="构图网格"], .pi-preview div[aria-label="Composition grid"]')
    // A Web drop creates an uploaded file attachment. Desktop drops serialize
    // as a quoted absolute @path, which the follow-up uses for the same file.
    await dropVideos(page, [file])
    await selectExpert()
    const manual = await watchCaptionConfirmations(frame)
    await send(firstPrompt + ' 打开字幕审核面板，等待我确认后再发送原声，并打开构图网格。', started)
    await overlay.waitFor()
    const dialog = editor.getByRole('dialog', { name: '云端自动字幕' })
    const button = name => dialog.getByRole('button', { name, exact: true })
    await button('字幕服务设置').click()
    await dialog.getByLabel('字幕服务地址').fill(endpoint)
    await button('保存并启用字幕服务').click()
    await button('生成云端字幕').waitFor()
    const inserted = { revision: 10, media: 1, clips: 1, captions: [], otherTitles }
    assert.deepEqual(await stored(frame), inserted)
    assert.deepEqual(uploads, [])
    await button('生成云端字幕').click()
    await dialog.getByText(line, { exact: true }).waitFor()
    await dialog.getByText(secondLine, { exact: true }).waitFor()
    assert.deepEqual(uploads, [expectedUpload])
    assert.deepEqual(await stored(frame), inserted)
    await page.screenshot({ path: join(artifacts, 'chat-subtitle-preview.png') })
    await button('保存可编辑字幕').click()
    await saved(11).waitFor()
    assert.ok(await manual() > 0, 'The observer did not detect the requested review')
    assert.deepEqual(await stored(frame), { ...inserted, revision: 11, captions: [line, secondLine] })
    await send(secondPrompt + ' @"' + file + '" 核实任务及同一素材，用预览按钮关闭构图网格。' +
      '移动再撤销，裁剪再撤销，检查字幕跟随，最后撤销本批字幕。', finished)
    await saved(16).waitFor()
    await overlay.waitFor({ state: 'detached' })
    assert.deepEqual(await stored(frame), { ...inserted, revision: 16 })
    assert.equal(uploads.length, 1)
    console.log('Chat skill, Web drop, desktop @path, deduplicated insert, grid controls, caption approval, linked move/trim and batch undo passed.')

    const batch = [sample(batchFiles[0], 'color=c=teal', 3, 620), sample(batchFiles[1], 'color=c=yellow', 4, 750)]
    await dropVideos(page, batch)
    await selectExpert()
    const confirmations = await watchCaptionConfirmations(frame)
    await send(batchPrompt + ' 给这两个视频都加字幕。', batchSaved)
    assert.deepEqual(model.skillChecks, ['timeline', 'intake', 'batch'])
    console.log('Full OpenReel skill injected before first tool: timeline, intake, batch')
    await saved(21).waitFor()
    assert.equal(await confirmations(), 0)
    const expected = [[line, secondLine], [line + '乙', secondLine + '乙']]
    async function verifyBatch(revision, hasCues) {
      await saved(revision).waitFor()
      for (const [i, name] of batchFiles.entries()) {
        const result = await stored(frame, name)
        assert.deepEqual([result.revision, result.media, result.clips], [revision, 1, 1])
        assert.deepEqual(result.captions, hasCues ? expected[i] : [])
      }
      const original = await stored(frame)
      assert.deepEqual([original.media, original.clips, original.captions], [1, 1, []])
      assert.deepEqual(original.otherTitles.filter(item => !expected.flat().includes(item[1])), otherTitles)
      assert.equal(original.otherTitles.length, otherTitles.length + (hasCues ? 4 : 0))
      assert.deepEqual(uploads, [expectedUpload, expectedUpload, expectedUpload])
      return original.otherTitles
    }
    const savedTitles = await verifyBatch(21, true)
    await page.screenshot({ path: join(artifacts, 'chat-batch-saved.png') })
    await send(undoPrompt + ' 撤销刚才整批字幕，保留两段视频。', batchUndone)
    await verifyBatch(22, false)
    await send(redoPrompt + ' 重做刚才的字幕。', batchRestored)
    assert.deepEqual(await verifyBatch(23, true), savedTitles)
    console.log('Batch chat drop: 2 files, 1 caption job, 0 confirmations, 4 saved cues, 1 undo and 1 redo passed.')
  } catch (error) {
    console.error('Chat workflow:', model.error || error.name)
    await page.screenshot({ path: join(artifacts, 'chat-workflow-error.png') }).catch(() => {})
    throw error
  } finally {
    service.closeAllConnections()
    await new Promise(resolve => service.close(resolve))
  }
}
