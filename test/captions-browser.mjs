import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

const first = '第一句对白'
const second = '第二句对白'
const srt = `\uFEFF1\r\n00:00:00,250 --> 00:00:01,500\r\n${first}\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,250\r\n${second}\r\n`
const headSrt = '1\n00:00:00,250 --> 00:00:01,500\n长片开头\n\n2\n00:04:58,500 --> 00:04:59,250\n交界对白\n'
const tailSrt = '1\n00:00:00,500 --> 00:00:01,250\n交界对白\n\n2\n00:00:20,000 --> 00:00:21,250\n长片结尾\n'

async function checkUpload(home, { method, path, headers, body }, seconds = 5, frequency = 660) {
  assert.equal(method, 'POST')
  assert.equal(path, '/transcribe')
  const form = await new Response(body, { headers: { 'content-type': headers['content-type'] } }).formData()
  assert.deepEqual([...form.keys()].sort(), ['file', 'language'])
  assert.equal(form.get('language'), 'zh')
  const file = form.get('file')
  assert.equal(file.name, 'clip.flac')
  assert.equal(file.type, 'audio/flac')
  const input = Buffer.from(await file.arrayBuffer())
  // ffprobe may close stdin after the first few frames of a long recording.
  const uploaded = join(home, 'uploaded.flac')
  await writeFile(uploaded, input)
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', uploaded]))
  assert.equal(streams.length, 1)
  const [audio] = streams
  assert.equal(audio.codec_name, 'flac')
  assert.equal(Number(audio.sample_rate), 16000)
  assert.equal(audio.channels, 1)
  assert.equal(Number(audio.bits_per_raw_sample), 16)
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', uploaded, '-f', 's16le', '-'],
    { maxBuffer: 12 * 1024 * 1024 })
  assert.equal(pcm.length, seconds * 16000 * 2)
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, 16000)
  const cycles = samples.reduce((n, value, i) => n + (value > 0 && samples[i - 1] <= 0 ? 1 : 0), 0)
  assert.ok(Math.abs(cycles - frequency) < 8, 'Caption upload did not contain the selected audio')
  return pcm
}

// The last caption is far outside the rendered timeline viewport. Inspect the
// saved titles of this clip instead of depending on the timeline's zoom level.
async function readLongClip(frame, clipId) {
  return frame.evaluate(async (iframe, id) => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(iframe.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const store = db.transaction('projects').objectStore('projects')
      const keys = await read(store.getAllKeys())
      const draft = await read(store.get(keys.find(key => key.length === 2)))
      const task = keys.find(key => key[2] === 'captions' && key[3] === id)
      const titles = draft.project.textClips.filter(clip => clip.metadata?.captionSourceClipId === id)
      return {
        completed: task ? (await read(store.get(task))).completed.length : null,
        titles: titles.map(clip => [clip.text, clip.startTime, clip.duration]),
      }
    } finally {
      db.close()
    }
  }, clipId)
}

// Runs only in harness-browser's disposable HOME, after reopening revision 4.
export async function testCloudCaptions({ page, frame, editor, selectExpert }, home, artifacts, restart) {
  const uploads = []
  // Two short requests, one complete batch, one failure and a single retry.
  const replies = [srt, srt, headSrt, null, tailSrt]
  const service = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      uploads.push({ method: request.method, path: request.url, headers: request.headers, body: Buffer.concat(chunks) })
      const result = replies.shift()
      if (result == null) response.writeHead(500).end()
      else response.writeHead(200, { 'Content-Type': 'application/x-subrip; charset=utf-8' }).end(result)
    })
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  try {
    const endpoint = `http://127.0.0.1:${service.address().port}`
    const profile = join(home, '.pi-desktop-openreel-preview')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'openreel-caption-service.json'), JSON.stringify({ endpoint }))

    const timeline = editor.getByTestId('timeline-tracks-scroll')
    let dialog = editor.getByRole('dialog', { name: '云端自动字幕' })
    const button = name => dialog.getByRole('button', { name, exact: true })
    let preview = dialog.locator('ol[aria-label="字幕预览"]')
    const saved = revision => editor.locator(`[data-pi-draft-revision="${revision}"][data-pi-draft-dirty="false"]`)
    async function reopen() {
      await page.getByRole('tab', { name: /视频剪辑/ }).getByRole('button', { name: '关闭' }).click()
      await frame.waitFor({ state: 'detached' })
      await selectExpert()
    }
    const execute = command => frame.evaluate((iframe, command) => iframe.contentWindow.openReelDsh.execute(command, {
      signal: new AbortController().signal, deadline: Date.now() + 60000, isActive: async () => true,
    }), command)
    const [clip] = (await execute({ action: 'read' })).tracks.flatMap(track => track.clips)
    assert.equal(clip.startTime, 2)
    await timeline.getByText('two.mp4').first().click()
    const inspector = editor.locator('[data-pi-panel-toggle="inspector"][aria-expanded="false"]')
    if (await inspector.count()) await inspector.click()
    await editor.getByRole('group', { name: '片段常用操作' }).getByRole('button', { name: '字幕', exact: true }).click()
    await editor.getByRole('button', { name: '云端自动字幕', exact: true }).click()
    assert.equal(await dialog.getByLabel('字幕服务地址').inputValue(), endpoint)
    await button('保存并启用字幕服务').click()
    await dialog.getByLabel('对白语种').selectOption('zh')
    assert.equal(uploads.length, 0)
    await button('生成云端字幕').click()
    await preview.getByText(first, { exact: false }).first().waitFor()
    assert.equal(uploads.length, 1)
    await checkUpload(home, uploads[0])
    assert.match(await preview.innerText(), /2\.250\s*–\s*3\.500/)
    assert.match(await preview.innerText(), /4\.000\s*–\s*5\.250/)
    await editor.locator('[data-pi-draft-revision="4"]').waitFor()
    await page.screenshot({ path: join(artifacts, 'cloud-captions.png') })
    const [download] = await Promise.all([page.waitForEvent('download'), button('保存片段 SRT').click()])
    assert.equal(await readFile(await download.path(), 'utf8'), srt)
    await button('保存可编辑字幕').click()
    await dialog.waitFor({ state: 'hidden' })
    await saved(5).waitFor()
    for (const text of [first, second]) await timeline.getByText(text).first().waitFor({ state: 'attached' })

    await reopen()
    await saved(5).waitFor()
    for (const text of [first, second]) await timeline.getByText(text).first().waitFor({ state: 'attached' })
    const stored = await execute({ action: 'read' })
    assert.equal(stored.revision, 5)
    assert.ok(stored.tracks.some(track => track.role === 'captions'))
    assert.ok(!JSON.stringify(stored).includes(first) && !JSON.stringify(stored).includes(endpoint))

    // Chat may open a review. It cannot approve the upload or the replacement.
    await Promise.all([
      assert.rejects(execute({ action: 'auto_caption', clipId: clip.id, expectedRevision: 5, language: 'zh' }),
        /caption request was cancelled/),
      (async () => {
        await button('生成云端字幕').waitFor()
        assert.equal(uploads.length, 1)
        await button('生成云端字幕').click()
        await preview.waitFor()
        await button('取消').click()
      })(),
    ])
    assert.equal(uploads.length, 2)
    await checkUpload(home, uploads[1])
    assert.deepEqual(await execute({ action: 'read' }), stored)
    console.log('Cloud caption migration, trimmed FLAC, SRT preview and download, save, reopen and chat cancellation passed.')

    // Continuous sound keeps the split at 300 s. The last 2 s of batch 1
    // are the first 2 s of batch 2, which uses a different tone from 298 s.
    const wav = join(home, 'long.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=16000:duration=298',
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=16000:duration=22',
      '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', '-c:a', 'pcm_s16le', wav])
    const tools = editor.locator('.dsh-tools')
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),
      tools.getByRole('button', { name: '导入素材' }).click()])
    await picker.setFiles(wav)
    await tools.getByText('未保存').waitFor()
    await tools.getByRole('button', { name: '保存草稿' }).click()
    await saved(6).waitFor()
    const { media } = await execute({ action: 'read' })
    const source = media.find(item => item.name === 'long.wav')
    const inserted = await execute({ action: 'insert', expectedRevision: 6, mediaId: source.id, startTime: 8 })
    const long = inserted.tracks.flatMap(track => track.clips).find(item => item.mediaId === source.id)
    assert.equal(long.duration, 320)

    await Promise.all([
      assert.rejects(execute({ action: 'auto_caption', clipId: long.id, expectedRevision: 7, language: 'zh' }),
        /caption request was cancelled/),
      (async () => {
        await button('生成云端字幕').click()
        await button('重试第 2 批').waitFor({ timeout: 45000 })
        assert.match(await dialog.innerText(), /已完成\s*1\s*\/\s*2\s*批/)
        assert.equal(uploads.length, 4)
        await button('取消').click()
      })(),
    ])
    await saved(7).waitFor()
    assert.deepEqual(await readLongClip(frame, long.id), { completed: 1, titles: [] })
    const head = await checkUpload(home, uploads[2], 300, 330)
    const failedTail = await checkUpload(home, uploads[3], 22, 880)
    assert.ok(head.subarray(-64000).equals(failedTail.subarray(0, 64000)), 'Expected two seconds of audio overlap')

    // Recreate the browser process and the editor. Only IndexedDB survives.
    ;({ page, frame, editor, selectExpert } = await restart())
    dialog = editor.getByRole('dialog', { name: '云端自动字幕' })
    preview = dialog.locator('ol[aria-label="字幕预览"]')
    await button('继续识别').waitFor()
    assert.match(await dialog.innerText(), /已完成\s*1\s*\/\s*2\s*批/)
    assert.equal(uploads.length, 4, 'Opening a draft must not upload audio automatically')
    await page.screenshot({ path: join(artifacts, 'caption-resume.png') })
    await button('继续识别').click()
    await preview.waitFor()
    assert.equal(uploads.length, 5)
    assert.ok(failedTail.equals(await checkUpload(home, uploads[4], 22, 880)), 'Only the failed batch should be uploaded again')
    assert.deepEqual(await preview.locator('li div').allTextContents(), ['长片开头', '交界对白', '长片结尾'])
    assert.match(await preview.innerText(), /8\.250\s*–\s*9\.500/)
    assert.match(await preview.innerText(), /306\.500\s*–\s*307\.250/)
    assert.match(await preview.innerText(), /326\.000\s*–\s*327\.250/)
    const [merged] = await Promise.all([page.waitForEvent('download'), button('保存片段 SRT').click()])
    const mergedText = await readFile(await merged.path(), 'utf8')
    assert.equal(mergedText.match(/交界对白/g)?.length, 1)
    assert.match(mergedText, /00:05:18,000 --> 00:05:19,250\s+长片结尾/)
    await saved(7).waitFor()
    await button('取消').click()
    await dialog.waitFor({ state: 'hidden' })
    await reopen()
    await button('查看字幕').click()
    await preview.waitFor()
    assert.equal(uploads.length, 5, 'An uncommitted preview must survive reopening without more uploads')
    await button('保存可编辑字幕').click()
    await saved(8).waitFor()
    await reopen()
    await saved(8).waitFor()
    assert.deepEqual(await readLongClip(frame, long.id), {
      completed: null,
      titles: [['长片开头', 8.25, 1.25], ['交界对白', 306.5, 0.75], ['长片结尾', 326, 1.25]],
    })
    assert.equal(await dialog.count(), 0)
    assert.equal(uploads.length, 5)
    console.log('Long captions resumed after a failed batch, merged the overlap and saved one revision.')
  } catch (error) {
    await page.screenshot({ path: join(artifacts, 'caption-error.png') }).catch(() => {})
    throw error
  } finally {
    service.closeAllConnections()
    await new Promise(resolve => service.close(resolve))
  }
}
