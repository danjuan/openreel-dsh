// Offline reproduction of the two long-varied responses from 57132d94e93b0805.
// OPENREEL_PACKAGE=<unpacked plugin> node test/accept-caption-replay.mjs <matching.tgz>
// Only the request timings and FLAC hashes were retained. The local bridge
// supplies unique stand-in words. This cannot measure recognition accuracy.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, digest, inspectArchive } from '../scripts/harness-package.mjs'
import { runAcceptance } from './accept-fixture.mjs'
import { synthesize } from './accept-speech.mjs'
import { scenes } from './caption-varied-fixture.mjs'
import { watchCaptionConfirmations } from './chat-workflow.mjs'

const fixture = readFileSync(new URL('./caption-replay.json', import.meta.url))
const { sourceClient, requests } = JSON.parse(fixture)
const output = resolve(process.env.OPENREEL_PACKAGE_RESULTS || 'output/captions-fix','replay')
process.env.OPENREEL_ACCEPT_DIR = output
const directory = resolve(process.env.OPENREEL_PACKAGE || 'dist')
const rate = 16000
const report = { mode:'replay', live:false, text:'synthetic labels', status:'incomplete',
  sourceClient, fixture:digest(fixture) }
mkdirSync(output, { recursive:true })
const write = () => writeFileSync(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n')
const label = i => 'Line' + String(i + 1).padStart(2, '0')

// Once per run, reconstruct the same 32 independent clips as accept-long.
function speech() {
  assert.equal(scenes.length, 32)
  const audio = Buffer.alloc(320 * rate * 2)
  const midpoints = scenes.map((scene, i) => {
    const { pcm, spans:[[start,end]] } = synthesize('zh', [scene])
    assert.ok(pcm.length <= 10 * rate * 2)
    pcm.copy(audio, i * 10 * rate * 2)
    return i * 10 + (start + end) / 2
  })
  return { audio, midpoints }
}

// Each recorded request contains two reference utterances. Only the first
// two rows contain their midpoints. Keep *all* other rows in the fake SRT.
function response(index, mode) {
  const stamp = t => new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace('.', ',')
  const cues = requests[index][mode].map(([startTime,endTime], j) => ({
    startTime, endTime, text:j < 2 ? label(index * 2 + j) : 'Extra' + index + '-' + j,
  }))
  const srt = cues.map(({ startTime,endTime,text }, i) =>
    [i + 1, stamp(startTime) + ' --> ' + stamp(endTime), text].join('\n')).join('\n\n')
  return { cues, srt }
}

function expectedLines(mode, midpoints) {
  const rows = requests.flatMap(({ start,duration,...item }, i) => item[mode].map(([a,b], j) => {
    assert.ok(a >= 0 && a < b && b <= duration)
    const hits = midpoints.filter(t => start + a <= t && t <= start + b)
    assert.deepEqual(hits, j < 2 ? [midpoints[i * 2 + j]] : [])
    return { start:start + a, end:start + b, text:j < 2 ? label(i * 2 + j) : undefined }
  }))
  assert.equal(rows.length, mode === 'manual' ? 34 : 51)
  const lines = rows.filter(row => row.text)
  assert.equal(lines.length, 32)
  assert.deepEqual([lines[19].end, lines[31].end], [192.72, 312.8])
  // Measured independently in 10 ms windows of the synthetic PCM. In the
  // automatic run the first extra starts in pure silence, away from 192.72.
  if (mode === 'manual') lines[19].end = 192.86
  lines[31].end = 312.99
  return lines
}

async function stored(frame, scope, clipId) {
  return frame.evaluate(async (iframe, { scope,clipId }) => {
    const wait = req => new Promise((ok,bad) => {
      req.onsuccess = () => ok(req.result)
      req.onerror = () => bad(req.error)
    })
    const db = await wait(iframe.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const key = [scope.workspaceId,scope.sessionId]
      const store = db.transaction('projects').objectStore('projects')
      const [{ project, revision }, task] = await Promise.all([
        wait(store.get(key)), wait(store.get([...key, 'captions', clipId])),
      ])
      return {
        revision, batches:task?.batches.map(b => [b.start, b.end]),
        clips:project.timeline.tracks.flatMap(track => track.clips.map(clip => clip.id)),
        lines:(project.textClips ?? []).map(c => ({
          start:c.startTime, end:c.startTime + c.duration, text:c.text,
          linked:c.metadata?.captionSourceClipId === clipId,
        })).sort((a,b) => a.start - b.start),
      }
    } finally { db.close() }
  }, { scope, clipId })
}

async function replay(mode, { audio, midpoints }, { page, editor, tools, frame, scope, sample, execute, read, open }) {
  const automatic = mode === 'automatic'
  const expected = expectedLines(mode, midpoints)
  const run = report[mode] = { verified:false, requests:[], received:0 }
  const file = join(dirname(sample), 'replay.wav')
  execFileSync('ffmpeg', ['-v','error','-f','s16le','-ar','16000','-ac','1','-i','pipe:0',file], { input:audio })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
    tools.getByRole('button', { name:'导入素材' }).click()])
  await chooser.setFiles(file)
  await editor.locator('.dsh-tools[aria-busy="false"]').waitFor({ timeout:30000 })
  await tools.getByText('未保存').waitFor()
  await tools.getByRole('button', { name:'保存草稿' }).click()
  await tools.getByText(/已保存/).waitFor()
  const draft = await read()
  const insert = await execute({ action:'insert', mediaId:draft.media[0].id, startTime:0, expectedRevision:draft.revision })
  const { clipId,revision } = insert
  assert.equal(insert.duration, 320)
  const failure = Promise.withResolvers()
  failure.promise.catch(() => {})
  await page.exposeFunction('replayRequest', async (version, language, intranetOnly, base64) => {
    try {
      assert.deepEqual([version,language,!!intranetOnly], ['replay','zh',automatic])
      const index = run.requests.length
      const { start,duration,batch,fixtureSha256 } = requests[index]
      const data = Buffer.from(base64, 'base64')
      const hash = digest(data)
      assert.equal(hash, fixtureSha256, 'FLAC mismatch at request ' + (index + 1))
      const decoded = execFileSync('ffmpeg', ['-v','error','-xerror','-f','flac','-i','pipe:0','-f','s16le','pipe:1'],
        { input:data, maxBuffer:16*1024*1024 })
      assert.ok(decoded.equals(audio.subarray(start * rate * 2, (start + duration) * rate * 2)))
      const pending = await stored(frame, scope, clipId)
      assert.deepEqual([pending.revision,pending.lines,pending.batches], [revision,[],[[0,300],[298,320]]])
      const result = response(index, mode)
      run.requests.push({ batch,start,duration,hash,pcmMatched:true,cues:result.cues.length })
      run.received += result.cues.length
      return result
    } catch (error) {
      failure.reject(error)
      throw error
    }
  })
  await frame.evaluate(iframe => {
    const w = iframe.contentWindow
    w.openReelDsh.setCaptionBridge({
      signal:new w.AbortController().signal,
      settings:async () => ({ endpoint:'offline-replay', version:'replay' }),
      transcribe:(version,bytes,language,_signal,intranetOnly) => {
        const chunks = []
        for (let i=0; i<bytes.length; i+=24576) chunks.push(w.btoa(String.fromCharCode(...bytes.subarray(i, i+24576))))
        return window.replayRequest(version, language, intranetOnly, chunks.join(''))
      },
    })
  })
  function verify(lines) {
    assert.equal(lines.length, 32)
    for (const [i,line] of lines.entries()) {
      assert.equal(line.text, expected[i].text)
      assert.ok(Math.abs(line.start - expected[i].start) < 1e-6 && Math.abs(line.end - expected[i].end) < 1e-6,
        'Changed timing for line ' + (i+1))
      assert.deepEqual(midpoints.filter(t => line.start <= t && t <= line.end), [midpoints[i]])
    }
  }
  const confirmations = await watchCaptionConfirmations(frame)
  const cmd = { action:'caption_start', clipId, expectedRevision:revision, language:'zh' }
  // The trusted context is simulated, as in accept-long. No model or
  // caption client is involved in this local regression.
  const job = automatic ? await frame.evaluate((iframe,cmd) => iframe.contentWindow.openReelDsh.execute(cmd, {
    captionIntent:'a'.repeat(64), deadline:Date.now()+30000, signal:new AbortController().signal, isActive:async () => true,
  }), cmd) : await execute(cmd)
  if (!automatic) {
    const dialog = editor.getByRole('dialog', { name:'云端自动字幕' })
    const button = name => dialog.getByRole('button', { name,exact:true })
    await button('生成云端字幕').waitFor()
    assert.equal(run.requests.length, 0)
    await button('生成云端字幕').click()
    await Promise.race([button('保存可编辑字幕').waitFor({ timeout:90000 }), failure.promise])
    const preview = await dialog.locator('ol > li').evaluateAll(rows => rows.map(row => {
      const [start,end] = row.querySelector('small').textContent.match(/[\d.]+/g).map(Number)
      return { start,end,text:row.querySelector('div').textContent }
    }))
    verify(preview)
    run.reviewed = preview.length
    assert.equal((await read()).revision, revision)
    await button('保存可编辑字幕').click()
  }
  const committed = editor.locator('[data-pi-draft-revision="' + (revision+1) + '"][data-pi-draft-dirty="false"]')
  await Promise.race([committed.waitFor({ timeout:90000 }), failure.promise])
  run.confirmations = await confirmations()
  assert.equal(run.confirmations, automatic ? 0 : 1)
  assert.equal(run.requests.length, 16)
  assert.equal(run.received, automatic ? 51 : 34)
  const status = await execute({ action:'job', operation:'status', jobId:job.jobId })
  assert.deepEqual([status.status,status.totalBatches,status.completedBatches,status.captionCount,status.savedRevision],
    ['completed',2,2,32,revision+1])
  async function check(panel, rev, visible) {
    const state = await stored(panel.frame, scope, clipId)
    assert.deepEqual([state.revision,state.clips,state.batches], [rev,[clipId],undefined])
    if (visible) {
      verify(state.lines)
      assert.ok(state.lines.every(line => line.linked))
    } else assert.deepEqual(state.lines, [])
    assert.equal((await panel.execute({ action:'inspect', operation:'items' })).total, visible ? 33 : 1)
    return state
  }
  const saved = await check({ frame,execute }, revision+1, true)
  run.saved = saved.lines.length
  run.ranges = saved.lines.map(line => [line.start, line.end])
  const reopened = await open()
  assert.deepEqual(await check(reopened, revision+1, true), saved)
  await reopened.execute({ action:'operate', operation:'undo', expectedRevision:revision+1 })
  const undone = await open()
  await check(undone, revision+2, false)
  await undone.execute({ action:'operate', operation:'redo', expectedRevision:revision+2 })
  assert.deepEqual(await check(await open(), revision+3, true), { ...saved,revision:revision+3 })
  Object.assign(run, { verified:true, unmatched:0, reopened:true, undo:true, reopenedRedo:true })
  console.log('Offline caption replay', mode, run.received, 'rows,', run.saved, 'verified labels')
}

write()
try {
  assert.ok(process.argv[2]?.endsWith('.tgz') && process.argv.length === 3, 'Pass the matching .tgz')
  const archive = inspectArchive(resolve(process.argv[2]))
  assert.equal(describe(directory).tree, archive.tree)
  Object.assign(report, { archive:archive.hash, tree:archive.tree, client:digest(readFileSync(join(directory,'client.js'))) })
  assert.equal(requests.length, 16)
  const fixtureAudio = speech()
  for (const mode of ['manual','automatic']) {
    await runAcceptance(mode, context => replay(mode, fixtureAudio, context))
    write()
  }
  assert.equal(describe(directory).tree, archive.tree)
  report.status = 'passed'
} catch (error) {
  // Keep OS synthesis arguments, media paths and browser state out of logs.
  const at = error.stack?.split('\n').filter(line => /accept-caption-replay\.mjs:\d+/.test(line)).slice(0,3)
  console.error('Offline caption replay failed', error.name, at)
  if (error.name === 'AssertionError') console.error(String(error.message).split('\n')[0])
  process.exitCode = 1
} finally {
  write()
}
