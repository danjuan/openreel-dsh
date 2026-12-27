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
      return { editor, tools, execute, read: () => execute({ action: 'read' }) }
    }
    const result = await run(page, open)
    assert.deepEqual(errors, [])
    return result
  } finally {
    await browser.close()
  }
}

async function saveOriginal(page, open) {
  const { editor, tools, read, execute } = await open()
  await editor.getByRole('button', { name: '跳过引导' }).first().click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), tools.getByRole('button', { name: '导入素材' }).click(),
  ])
  await chooser.setFiles(sample)
  await tools.getByText('未保存').waitFor()
  await editor.getByRole('button', { name: '素材', exact: true }).click()
  await editor.getByRole('img', { name: 'purple.mp4' }).dblclick()
  await editor.getByRole('button', { name: '匹配视频', exact: true }).click()
  await editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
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

async function verifyUpgrade(page, open, saved) {
  for (const different of [{ sessionId: 'other-session' }, { workspaceId: 'other-workspace' }]) {
    const blank = await (await open({ ...scope, ...different })).read()
    assert.equal(blank.revision, 0)
    assert.deepEqual(blank.media, [])
    assert.deepEqual(blank.tracks, [])
  }
  const restored = await open()
  assert.deepEqual(await restored.read(), saved)
  const clipId = saved.tracks.flatMap(track => track.clips)[0].id
  await restored.execute({ action: 'trim', clipId, expectedRevision: saved.revision, duration: 1 })
  const changed = await restored.read()
  assert.equal(changed.duration, 1)
  assert.equal(changed.revision, saved.revision + 1)
  const reopened = await open()
  assert.deepEqual(await reopened.read(), changed)
  await reopened.editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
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
    '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  assert.ok(r > 100 && g < 50 && b > 100, 'Recovered frame does not match the purple source')
}

try {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=purple:duration=3:size=480x270:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const saved = await withBundle(oldBundle, saveOriginal)
  // No original file is available when the new editor opens. It must use
  // the actual saved media, independent of the old file chooser and path.
  await rm(sample)
  console.log('Saved the original media and timeline with OpenReel ' + oldBundle.version)
  await withBundle(newBundle, (page, open) => verifyUpgrade(page, open, saved))
  console.log('OpenReel ' + newBundle.version + ' restored the draft, isolated other conversations, edited and exported the clip.')
} catch (error) {
  console.error(String(error.stack || error).slice(0, 1200))
  process.exitCode = 1
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
