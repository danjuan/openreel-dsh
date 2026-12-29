import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { digest } from '../scripts/harness-package.mjs'
import { runAcceptance } from './accept-fixture.mjs'

const client=digest(await readFile(join(process.env.OPENREEL_PACKAGE || 'dist','client.js')))

async function savedProject(frame, { workspaceId, sessionId }) {
  return frame.evaluate(async (iframe, key) => {
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await read(iframe.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const { revision, project } = await read(db.transaction('projects').objectStore('projects').get(key))
      const { timeline, shapeClips, textClips, svgClips } = project
      return { revision, timeline, shapeClips, textClips, svgClips }
    } finally {
      db.close()
    }
  }, [workspaceId,sessionId])
}

// Only normalize generated effect IDs on new effects and implicit media defaults.
// A wrong duration, style, color, effect parameter or change to another clip fails.
function projectState(snapshot, initial) {
  const { revision, ...project } = snapshot
  const copy = JSON.parse(JSON.stringify(project))
  const previous = new Set(initial.timeline.tracks.flatMap(t => t.clips.flatMap(c => c.effects.map(e => e.id))))
  for (const track of copy.timeline.tracks) for (const clip of track.clips) {
    clip.speed ??= 1
    clip.reversed ??= false
    clip.pitchCorrection ??= true
    clip.blendMode ??= 'normal'
    clip.blendOpacity ??= 100
    clip.fade = { fadeIn:0, fadeOut:0, ...clip.fade }
    for (const effect of clip.effects) if (!previous.has(effect.id)) effect.id = '<new>'
  }
  return copy
}

await runAcceptance('inspector', async ({ page, editor, execute, read, frame, reset, dir, tools }) => {
  page.setDefaultTimeout(6000)
  const reports = []
  let binding
  const saved = () => savedProject(frame, binding)
  const section = id => editor.locator('#pi-inspector-pane [data-section-id="'+id+'"]')
  const ensureOpen = async id => {
    const header = section(id).locator(':scope > [aria-expanded]').first()
    if (await header.getAttribute('aria-expanded') === 'false') await header.click()
    return section(id)
  }
  const operate = async (operation, params = {}, status = 'saved') => {
    const { revision:expectedRevision } = await saved()
    const response = await execute({ action:'operate', operation, params, expectedRevision })
    assert.equal(response.status, status, JSON.stringify(response).slice(0,300))
    assert.equal(response.revision, expectedRevision + (status === 'saved' ? 1 : 0))
    return response
  }
  const select = async clipId => operate('selection.set', { ids:[clipId] }, 'view')
  async function saveUI(revision) {
    await tools.locator('.dsh-draft-status').filter({ hasText:'未保存' }).waitFor()
    await tools.getByRole('button', { name:'保存草稿' }).click()
    await editor.locator('[data-pi-draft-revision="'+(revision+1)+'"][data-pi-draft-dirty="false"]').waitFor()
    const snapshot = await saved()
    assert.equal(snapshot.revision, revision+1)
    return snapshot
  }
  const button = (group, name) => group.getByRole('button', { name, exact:true })
  const click = (group, name) => () => button(group, name).click()
  const slider = (group, label, value, index = 0) => async () => {
    await button(group, '编辑'+label+'数值').nth(index).click()
    const field = group.locator('input:focus')
    await field.fill(String(value))
    await field.press('Enter')
  }
  const media = state => state.timeline.tracks.flatMap(t => t.clips)[0]
  const screenshot = name => page.screenshot({ path:join(dir,name+'.png') })
  // The save can complete before the first frame replaces the filename
  // placeholder. Require the decoded purple fixture on both paths before
  // capturing the full viewport, including the selection handles.
  const decodedSample = async () => {
    const visible = await editor.locator('[data-pi-preview-frame] canvas').first().evaluate(async canvas => {
      const ctx=canvas.getContext('2d')
      const deadline=performance.now()+6000
      let consecutive=0
      while (performance.now()<deadline) {
        await new Promise(requestAnimationFrame)
        const [r,g,b,a]=ctx.getImageData(canvas.width/4,canvas.height/4,1,1).data
        consecutive = r>100 && b>100 && g<20 && a===255 ? consecutive+1 : 0
        if (consecutive>=2) return true
      }
      return false
    })
    assert.ok(visible,'Preview did not display the decoded purple frame')
  }
  const requested = process.argv.slice(2)
  const failures = []
  async function group(name, test) {
    if (requested.length && !requested.includes(name)) return
    try {
      const draft = await reset()
      binding = draft.binding
      const clipId = media(await saved()).id
      await select(clipId)
      await decodedSample()
      await test(clipId)
    } catch (error) {
      console.error(name, error.message.slice(0,900))
      failures.push({ name, message:error.message })
      await screenshot(name+'-failed')
    }
  }
  async function compare(name, action, operation, params, value, expected, verifyDisplay) {
    console.log('Compare', name)
    const before = await saved()
    const initial = projectState(before, before)
    const extract = state => value(projectState(state,before))
    const original = value(initial)
    await action()
    const ui = await saveUI(before.revision)
    const actual = extract(ui)
    assert.notDeepEqual(actual, original, name+' UI had no effect')
    assert.deepEqual(actual, expected, name+' UI setting')
    if (verifyDisplay) await verifyDisplay()
    await screenshot(name+'-ui')
    await button(editor,'撤销').click()
    const restored = await saveUI(ui.revision)
    assert.deepEqual(projectState(restored,before), initial, name+' UI undo')

    await operate(operation,params)
    const agent = await saved()
    assert.deepEqual(projectState(agent,before), projectState(ui,before), name+' Agent vs UI')
    if (verifyDisplay) await verifyDisplay()
    await screenshot(name+'-agent')
    await operate('undo')
    const undone = await saved()
    assert.deepEqual(projectState(undone,before), initial, name+' Agent undo')
    assert.equal((await read()).revision,undone.revision)
    reports.push({ name,operation,params,before:original??null,ui:actual??null,uiUndo:extract(restored)??null,
      agent:extract(agent)??null,agentUndo:extract(undone)??null,binding,revisions:[before,ui,restored,agent,undone].map(s=>s.revision) })
  }
  await group('transform', async clipId => {
    const controls = await ensureOpen('transform')
    const change = (key,expected,action) => compare('transform-'+key,action,'clip.transform',
      { clipId,settings:{ [key]:expected } }, s=>media(s).transform[key],expected,decodedSample)
    await change('position',{ x:1,y:0 },click(controls,'向右移 1 像素'))
    await change('rotation',1,click(controls,'增大旋转角度'))
    await change('scale',{ x:1.25,y:1.25 },slider(controls,'滑块',125))
    await change('borderRadius',18,slider(controls,'滑块',18,2))
    await change('fitMode','cover',click(controls,'将适配模式设为填充'))
    await compare('opacity',slider(controls,'滑块',65,1),'clip.opacity',{ clipId,opacity:0.65 },s=>media(s).transform.opacity,0.65)
    const align = await ensureOpen('alignment')
    await compare('align-left',click(align,'左对齐'),'clip.transform',{clipId,settings:{position:{x:-240,y:0}}},
      s=>media(s).transform.position,{x:-240,y:0})
  })
  await group('color', async clipId => {
    const controls = await ensureOpen('color-grading')
    const balance = { temperature:-40,tint:8 }
    await compare('tungsten',click(controls,'应用钨丝灯白平衡'),'color.balance',{ clipId,...balance },s=>media(s).colorGrading,balance)
    await operate('color.balance',{clipId,...balance})
    await compare('grade-reset',click(controls,'全部重置'),'color.reset',{clipId},s=>media(s).colorGrading,undefined)
  })
  await group('audio', async clipId => {
    const controls = await ensureOpen('clip-audio')
    await compare('volume',slider(controls,'音量',63),'audio.volume',{ clipId,volume:0.63 },s=>media(s).volume,0.63)
    for (const [key,label] of [['fadeIn','淡入'],['fadeOut','淡出']]) {
      await compare(key,slider(controls,label,0.7),'audio.fade',{ clipId,[key]:0.7 },s=>media(s).fade[key],0.7)
    }
  })
  await group('speed', async clipId => {
    const controls = await ensureOpen('speed')
    for (const speed of [2,0.5]) {
      await compare('speed-'+speed,click(controls,'将速度设为'+speed+'×'),'clip.speed',
        {clipId,speed},s=>[media(s).speed,media(s).duration,s.timeline.duration],[speed,3/speed,3/speed])
    }
    await compare('reverse',click(controls,'倒放片段'),'clip.reverse',{clipId,reversed:true},s=>media(s).reversed,true)
    const curves = await ensureOpen('speed-curves')
    await compare('pitch',click(curves,'音高校正'),'clip.pitch',{clipId,pitchCorrection:false},s=>media(s).pitchCorrection,false)
  })
  await group('blend', async clipId => {
    const controls = section('blending')
    await compare('blend-mode',()=>controls.locator('select').selectOption('multiply'),'clip.blend',
      {clipId,mode:'multiply'},s=>media(s).blendMode,'multiply')
    await operate('clip.blend',{clipId,mode:'multiply'})
    await compare('blend-opacity',slider(controls,'滑块',59),'clip.blendOpacity',
      {clipId,percent:59},s=>media(s).blendOpacity,59)
  })
  await group('effects', async clipId => {
    const controls = await ensureOpen('video-effects')
    for (const [type,label] of [['brightness','亮度'],['blur','模糊'],['grayscale','灰度']]) {
      await compare('effect-'+type,async () => {
        await button(controls,'添加效果').click()
        await button(editor,'预览并添加'+label).click()
        await page.keyboard.press('Escape')
      },'effect.add',{clipId,type},s=>media(s).effects.map(e=>e.type),[type])
    }
    await operate('effect.add',{clipId,type:'brightness',settings:{value:17}})
    const effectId = media(await saved()).effects[0].id
    await compare('effect-value',slider(controls,'数值',37),'effect.update',{clipId,effectId,settings:{value:37}},
      s=>media(s).effects[0].params.value,37)
    await compare('effect-disable',click(controls,'禁用效果'),'effect.toggle',{clipId,effectId,enabled:false},
      s=>media(s).effects[0].enabled,false)
    await compare('effect-duplicate',click(controls,'复制效果'),'effect.duplicate',{clipId,effectId},
      s=>media(s).effects.map(e=>e.params.value),[17,17])
  })
  async function overlay(type) {
    await operate('track.add',{type:'graphics',name:'Overlay',position:0})
    const trackId = (await saved()).timeline.tracks.find(t=>t.name==='Overlay').id
    const params = {text:{text:'Demo'},shape:{type:'rectangle'},svg:{icon:'arrow'}}[type]
    await operate(type+'.add',{trackId,startTime:0,duration:2,...params})
    const clipId = (await saved())[type+'Clips'][0].id
    await select(clipId)
    await operate('preview.seek',{time:1},'view')
    // The opaque sample covers everything below it. Confirm the overlay is
    // actually visible in the preview, independently of the selection handles.
    const visible = await editor.locator('[data-pi-preview-frame] canvas').first().evaluate(async canvas => {
      const ctx = canvas.getContext('2d')
      const deadline = performance.now()+4000
      do {
        const pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data
        let bright = 0
        for (let i=1;i<pixels.length;i+=4) if (pixels[i]>80 && ++bright>25) return true
        await new Promise(requestAnimationFrame)
      } while (performance.now()<deadline)
      return false
    })
    assert.ok(visible,type+' must be visible above the sample')
    return { clipId, controls:await ensureOpen(type+'-properties') }
  }
  await group('text', async () => {
    const { clipId,controls } = await overlay('text')
    const text = '属性对照 · 示例'
    await compare('text-content',()=>controls.locator('textarea').fill(text),'text.content',
      {clipId,text},s=>s.textClips[0].text,text)
    for (const [label,key,value] of [['粗体','fontWeight','normal'],['斜体','fontStyle','italic'],
      ['右','textAlign','right'],['下划线','textDecoration','underline']]) {
      await compare('text-'+key,click(controls,label),'text.style',{clipId,style:{[key]:value}},
        s=>s.textClips[0].style[key],value)
    }
    const animations = await ensureOpen('text-animation')
    await compare('text-fade',()=>animations.getByRole('button',{name:/预览并应用(Fade In|淡入)$/}).click(),
      'text.animate',{clipId,preset:'fade',inDuration:0.5,outDuration:0.5},s=>s.textClips[0].animation?.preset,'fade')
  })
  await group('shape', async () => {
    const { clipId,controls } = await overlay('shape')
    const shape = s => s.shapeClips[0].style
    const edit = (key,setting,action,property,expected=setting) => compare('shape-'+key,action,'shape.style',
      {clipId,[key]:setting},s=>property(shape(s)),expected)
    await edit('fillOpacity',0.54,slider(controls,'不透明度',54),s=>s.fill.opacity)
    await edit('cornerRadius',18,slider(controls,'半径',18),s=>s.cornerRadius)
    await edit('strokeStyle','dashed',click(controls,'- - -'),s=>s.stroke.dashArray,[5,5])
    await edit('shadowBlur',14,slider(controls,'模糊',14),s=>s.shadow?.blur)
  })
  await group('svg', async () => {
    const { clipId,controls } = await overlay('svg')
    await compare('svg-color',click(controls,'将 SVG 颜色模式设为tint'),'svg.color',
      {clipId,colorMode:'tint'},s=>s.svgClips[0].colorStyle?.colorMode,'tint')
    await operate('svg.color',{clipId,colorMode:'tint'})
    await compare('svg-opacity',slider(controls,'不透明度',0.6),'svg.color',
      {clipId,colorMode:'tint',tintOpacity:0.6},s=>s.svgClips[0].colorStyle.tintOpacity,0.6)
  })
  for (const type of ['shape','svg']) {
    await group(type+'-zero', async () => {
      const {clipId,controls} = await overlay(type)
      const isSvg = type === 'svg'
      if (isSvg) await operate('svg.color',{clipId,colorMode:'tint'})
      const params = isSvg ? {clipId,colorMode:'tint',tintOpacity:0} : {clipId,fillOpacity:0}
      await compare(type+'-zero',slider(controls,'不透明度',0),isSvg ? 'svg.color' : 'shape.style',params,
        s=>isSvg ? s.svgClips[0].colorStyle.tintOpacity : s.shapeClips[0].style.fill.opacity,0,async () => {
          assert.equal((await button(controls,'编辑不透明度数值').innerText()).trim(),'0%')
        })
    })
  }
  const summary = { client, passed:reports.length, failures, reports }
  await writeFile(join(dir,requested.length ? requested.join('-')+'.json' : 'results.json'),JSON.stringify(summary,null,2))
  console.log('Inspector comparisons passed:',reports.length)
  assert.ok(reports.length>0)
  assert.deepEqual(failures,[])
})
