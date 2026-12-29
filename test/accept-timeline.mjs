// NODE_PATH=... node test/accept-timeline.mjs
// The only programmatic editor API used here is the packaged public bridge.
// Mouse, keyboard and drop events run through the mounted React controls.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { importSample, runAcceptance } from './accept-fixture.mjs'

// A [0,5), B [3,8), C [8,13) overlap in the source, not on the timeline.
// Trimming two seconds from B should restore the original red/green/blue cuts.
function verifyRippleMovie(file) {
  const decode = (...args) => execFileSync('ffmpeg', ['-v','error','-i',file,...args,'-'],
    { maxBuffer: 4 * 1024 * 1024 })
  const rgb = decode('-an','-vf','scale=2:2','-pix_fmt','rgb24','-f','rawvideo')
  assert.equal(rgb.length, 390 * 12)
  for (let frame = 0; frame < 390; frame++) {
    const color = frame < 150 ? 0 : frame < 240 ? 1 : 2
    const pixel = rgb.subarray(frame * 12, frame * 12 + 3)
    assert.ok(pixel[color] > 90 && pixel[color] === Math.max(...pixel), 'Wrong color at frame ' + frame)
  }
  const audio = decode('-vn','-ac','1','-ar','48000','-f','f32le')
  assert.equal(audio.length, 13 * 48000 * 4)
  const rms = second => {
    let sum = 0
    for (let i = 0; i < 48000; i++) sum += audio.readFloatLE((second * 48000 + i) * 4) ** 2
    return Math.sqrt(sum / 48000)
  }
  const level = rms(1)
  assert.ok(level > 0.01)
  assert.ok(Math.abs(rms(6) / level - 0.63) < 0.02, 'The manual gain on B was lost')
  assert.ok(Math.abs(rms(10) / level - 1) < 0.02, 'The gain on C changed')
  return rgb.length / 12
}

await runAcceptance('timeline', async ({ page, editor, execute, read, frame, open, reset, dir, scope, sample }) => {
  const client = createHash('sha256').update(await readFile(join(process.env.OPENREEL_PACKAGE || 'dist','client.js'))).digest('hex')
  const results = []
  const lanes = editor.getByTestId('timeline-tracks-scroll')
  const headers = editor.getByTestId('timeline-track-headers-scroll')
  const clips = lanes.locator('[data-or-clip-id]')
  const clip = clips.first()
  const tools = editor.locator('.dsh-tools')
  const preview = editor.locator('[data-pi-preview-frame]')
  const transport = editor.locator('[data-pi-preview-controls]')
  const button = (name, scope = editor) => scope.getByRole('button', { name, exact: true })
  const inspect = (operation = 'state', options = {}) => execute({ action: 'inspect', operation, ...options })
  const command = async data => execute({ ...data, expectedRevision: (await inspect()).revision })
  const op = (operation, params = {}) => command({ action: 'operate', operation, params })
  const flag = (operation, enabled) => op(operation, { enabled })
  const picture = name => page.screenshot({path: join(dir, name + '.png'), animations:'disabled'})
  const flush = () => frame.evaluate(f => new Promise(done => f.contentWindow.requestAnimationFrame(() =>
    f.contentWindow.requestAnimationFrame(() => done()))))
  const wait = async (check, message) => {
    const deadline = Date.now() + 5000
    do {
      if (await check()) return
      await flush()
    } while (Date.now() < deadline)
    throw new Error(message)
  }
  const save = async () => {
    await editor.locator('[data-pi-draft-dirty="true"]').waitFor({ timeout: 5000 })
    await button('保存草稿', tools).click()
    await editor.locator('[data-pi-draft-dirty="false"]').waitFor()
    await tools.getByText(/已保存/).waitFor()
  }
  async function drag(target, dx, dy = 0) {
    await target.waitFor({ timeout: 5000 })
    const box = await target.boundingBox()
    assert.ok(box)
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    try {
      await page.mouse.move(x + dx, y + dy, {steps:8})
      await flush()
    } finally {
      await page.mouse.up()
    }
    await flush()
  }
  const context = async (name, target = clip) => {
    await target.click({ button: 'right' })
    await editor.getByText(name, { exact: true }).filter({ visible: true }).last().click({timeout:4000})
  }
  // Ignore only generated identities, preserving track order, source, timing,
  // linking, transforms, audio properties and effective lock/visibility flags.
  const snapshot = async () => {
    const { duration, tracks } = await read()
    const state = await inspect()
    const { entries } = await inspect('items')
    return { duration, tracks: tracks.map((track, i) => {
      const { name, type, locked, hidden, muted, solo } = state.tracks[i]
      return { name, type, locked, hidden, muted, solo, clips: track.clips.map(c => {
        const item = entries.find(item => item.id === c.id)
        assert.ok(item)
        const { mediaId, startTime, duration, inPoint, outPoint, transform, volume, audioDetached, separatedFromClipId } = item
        return { mediaId, startTime, duration, inPoint, outPoint, transform, volume,
          detached:!!audioDetached, linked:!!c.linkedAudio, audioSource:entries.findIndex(item => item.id === separatedFromClipId) }
      }) }
    }) }
  }
  let evidence
  const settings = editor.getByRole('dialog',{name:'时间线设置'})
  const showSettings = async () => {
    await button('时间线设置').click()
    await settings.waitFor()
  }
  const closeSettings = async () => {
    await page.keyboard.press('Escape')
    await settings.waitFor({state:'hidden'})
  }
  // Keep the same popover open for both paths. Its live checkbox state,
  // the bridge readback and the actual lanes must all agree.
  async function compareToggle(operation,label,key,observe) {
    const {revision,timeline} = await inspect()
    assert.equal(timeline[key],true)
    await showSettings()
    const checkbox = settings.getByRole('checkbox',{name:label})
    assert.equal(await checkbox.isChecked(),true)
    const run = async source => {
      const sequence = []
      for (const enabled of [false,true]) {
        if (source==='manual') await checkbox.click()
        else await flag(operation,enabled)
        await flush()
        const actual = await observe(enabled)
        const state = await inspect()
        assert.equal(state.revision,revision)
        assert.equal(state.dirty,false)
        const visible = { checked:await checkbox.isChecked(), setting:state.timeline[key], actual }
        assert.deepEqual(visible,{checked:enabled,setting:enabled,actual:enabled},source+' '+operation)
        sequence.push(visible)
        if (!enabled) await picture(operation+'-'+source)
      }
      return sequence
    }
    const manual = await run('manual')
    const agent = await run('agent')
    assert.deepEqual(agent,manual,operation)
    evidence[operation] = {manual,agent}
    await closeSettings()
  }
  async function compare(name, manual, agent, verify = () => {}) {
    const original = await snapshot()
    const rev = (await inspect()).revision
    await manual()
    await save()
    const expected = await snapshot()
    assert.notDeepEqual(expected, original, name + ' must change the draft')
    await verify(expected)
    await picture(name + '-manual')
    await op('undo')
    assert.deepEqual(await snapshot(), original, name + ' undo manual step')
    await agent(expected)
    await flush()
    const actual = await snapshot()
    await picture(name + '-agent')
    evidence[name] = { manual:expected, agent:actual }
    assert.deepEqual(actual, expected, name + ' manual/agent mismatch')
    assert.equal((await inspect()).revision, rev + 3)
  }
  async function scenario(name, action, prepare = reset) {
    const record = { name, evidence:{} }
    evidence = record.evidence
    results.push(record)
    try {
      const draft = await prepare()
      const track = draft.tracks[0]
      await clip.waitFor()
      page.setDefaultTimeout(5500)
      await action({ draft, trackId:track.id, clipId:track.clips[0].id, mediaId:draft.media[0].id })
      await flush()
      await picture(name)
      record.status = 'passed'
      console.log('PASS', name)
    } catch (error) {
      record.status = 'failed'
      record.error = String(error.stack || error).slice(0, 2000)
      console.error('FAIL', name, record.error)
      await picture(name + '-failed').catch(() => {})
    } finally {
      await page.setViewportSize({width:1500,height:900})
      page.setDefaultTimeout(20000)
      await writeFile(join(dir,'timeline.json'), JSON.stringify(results,null,2))
    }
  }

  await scenario('timeline-views', async ({draft,trackId}) => {
    const toolbar = editor.locator('.pi-timeline-secondary')
    const rect = async target => {
      const box = await target.boundingBox()
      assert.ok(box)
      return { width:box.width, height:box.height }
    }
    const initial = await inspect()
    const compareView = async (name, manual, resetView, agent, measure) => {
      const before = await measure()
      await manual()
      await flush()
      const expected = await measure()
      assert.notDeepEqual(expected,before,name)
      await resetView()
      await flush()
      assert.deepEqual(await measure(),before,name + ' restore')
      await agent()
      await flush()
      const actual = await measure()
      assert.deepEqual(actual,expected,name + ' differs')
      evidence[name] = {before, manual:expected, agent:actual}
    }
    await compareView('maximize', () => button('最大化时间轴',toolbar).click(),
      () => button('恢复布局',toolbar).click(), () => flag('timeline.maximize',true), () => rect(lanes))
    await picture('timeline-maximized')
    await flag('timeline.maximize',false)
    let zoom
    await compareView('zoom', async () => {
      await button('放大',toolbar).click()
      zoom = (await inspect()).timeline.zoom
    }, () => op('timeline.zoom',{pixelsPerSecond:initial.timeline.zoom}),
    () => op('timeline.zoom',{pixelsPerSecond:zoom}), () => rect(clip))
    const snap = initial.timeline.snap.enabled
    const snapButton = () => toolbar.locator('button[aria-label*="吸附"]')
    await compareView('snap', () => snapButton().click(), () => snapButton().click(),
      () => flag('timeline.snap',!snap), () => snapButton().getAttribute('aria-label'))
    await flag('timeline.snap',snap)
    const film = clip.locator('[style*="background-image"]').first()
    await flag('timeline.thumbnails',true)
    await film.waitFor()
    await picture('thumbnails-on')
    await compareToggle('timeline.thumbnails','显示缩略图','showThumbnails',async enabled => {
      await film.waitFor({state:enabled ? 'visible' : 'detached'})
      return film.isVisible()
    })
    await flag('timeline.thumbnails',false)
    await film.waitFor({state:'detached'})
    await picture('thumbnails-off')
    await flag('timeline.thumbnails',true)
    await film.waitFor()
    const row = headers.locator('.pi-track-header').first()
    const initialHeight = (await rect(row)).height
    const resize = lanes.locator('.cursor-row-resize').first()
    const laneBox = await lanes.boundingBox()
    const resizeBox = await resize.boundingBox()
    const x = laneBox.x+laneBox.width/2, y = resizeBox.y+resizeBox.height/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x,y+160-initialHeight,{steps:4})
    await page.mouse.up()
    await flush()
    const manualHeight = (await rect(row)).height
    assert.equal(manualHeight,160)
    await op('timeline.trackHeight',{trackId,height:initialHeight})
    await op('timeline.trackHeight',{trackId,height:160})
    assert.equal((await rect(headers.locator('.pi-track-header').first())).height,160)
    evidence.trackHeight = {initialHeight,manualHeight,agentHeight:(await rect(row)).height}
    const position = () => lanes.evaluate(el => ({ x:el.scrollLeft,y:el.scrollTop }))
    await compareView('scroll',async () => {
      await lanes.hover()
      await page.mouse.wheel(300,0)
      await wait(async () => (await position()).x === 300, 'Manual wheel did not move timeline')
    }, () => op('timeline.scroll',{x:0,y:0}), () => op('timeline.scroll',{x:300,y:0}),position)
    const edge = await op('timeline.scroll',{x:10000000,y:10000000})
    assert.deepEqual(await position(), {x:edge.timeline.x,y:edge.timeline.y})
    assert.ok(edge.timeline.x > 300 && edge.timeline.x < 10000000 && edge.timeline.y === 0)
    await op('timeline.scroll',{x:0,y:0})
    await op('timeline.zoom',{pixelsPerSecond:500})
    // Keep the clock running beyond the follow threshold for both paths.
    // A screenshot and a real checkbox click can outlast the six wall-clock
    // seconds left in the three-second sample under parallel Chrome load.
    const followRange = {start:2.4,end:2.95}
    await op('preview.rate',{rate:0.1})
    await op('timeline.loop',{...followRange,enabled:true})
    await compareToggle('timeline.autoScroll','跟随播放头','autoScroll',async enabled => {
      if (!enabled) {
        await op('timeline.scroll',{x:0,y:0})
        await op('preview.seek',{time:followRange.start})
        await op('preview.play')
        await wait(async () => (await inspect()).playhead > 2.42,'Playback did not progress')
        assert.equal((await inspect()).playback,'playing')
        assert.equal((await position()).x,0)
      } else {
        await wait(async () => (await position()).x > 0, 'Playing cursor did not scroll to end')
        const {playback,playhead} = await inspect()
        assert.equal(playback,'playing')
        assert.ok(playhead >= followRange.start && playhead < followRange.end)
        await op('preview.pause')
      }
      return (await position()).x > 0
    })
    await op('timeline.loop',{...followRange,enabled:false})
    await op('preview.rate',{rate:1})
    evidence.autoScroll = await position()
    assert.equal((await read()).revision,draft.revision)
  })

  await scenario('timeline-loop', async ({draft}) => {
    const range = {start:0.6,end:1.8}
    const start = settings.getByLabel('起点（秒）'), end = settings.getByLabel('终点（秒）')
    const current = async () => {
      const {revision,dirty,timeline} = await inspect()
      assert.equal(revision,draft.revision)
      assert.equal(dirty,false)
      return {enabled:timeline.loop,start:timeline.loopStart,end:timeline.loopEnd}
    }
    await page.setViewportSize({width:390,height:844})
    await editor.locator('[data-pi-compact-tools]').waitFor()
    await showSettings()
    const box = await settings.boundingBox()
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x+box.width<=390 && box.y+box.height<=844)
    assert.equal(Number(await end.inputValue()),draft.duration)
    const before = await current()
    await start.fill('0.6')
    await end.fill('3.1')
    await button('开启循环',settings).click()
    await settings.getByRole('alert').waitFor()
    assert.deepEqual(await current(),before)
    await picture('timeline-loop-invalid-compact')
    await assert.rejects(op('timeline.loop',{enabled:true,start:0.6,end:3.1}),/within/)
    assert.deepEqual(await current(),before)
    await end.fill('2.1')
    await button('开启循环',settings).click()
    assert.deepEqual(await current(),{enabled:true,start:0.6,end:2.1})
    await end.fill('1.8')
    await button('更新循环',settings).click()
    await picture('timeline-loop-compact')
    await op('preview.rate',{rate:0.5})
    async function exercise(source) {
      const active = await current()
      assert.deepEqual(active,{...range,enabled:true})
      assert.equal(Number(await start.inputValue()),range.start)
      assert.equal(Number(await end.inputValue()),range.end)
      await button('关闭循环',settings).waitFor()
      await op('preview.seek',{time:1.2})
      await op('preview.play')
      const times = []
      for (let i = 0; i < 2; i++) {
        let reachedEnd = false
        await wait(async () => {
          const {playback,playhead} = await inspect()
          assert.equal(playback,'playing')
          assert.ok(playhead >= range.start && playhead < range.end, 'Escaped loop range')
          times.push(Number(playhead.toFixed(3)))
          if (playhead > 1.3) reachedEnd = true
          return reachedEnd && playhead < 1
        }, 'Did not return to loop start')
      }
      await picture(source==='manual'?'timeline-loop-manual':'timeline-loop-wrapped')
      if (source==='manual') await button('关闭循环',settings).click()
      else await op('timeline.loop',{...range,enabled:false})
      const inactive = await current()
      assert.deepEqual(inactive,{...range,enabled:false})
      await button('开启循环',settings).waitFor()
      await wait(async () => {
        const {playhead,playback} = await inspect()
        assert.equal(playback,'playing')
        times.push(Number(playhead.toFixed(3)))
        return playhead > 1.9
      },'Playback stayed in loop after disabling it')
      await op('preview.pause')
      evidence[source==='manual'?'manualSamples':'samples'] = times
      return {active,inactive}
    }
    const manual = await exercise('manual')
    await closeSettings()
    await page.setViewportSize({width:1500,height:900})
    await showSettings()
    await op('timeline.loop',{enabled:true,start:0.6,end:2.1})
    assert.deepEqual(await current(),{enabled:true,start:0.6,end:2.1})
    await op('timeline.loop',{...range, enabled:true})
    const agent = await exercise('agent')
    assert.deepEqual(agent,manual)
    evidence['timeline.loop'] = {manual,agent}
    await closeSettings()
    await op('preview.rate',{rate:1})
    assert.equal((await read()).revision,draft.revision)
  })

  await scenario('preview-controls', async ({draft}) => {
    const toggleMenu = button('更多预览选项',transport)
    const options = editor.locator('.pi-preview-options')
    const pixel = () => preview.locator('canvas').first().evaluate(canvas => {
      const ctx = canvas.getContext('2d')
      return Array.from(ctx.getImageData(canvas.width/2,canvas.height/2,1,1).data)
    })
    await wait(async () => {
      const [r,g,b] = await pixel()
      return r > 100 && b > 100 && g < 50
    },'Preview canvas has no decoded purple video')
    evidence.pixel = await pixel()
    await toggleMenu.click()
    await options.waitFor()
    for (const [label,operation,key] of [
      ['构图网格','preview.grid','showCompositionGrid'], ['安全边距','preview.margins','showSafeMargins'],
      ['画布吸附','preview.snap','canvasSnappingEnabled'], ['静音','preview.mute','isMuted'],
    ]) {
      const original = (await inspect()).preview[key]
      const actualButton = button(label,options)
      await actualButton.click()
      assert.equal((await inspect()).preview[key],!original)
      const current = () => operation==='preview.mute' ? button('取消静音',options) : actualButton
      assert.equal(await current().getAttribute('aria-pressed'),String(!original))
      await flag(operation,original)
      await flush()
      assert.equal(await actualButton.getAttribute('aria-pressed'),String(original))
      await flag(operation,!original)
      await flush()
      assert.equal(await current().getAttribute('aria-pressed'),String(!original))
      evidence[operation] = { manual:!original,agent:(await inspect()).preview[key] }
    }
    assert.equal(await preview.locator('div[aria-label] > span[style]').count(),4)
    assert.equal(await preview.locator('div[aria-label] > .border-dashed').count(),1)
    const quality = options.locator('select').nth(1)
    await quality.selectOption('quarter')
    assert.equal((await inspect()).preview.quality,'quarter')
    await op('preview.quality',{quality:'full'})
    assert.equal(await quality.inputValue(),'full')
    await op('preview.quality',{quality:'quarter'})
    assert.equal(await quality.inputValue(),'quarter')
    const zoom = options.locator('select').nth(2)
    const base = await preview.boundingBox()
    await zoom.selectOption('0.5')
    assert.equal((await inspect()).preview.zoomLevel,0.5)
    await wait(async () => (await preview.boundingBox()).width <= base.width * 0.51,'Manual zoom did not shrink frame')
    await op('preview.zoom',{zoom:1})
    await wait(async () => (await preview.boundingBox()).width >= base.width * 0.99,'Failed to restore frame')
    await op('preview.zoom',{zoom:0.5})
    await wait(async () => (await preview.boundingBox()).width <= base.width * 0.51,'Agent zoom did not shrink frame')
    evidence.zoomWidth = { original:base.width,agent:(await preview.boundingBox()).width }
    await picture('preview-grid-margins')
    await page.keyboard.press('Escape')
    await options.waitFor({state:'hidden'})
    await op('preview.zoom',{zoom:1})
    await op('preview.quality',{quality:'auto'})
    assert.equal((await read()).revision,draft.revision)
  })

  await scenario('preview-transport',async ({draft}) => {
    const progress = transport.locator(':scope > div').first()
    const seek = async () => (await inspect()).playhead
    await progress.click()
    const middle = await seek()
    assert.ok(Math.abs(middle-1.5)<0.02)
    await op('preview.seek',{time:0})
    await op('preview.seek',{time:middle})
    assert.equal(await seek(),middle)
    const comparePlay = async (name, play, pause) => {
      await op('preview.seek',{time:0.3})
      await play()
      await button('暂停',transport).waitFor()
      await wait(async () => await seek()>0.5, 'Playback stalled')
      await pause()
      await button('播放',transport).waitFor()
      const paused = await inspect()
      assert.equal(paused.playback,'paused')
      assert.ok(paused.playhead>0.5 && paused.playhead<3)
      evidence[name] = {playhead:paused.playhead,playback:paused.playback}
    }
    await comparePlay('manual',() => button('播放',transport).click(), () => button('暂停',transport).click())
    await op('preview.rate',{rate:1.5})
    assert.equal((await inspect()).preview.rate,1.5)
    await comparePlay('agent',() => op('preview.play'), () => op('preview.pause'))
    await op('preview.stop')
    assert.equal((await inspect()).playback,'stopped')
    assert.equal((await inspect()).playhead,0)
    assert.equal((await read()).revision,draft.revision)
  })

  await scenario('context-duplicate-selection', async ({clipId}) => {
    await compare('clip-duplicate', () => context('复制'), () => op('clip.duplicate',{clipId}), state => {
      assert.equal(state.duration,6)
      assert.equal(state.tracks[0].clips.length,2)
    })
    await context('选择轨道上的所有片段')
    const selected = (await inspect()).selection.map(s => s.id).sort()
    assert.equal(selected.length,2)
    assert.equal(await lanes.locator('[data-or-clip-id][aria-pressed=true]').count(),2)
    await op('selection.clear')
    assert.equal((await inspect()).selection.length,0)
    await op('selection.set',{ids:selected})
    await flush()
    assert.deepEqual((await inspect()).selection.map(s=>s.id).sort(),selected)
    assert.equal(await lanes.locator('[data-or-clip-id][aria-pressed=true]').count(),2)
    evidence.selected = selected
  })

  await scenario('context-split-history', async ({clipId, draft}) => {
    await op('preview.seek',{time:1.2})
    await compare('clip-split', () => context('在播放头位置拆分'), () => command({action:'split',clipId,time:1.2}), state => {
      assert.deepEqual(state.tracks[0].clips.map(c=>c.startTime),[0,1.2])
    })
    const before = await read()
    await button('撤销').click()
    await save()
    assert.equal((await read()).tracks[0].clips.length,1)
    await op('redo')
    assert.deepEqual((await read()).tracks,before.tracks)
    await open(draft.binding)
    assert.deepEqual((await read()).tracks,before.tracks)
    assert.equal(await clips.count(),2)
  })

  await scenario('drag-trim-gap', async ({clipId}) => {
    await op('timeline.zoom',{pixelsPerSecond:100})
    await flag('timeline.snap',false)
    await compare('move', () => drag(clip,100), () => command({action:'move',clipId,startTime:1}),
      state => assert.equal(state.tracks[0].clips[0].startTime,1))
    await compare('close-gap', () => context('移除与上一片段之间的间隙'), () => op('clip.closeGap',{clipId}))
    await compare('trim-end', () => drag(clip.locator('.cursor-ew-resize').last(),-100),
      () => command({action:'trim',clipId,duration:2}), state => assert.equal(state.duration,2))
  })

  async function rippleSource() {
    const home = join(dirname(sample), 'ripple')
    await mkdir(home)
    const file = join(home, 'purple.mp4') // importSample's expected media label
    execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i',
      'color=red:s=480x270:r=30:d=5[r];color=green:s=480x270:r=30:d=3[g];' +
      'color=blue:s=480x270:r=30:d=5[b];[r][g][b]concat=n=3:v=1:a=0',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=13',
      '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movie_timescale','48000',file])
    const binding = { ...scope, sessionId:'timeline-ripple' }
    const panel = await open(binding)
    await importSample(page, panel, file)
    await save()
    return { ...await read(), binding }
  }

  await scenario('ripple-trim', async ({draft, trackId, clipId, mediaId}) => {
    await command({action:'trim', clipId, duration:5})
    const insert = inPoint => command({action:'insert', trackId, mediaId, inPoint, duration:5})
    const b = (await insert(3)).clipId
    const c = (await insert(8)).clipId
    await op('captions.import',{clipId:b,
      text:'1\n00:00:00,500 --> 00:00:01,000\nCut\n\n2\n00:00:01,500 --> 00:00:03,000\nKeep\n'})
    await op('captions.import',{clipId:c, text:'1\n00:00:01,000 --> 00:00:03,000\nMove\n'})
    const selectB = async () => {
      await op('timeline.zoom',{pixelsPerSecond:40})
      await op('selection.set',{ids:[b]})
      await flush()
    }
    await selectB()
    const audio = editor.locator('#pi-inspector-pane [data-section-id="clip-audio"]')
    const header = audio.locator(':scope > [aria-expanded]').first()
    if (await header.getAttribute('aria-expanded') === 'false') await header.click()
    await button('编辑音量数值', audio).click()
    const volume = audio.locator('input:focus')
    await volume.fill('63')
    await volume.press('Enter')
    await save()

    const state = async () => {
      const {duration} = await read()
      const {entries} = await inspect('items')
      const byTime = (a,b) => a.startTime - b.startTime
      const video = entries.filter(i => i.type==='video').sort(byTime)
      const captions = entries.filter(i => i.caption).sort(byTime)
      return { duration, video, captions }
    }
    const original = await state()
    assert.equal(original.duration,15)
    assert.deepEqual(original.video.map(v => [v.id,v.startTime,v.inPoint,v.outPoint,v.volume]),
      [[clipId,0,0,5,1],[b,5,3,8,0.63],[c,10,8,13,1]])
    assert.deepEqual(original.captions.map(i=>[i.sourceClipId,i.startTime,i.duration]),
      [[b,5.5,0.5],[b,6.5,1.5],[c,11,2]])
    // Older manual splits could leave both halves of a cue bound to the
    // left clip. Exercise the real context menu before trimming this draft.
    const split = {}
    for (const source of ['manual','agent']) {
      await selectB()
      await op('preview.seek',{time:7})
      const revision = (await read()).revision
      if (source === 'manual') {
        await context('在播放头位置拆分',lanes.locator('[data-or-clip-id="'+b+'"]'))
        await save()
      } else await command({action:'split',clipId:b,time:7})
      assert.equal((await read()).revision,revision+1)
      await open(draft.binding)
      const {video,captions} = await state()
      assert.deepEqual(video.map(i=>[i.startTime,i.duration,i.volume]),[[0,5,1],[5,2,0.63],[7,3,0.63],[10,5,1]])
      split[source] = captions.map(i=>[video.findIndex(v=>v.id===i.sourceClipId),i.startTime,i.duration])
      assert.deepEqual(split[source],[[1,5.5,0.5],[1,6.5,0.5],[2,7,1],[3,11,2]])
      await op('undo')
      assert.deepEqual(await state(),original,source+' linked split undo')
    }
    evidence['linked-split'] = split
    const expected = structuredClone(original)
    expected.duration = 13
    Object.assign(expected.video[1],{inPoint:5,duration:3})
    expected.video[2].startTime = 8
    expected.captions.shift()
    Object.assign(expected.captions[0],{startTime:5,duration:1})
    expected.captions[1].startTime = 9
    const dialog = editor.getByRole('dialog',{name:'裁短并接上'})
    const edit = async choice => {
      await context('裁短并接上…', lanes.locator('[data-or-clip-id="'+b+'"]'))
      await dialog.locator('select[name="edge"]').selectOption('start')
      await dialog.locator('input[name="seconds"]').fill('2')
      if (choice==='取消') await picture('ripple-dialog')
      await button(choice,dialog).click()
      await dialog.waitFor({state:'hidden'})
    }
    const start = (await read()).revision
    await edit('取消')
    assert.equal((await inspect()).dirty,false)
    assert.equal((await read()).revision,start)
    assert.deepEqual(await state(),original)
    const pair = {client,original,cancelled:true}
    for (const source of ['manual','agent']) {
      await selectB()
      const revision = (await read()).revision
      if (source==='manual') {
        await edit('应用')
        await save()
      } else {
        await op('clip.rippleTrim',{clipId:b,edge:'start',seconds:2})
      }
      assert.equal((await read()).revision,revision+1)
      pair[source] = await state()
      assert.deepEqual(pair[source],expected,source+' ripple trim')
      // Check the decoded canvas on both sides of the join before reopening.
      for (const [time, channel] of [[4.8,0],[5.2,1],[7.8,1],[8.2,2]]) {
        await op('preview.seek',{time})
        await wait(() => preview.locator('canvas').first().evaluate((canvas,channel) => {
          const [r,g,b] = canvas.getContext('2d').getImageData(canvas.width/4,canvas.height/4,1,1).data
          const value = [r,g,b][channel]
          return value > 90 && value === Math.max(r,g,b)
        },channel),source+' wrong preview color at '+time)
      }
      await picture('ripple-'+source)
      await open(draft.binding)
      assert.deepEqual(await state(),expected)
      const [download] = await Promise.all([
        page.waitForEvent('download',{timeout:90000}),
        source==='manual' ? button('导出').click() : command({action:'export',operation:'start',preset:'mp4'}),
      ])
      const file = join(dir,'ripple-'+source+'.mp4')
      await download.saveAs(file)
      await editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
      pair.frames = verifyRippleMovie(file)
      assert.equal((await read()).revision,revision+1)
      if (source==='manual') {
        await button('撤销').click()
        await save()
      } else await op('undo')
      assert.deepEqual(await state(),original,source+' single undo')
      await open(draft.binding)
      await op('redo')
      assert.deepEqual(await state(),expected,source+' single redo')
      assert.equal((await read()).revision,revision+3)
      if (source==='manual') {
        await op('undo')
        assert.deepEqual(await state(),original)
      }
    }
    assert.deepEqual(pair.manual,pair.agent)
    evidence['clip.rippleTrim'] = {...pair,reopenedUndo:true,reopenedRedo:true}
  }, rippleSource)

  await scenario('media-drop', async ({trackId,mediaId}) => {
    await op('timeline.zoom',{pixelsPerSecond:100})
    await flag('timeline.snap',false)
    const source = editor.locator('[data-pi-media-id] [draggable=true]').first()
    await compare('drop', () => source.dragTo(lanes, {targetPosition:{x:450,y:24}}),
      () => command({action:'insert',mediaId,trackId,startTime:4.5}), state => {
        assert.equal(state.tracks[0].clips.length,2)
        assert.equal(state.tracks[0].clips[1].startTime,4.5)
      })
  })

  await scenario('reviewed-removal', async ({clipId}) => {
    await op('clip.duplicate',{clipId})
    const dialog = editor.getByRole('dialog',{name:'确认从时间线删除片段？'})
    for (const [action,label,start] of [['delete','删除',3],['ripple_delete','波纹删除',0]]) {
      const before = await read()
      const declined = assert.rejects(command({action,clipId}),/not confirmed/)
      await dialog.waitFor()
      assert.match(await dialog.innerText(),/purple\.mp4/)
      if (action === 'ripple_delete') assert.match(await dialog.innerText(),/3\.00 s → 0\.00 s/)
      await picture(action+'-review')
      await button('取消',dialog).click()
      await declined
      assert.deepEqual(await read(),before)
      await compare(action, () => context(label), async () => {
        const accepted = command({action,clipId})
        await button('确认删除',dialog).click()
        await accepted
      }, state => {
        assert.equal(state.tracks[0].clips.length,1)
        assert.equal(state.tracks[0].clips[0].startTime,start)
      })
      assert.deepEqual((await read()).media,before.media)
      await op('undo')
      assert.deepEqual((await read()).tracks,before.tracks)
    }
  })

  await scenario('track-lock', async ({trackId,clipId}) => {
    await clip.click()
    assert.equal((await inspect()).selection[0].id, clipId)
    await compare('lock', () => button('锁定',headers).click(), () => op('track.lock',{trackId,enabled:true}))
    const locked = await read()
    const unavailable = await inspect('operations',{clipId, query:'clip.transform'})
    assert.match(unavailable.entries[0].disabledReason,/locked/i)
    await assert.rejects(op('clip.transform',{clipId,settings:{rotation:15}}),/locked/i)
    await assert.rejects(command({action:'move',clipId,startTime:1}),/locked/i)
    await drag(clip,80)
    assert.equal((await inspect()).dirty,false)
    assert.deepEqual(await read(),locked)
    await op('track.lock',{trackId,enabled:false})
    await compare('hide', () => button('隐藏轨道',headers).click(), () => op('track.hide',{trackId,enabled:true}))
    await op('track.hide',{trackId,enabled:false})
    await compare('rename', async () => {
      await context('重命名轨道', headers.locator('.pi-track-header').first())
      const input = headers.locator('input')
      await input.fill('主画面')
      await input.press('Enter')
    }, () => op('track.rename',{trackId,name:'主画面'}))
  })

  await scenario('canvas-handles', async ({clipId}) => {
    await op('preview.seek',{time:1})
    await flag('preview.snap',false)
    const handles = preview.locator('.cursor-move')
    for (const [field,handle,dx,dy] of [
      ['position',handles,34,23], ['scale',preview.locator('.cursor-nw-resize'),36,20],
    ]) {
      const select = async () => { await clip.click(); await handles.waitFor() }
      await compare('canvas-' + field, async () => { await select(); await drag(handle,dx,dy) }, async expected => {
        const transform = expected.tracks[0].clips[0].transform
        // A corner drag also repositions the centre to anchor the opposite corner.
        const settings = {position:transform.position, ...(field==='scale' && {scale:transform.scale})}
        await op('clip.transform',{clipId,settings})
      }, state => {
        const value = state.tracks[0].clips[0].transform[field]
        if (field === 'position') assert.ok(value.x > 0 && value.y > 0)
        else assert.ok(value.x < 1 && value.y < 1)
      })
    }
  })

  await scenario('audio-waveform', async ({clipId}) => {
    await compare('audio-separate', () => context('分离音频'), () => op('audio.separate',{clipId}), state => {
      assert.ok(state.tracks.some(t=>t.type==='audio' && t.clips.length===1))
    })
    const waveform = lanes.locator('[data-or-clip-id] svg[height="28"] rect')
    await waveform.first().waitFor({state:'attached'})
    await picture('waveform-on')
    await compareToggle('timeline.waveforms','显示音频波形','showWaveforms',async enabled => {
      await waveform.first().waitFor({state:enabled ? 'attached' : 'detached'})
      return await waveform.count() > 0
    })
    await flag('timeline.waveforms',false)
    await waveform.first().waitFor({state:'detached'})
    await picture('waveform-off')
    await flag('timeline.waveforms',true)
    await waveform.first().waitFor({state:'attached'})
    const trackId = (await read()).tracks.find(t=>t.type==='audio').id
    for (const [operation,title] of [['track.mute','轨道静音'],['track.solo','独奏轨道']]) {
      await compare(operation, () => headers.getByTitle(title).click(), () => op(operation,{trackId,enabled:true}))
    }
  })

  const failures = results.filter(r=>r.status==='failed')
  assert.deepEqual(failures.map(r=>r.name), [], 'Review timeline.json and failed screenshots')
})
