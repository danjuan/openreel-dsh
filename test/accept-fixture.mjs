import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')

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

export async function withBundle(bundle, run, { server,home,scope }) {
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

export async function importSample(page, { editor, tools }, sample) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), tools.getByRole('button', { name: '导入素材' }).click(),
  ])
  await chooser.setFiles(sample)
  // Decoding and thumbnail generation can outlast the click timeout when
  // other Chrome workers are encoding exports. Dirty state is checked only
  // after the import reports completion.
  await editor.locator('.dsh-tools[aria-busy="false"]').waitFor({timeout:30000})
  await tools.getByText('未保存').waitFor()
  const media = editor.locator('[data-pi-panel-toggle="media"]')
  if (await media.count()) await media.click()
  // The hover overlay is a sibling of the image inside the double-click target.
  const thumbnail = editor.getByRole('img', { name: 'purple.mp4', exact: true })
  await thumbnail.waitFor()
  await thumbnail.locator('..').dblclick({ position: { x: 12, y: 12 } })
  await editor.getByRole('button', { name: '匹配视频', exact: true }).click()
  await editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first().waitFor()
}

export async function runAcceptance(name, run) {
  assert.match(name, /^[a-z0-9-]+$/)
  const home = await mkdtemp(join(tmpdir(), 'openreel-accept-'))
  const dir = resolve(process.env.OPENREEL_ACCEPT_DIR || 'output/acceptance',name)
  await mkdir(dir, {recursive:true})
  const scope = { workspaceId:'acceptance', sessionId:name, locale:'zh-CN' }
  const sample = join(home, 'purple.mp4')
  const server = createServer((_request,response) => {
    response.writeHead(200, { 'Content-Type':'text/html; charset=UTF-8', 'Cache-Control':'no-store' })
    response.end('<!doctype html><body style="margin:0"><main></main></body>')
  })
  try {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=purple:duration=3:size=480x270:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample])
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const bundle = {client:resolve(process.env.OPENREEL_PACKAGE || 'dist','client.js')}
    return await withBundle(bundle, async (page,open) => {
      let id = 0
      const initial = await open(scope)
      const reset = async () => {
        const binding = {...scope, sessionId:name+'-'+(++id)}
        const panel = await open(binding)
        await importSample(page,panel,sample)
        await panel.tools.getByRole('button',{ name:'保存草稿' }).click()
        await panel.tools.getByText(/已保存/).waitFor()
        const draft = await panel.read()
        assert.equal(draft.duration,3)
        return { ...draft, binding }
      }
      try {
        return await run({page,...initial,open,reset,dir,sample,scope})
      } catch (error) {
        await page.screenshot({path:join(dir,'error.png'),timeout:5000}).catch(()=>{})
        throw error
      }
    }, {server,home,scope})
  } finally {
    if (server.listening) await new Promise(resolve=>server.close(resolve))
    await rm(home, {recursive:true,force:true})
  }
}
