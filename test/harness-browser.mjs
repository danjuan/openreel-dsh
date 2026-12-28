// Run against a disposable DSH web profile only. No live provider or user session.
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { startModel } from './loopback-model.mjs'
import { testCloudCaptions } from './captions-browser.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const cli = join(resolve(process.env.DSH_RUNTIME_ROOT), 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const home = await mkdtemp(join(tmpdir(), 'openreel-e2e-'))
const cwd = join(home, 'fixtures')
await mkdir(cwd)
const artifacts = resolve(process.env.OPENREEL_TEST_ARTIFACTS || 'output/playwright')
await mkdir(artifacts, { recursive: true })
const env = { HOME: home, DSH_HOME: join(home, 'dsh'), PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' }
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, env, stdio: 'pipe' })

function sample(file, pattern, seconds, hz) {
  const path = join(cwd, file)
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', pattern +
    ':duration=' + seconds + ':size=480x270:rate=30', '-f', 'lavfi', '-i',
    'sine=frequency=' + hz + ':duration=' + seconds, '-c:v', 'libx264', '-pix_fmt',
    'yuv420p', '-c:a', 'aac', '-shortest', path])
  return path
}

function checkMovie(file) {
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]))
  const video = streams.find(s => s.codec_name === 'h264')
  assert.ok(streams.some(s => s.codec_name === 'aac'))
  assert.equal(Number(video.nb_frames), 210)
  assert.equal(Number(video.duration), 7)
  for (const [time, frequency] of [['1', 400], ['4', 660]]) {
    const common = ['-loglevel', 'error', '-ss', time, '-i', file]
    const pcm = execFileSync('ffmpeg', [...common, '-t', '0.5', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4)
    const hz = samples.reduce((total, y, i) => total + (y > 0 && samples[i-1] <= 0 ? 2 : 0), 0)
    assert.ok(Math.abs(hz - frequency) < 8, 'Unexpected audio at ' + time)
    const [r, g, b] = execFileSync('ffmpeg', [...common, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    assert.ok(time === '1' ? g > 80 : g < 50 && r > 100 && b > 100, 'Unexpected video at ' + time)
  }
}

const samples = [sample('one.mp4', 'testsrc2=alpha=255', 2, 400), sample('two.mp4', 'color=c=purple', 6, 660)]
run('web', '--help')
run('plugin', '--profile', 'web', 'add', resolve(process.env.OPENREEL_PACKAGE || 'dist'))
const model = await startModel()
const server = spawn(process.execPath, [cli, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { cwd, env: { ...env, ...model.env }, stdio: ['ignore', 'pipe', 'pipe'] })
let browser
const errors = []

async function connect(url) {
  browser = await chromium.launchPersistentContext(join(home, 'chrome'), {
    channel: 'chrome', headless: true, acceptDownloads: true, locale: 'zh-CN',
    viewport: { width: 1700, height: 960 },
  })
  await browser.route('**/*', route => {
    const target = new URL(route.request().url())
    return target.origin === url.origin || ['blob:', 'data:'].includes(target.protocol)
      ? route.continue() : route.abort()
  })
  const page = browser.pages()[0]
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.name))
  await page.goto(url.href)
  for (const button of [page.getByRole('button', { name: '继续', exact: true }),
    page.getByRole('dialog', { name: '开始使用' }).getByRole('button', { name: '关闭' })]) {
    await page.addLocatorHandler(button, () => button.click())
  }
  const composer = page.getByRole('textbox').and(page.locator('[contenteditable=true]'))
  const frame = page.locator('iframe[title="视频剪辑"]')
  const editor = frame.contentFrame()
  const selectExpert = async () => {
    await composer.click()
    await page.keyboard.press('End')
    await page.keyboard.type((await composer.textContent()).trim() ? ' @' : '@')
    await page.getByRole('option', { name: /^剪辑专家/ }).click()
    await page.getByRole('tab', { name: /视频剪辑/, selected: true }).waitFor()
    await editor.locator('.dsh-tools').waitFor()
    assert.match(await composer.textContent(), /剪辑专家/)
    assert.equal(await frame.count(), 1)
    assert.equal(await page.getByRole('tab', { name: /视频剪辑/ }).count(), 1)
  }
  return { page, frame, editor, selectExpert, composer }
}

async function testEditor(url) {
  const { page, frame, editor, selectExpert, composer } = await connect(url)
  await composer.click()
  await page.keyboard.type('OpenReel E2E ')
  await selectExpert()
  const tools = editor.locator('.dsh-tools')
  const timeline = editor.getByTestId('timeline-tracks-scroll')
  assert.equal(await tools.count(), 1)
  assert.equal(await editor.locator('.dsh-draft-name').count(), 1)
  for (const name of ['导入素材', '保存草稿', '导出']) {
    assert.equal(await editor.getByRole('button', { name, exact: true }).count(), 1)
  }
  const choosers = []
  page.on('filechooser', chooser => choosers.push(chooser))
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
    tools.getByRole('button', { name: '导入素材' }).click()])
  await chooser.setFiles(samples)
  await tools.getByText('未保存').waitFor()
  await editor.getByRole('button', { name: '素材', exact: true }).click()
  await editor.getByRole('img', { name: 'two.mp4' }).waitFor()
  assert.equal(choosers.length, 1)
  assert.equal(await editor.getByRole('button', { name: '跳过引导' }).count(), 0)
  assert.match(await tools.getByRole('status').innerText(), /未保存/)
  await editor.getByRole('img', { name: 'one.mp4' }).dblclick()
  await editor.getByRole('button', { name: '匹配视频', exact: true }).click()
  await timeline.getByText('one.mp4').first().waitFor()
  const original = await frame.elementHandle()
  const api = await original.evaluateHandle(el => el.contentWindow.openReelDsh)
  for (const name of ['收起右侧边栏', '新标签页']) {
    await page.getByRole('button', { name }).click()
    if (name === '收起右侧边栏') await page.getByRole('button', { name: '打开右侧边栏' }).waitFor()
    else await page.getByRole('tab', { name: /开始/, selected: true }).waitFor()
    await selectExpert()
    assert.ok(await original.evaluate((el, previous) => el.contentWindow?.openReelDsh === previous, api))
    await tools.getByText('未保存').waitFor()
    await timeline.getByText('one.mp4').first().waitFor()
  }
  await page.screenshot({ path: join(artifacts, 'unsent.png') })
  console.log('Picking the expert before Send restored the same unsaved timeline twice.')
  assert.match(await composer.textContent(), /OpenReel E2E/)
  assert.deepEqual(model.calls, [])
  // Probe stale, cancelled and destructive edits separately from the ordinary chat flow.
  const execute = command => api.evaluate((editor, command) => editor.execute(command,
    { isActive: async () => true, deadline: Date.now() + 60000, signal: new AbortController().signal }), command)
  await Promise.all([
    assert.rejects(execute({ action: 'read' }), /Save your manual/),
    editor.getByRole('dialog', { name: '保存后继续读取草稿？' }).getByRole('button', { name: '取消' }).click(),
  ])
  await tools.getByText('未保存').waitFor()
  await Promise.all([
    execute({ action: 'read' }),
    editor.getByRole('button', { name: '保存并继续' }).click(),
  ])
  await tools.getByText(/已保存/).waitFor()
  await composer.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' 把第二个视频接在后面，只保留前五秒。')
  await page.keyboard.press('Enter')
  try {
    await page.getByText(/OpenReel OK|OpenReel E2E failed/).last().waitFor({ timeout: 25000 })
    assert.equal(model.error, undefined)
    assert.deepEqual(model.calls, ['read', 'insert', 'trim', 'done'])
  } catch (error) {
    console.error('Local model steps', model.calls, model.error)
    await page.screenshot({ path: join(artifacts, 'chat-error.png') })
    throw error
  }
  console.log('Harness executed read, insert and trim in the original tab through a loopback model.')
  const trimmed = await execute({ action: 'read' })
  assert.equal(trimmed.duration, 7)
  const deletion = { action: 'delete', clipId: trimmed.tracks[0].clips[0].id, expectedRevision: trimmed.revision }
  for (const action of ['delete', 'ripple_delete']) {
    const cancelled = assert.rejects(execute({ ...deletion, action }), /not confirmed/)
    const review = editor.getByRole('dialog', { name: '确认从时间线删除片段？' })
    await review.waitFor()
    if (action === 'ripple_delete') assert.match(await review.innerText(), /two\.mp4.*→/)
    await review.getByRole('button', { name: '取消', exact: true }).click()
    await cancelled
    assert.deepEqual(await execute({ action: 'read' }), trimmed)
  }
  await assert.rejects(api.evaluate((editor, command) => editor.execute(command, {
    isActive: async () => true, deadline: Date.now() - 1, signal: new AbortController().signal,
  }), deletion), /expired/)
  assert.deepEqual(await execute({ action: 'read' }), trimmed)
  await page.screenshot({ path: join(artifacts, 'workbench.png') })
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90000 }),
    editor.getByRole('button', { name: '导出', exact: true }).click()])
  const movie = join(artifacts, 'export.mp4')
  await download.saveAs(movie)
  checkMovie(movie)
  console.log('MP4 has the expected frame count, duration, picture sequence and audio tones.')
  await editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
  const [last] = await Promise.all([execute(deletion),
    editor.getByRole('button', { name: '确认删除', exact: true }).click()])
  assert.equal(last.tracks[0].clips.length, 1)
  await assert.rejects(execute(deletion), /revision/)
  await page.getByRole('tab', { name: /视频剪辑/ }).getByRole('button', { name: '关闭' }).click()
  await frame.waitFor({ state: 'detached' })
  await selectExpert()
  await editor.locator('[data-pi-draft-revision="4"]').waitFor()
  await timeline.getByText('two.mp4').first().waitFor()
  await browser.close()
  const reopened = await connect(url)
  await reopened.composer.waitFor()
  if (!await reopened.frame.count()) await reopened.selectExpert()
  await reopened.editor.locator('[data-pi-draft-revision="4"]').waitFor()
  await reopened.editor.getByTestId('timeline-tracks-scroll').getByText('two.mp4').first().waitFor()
  assert.deepEqual(errors, [])
  console.log('Deletion, cancellation, stale revisions and saved draft recovery after browser restart passed.')
  await testCloudCaptions(reopened, home, artifacts, async () => {
    await browser.close()
    const next = await connect(url)
    await next.composer.waitFor()
    if (!await next.frame.count()) await next.selectExpert()
    return next
  })
  assert.deepEqual(errors, [])
}

try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('DSH startup timed out')), 45000)
    server.on('exit', () => { clearTimeout(timeout); reject(new Error('DSH exited')) })
    for (const stream of [server.stdout, server.stderr]) {
      createInterface({ input: stream }).on('line', line => {
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+\S*/)
        if (!match) return
        clearTimeout(timeout)
        resolve(new URL(match[0]))
      })
    }
  })
  await testEditor(url)
} catch (error) {
  // Playwright can include the entire inline editor document in locator errors.
  console.error(String(error.stack).slice(0, 1200).replace(/https?:\/\/\S+/g, '[URL]'))
  process.exitCode = 1
} finally {
  await browser?.close()
  await model.close()
  if (server.exitCode === null && !server.signalCode) {
    const done = once(server, 'exit')
    server.kill('SIGTERM')
    await done
  }
}
