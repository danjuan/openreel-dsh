// Offline test of the packaged editor. Keep independent sources so a decoder
// cannot accidentally read the next clip's pixels from the previous source.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { digest } from '../scripts/harness-package.mjs'
import { importSample, runAcceptance } from './accept-fixture.mjs'

const client = digest(readFileSync(join(process.env.OPENREEL_PACKAGE || 'dist','client.js')))
const ffmpeg = (...args) => execFileSync('ffmpeg',['-v','error',...args],{maxBuffer:16*1024*1024})

// At both cuts the outer colour must be a blend. A thin white line stays
// sharp in a crossfade and softens in a blur, distinguishing the two effects.
// Consecutive seeks always expect different pixels so a stale frame fails.
const samples = [[4.6,'red'],[5,'crossfade'],[5.4,'green'],[10,'blue'],
  [7.6,'green'],[8,'blur'],[8.4,'blue']]
function matches(kind, [r,g,b,wr,wg,wb]) {
  const line = Math.min(wr,wg,wb)
  if (kind==='crossfade') return r>40 && g>40 && b<12 && line>150
  if (kind==='blur') return g>40 && b>40 && r<12 && line<100
  const primary = ['red','green','blue'].indexOf(kind)
  return line>200 && [r,g,b].every((n,i)=>i===primary?n>215:n<24)
}

function movie(file) {
  // One scanline away from captions. Compare the complete decoded streams
  // separately to detect differences outside the sampled area.
  const pixels = ffmpeg('-i',file,'-an','-vf','format=rgb24,crop=480:1:0:68',
    '-pix_fmt','rgb24','-f','rawvideo','-')
  assert.equal(pixels.length,390*480*3)
  for (let frame=234;frame<=246;frame++) {
    const red=pixels[(frame*480+120)*3]
    assert.ok(red<12,'Unexpected red at the second transition, frame '+frame)
  }
  const colours = samples.map(([time,kind]) => {
    const at = x => {
      const start = (time*30*480+x)*3
      return pixels.subarray(start,start+3)
    }
    const rgb = [...at(120),...at(240)]
    assert.ok(matches(kind,rgb),basename(file)+' '+time+'s '+kind+' '+rgb)
    return rgb
  })
  const hashes = ffmpeg('-i',file,'-map','0:v:0','-map','0:a:0','-c:v','rawvideo','-c:a','pcm_s24le',
    '-f','streamhash','-').toString().trim().split('\n')
  assert.equal(hashes.length,2)
  const audio = ffmpeg('-i',file,'-vn','-ac','1','-ar','48000','-f','f32le','-')
  assert.equal(audio.length,13*48000*4)
  function level(time) {
    let total = 0
    const center = Math.round(time*48000)
    for (let i=center-480;i<center+480;i++) total += audio.readFloatLE(i*4)**2
    return Math.sqrt(total/960)
  }
  const reference = level(1)
  assert.ok(reference>0.01)
  for (const time of [5,8]) {
    assert.ok(level(time-0.02)<reference*0.25 && level(time+0.02)<reference*0.25,'Missing audio fade at '+time)
    assert.ok(level(time-0.35)>reference*0.9 && level(time+0.35)>reference*0.9,'Missing audio around '+time)
  }
  assert.ok(level(10)>reference*0.9,'Stale audio fade at the old cut')
  return {colours,hashes,audioFades:[5,8]}
}

// Before trimming, set draft.background to color #000000. Clip B is green
// followed by exactly 2 seconds of red, then clip C is all blue. Remove those
// 2 seconds from B with rippleTrim and pass the new cut time here.
async function verifyHeldPlayback(editor, op, cut, record) {
  const canvas = editor.locator('[data-pi-preview-frame] canvas').first()
  // Quarter speed gives real-time composition 800 ms to show the held half.
  await op('preview.rate',{rate:0.25})
  try {
    for (const from of [-0.45, 0.01]) {
      await op('preview.seek',{time:cut+from})
      await canvas.evaluate(async (canvas, from) => {
        const ctx = canvas.getContext('2d')
        const pixel = () => [...ctx.getImageData(canvas.width/4,canvas.height/4,1,1).data.slice(0,3)]
        const deadline = performance.now()+8000
        while (true) {
          await new Promise(resolve=>requestAnimationFrame(resolve))
          const [r,g,b]=pixel()
          if (r<12 && (from<0 ? g>215 && b<12 : g>12 && b>115)) break
          if (performance.now()>deadline) throw Error('Unexpected paused frame '+[r,g,b])
        }
        const data = {started:performance.now(),frames:[],done:false}
        canvas.heldPlayback = data
        const sample = () => {
          if (data.done) return
          const rgb = pixel()
          if (String(data.frames.at(-1)?.rgb)!==String(rgb)) {
            data.frames.push({ms:Math.round(performance.now()-data.started),rgb})
          }
          // Stop after reaching solid blue. Keep the whole transition trace.
          if (rgb[2]>=253 && rgb[0]<3 && rgb[1]<3) data.done = true
          if (!data.done && performance.now()-data.started<14000) requestAnimationFrame(sample)
        }
        sample()
      },from)
      await op('preview.play')
      const frames = await canvas.evaluate(async canvas => {
        const data = canvas.heldPlayback
        while (!data.done && performance.now()-data.started<14000)
          await new Promise(resolve=>requestAnimationFrame(resolve))
        data.done=true
        delete canvas.heldPlayback
        return data.frames
      })
      await op('preview.pause')
      record({start:cut+from,frames})
      assert.ok(frames.every(({rgb:[r,g]})=>r<=g+2 && r<12),'Discarded red tail visible')
      if (from<0) assert.ok(frames.some(({rgb:[,g,b]})=>g>95 && b>12),'First half absent')
      assert.ok(frames.slice(1).some(({rgb:[,g,b]})=>g>7 && b>137),'Held half absent')
      assert.ok(frames.at(-1).rgb[2]>=253,'Blue clip did not start')
    }
  } finally {
    await op('preview.rate',{rate:1})
  }
}

async function verifyTrim(edge,{page,editor,frame,tools,execute,read,sample,scope,open,dir}) {
  const tail=edge==='end'
  const report = {client,passed:false,preview:{},movies:{}}
  const write = () => writeFileSync(join(dir,'results.json'), JSON.stringify(report,null,2)+'\n')
  write()
  const inspect = (operation,options={}) => execute({action:'inspect',operation,...options})
  const command = async args => execute({...args,expectedRevision:(await inspect('state')).revision})
  const op = (operation,params={}) => command({action:'operate',operation,params})
  const button = (name,root=editor) => root.getByRole('button',{name,exact:true})
  const idle = () => editor.locator('.dsh-tools[aria-busy="false"]').waitFor({timeout:30000})
  async function save() {
    await idle()
    await tools.getByText('未保存').waitFor()
    await button('保存草稿',tools).click()
    await tools.getByText(/已保存/).waitFor()
  }

  const files = [sample,join(dirname(sample),'middle.mp4'),join(dirname(sample),'last.mp4')]
  for (const [i,colour] of ['red','lime','blue'].entries()) {
    const marker=tail && i===1 ? ",drawbox=x=0:y=0:w=iw:h=ih:c=red:t=fill:enable='gte(n,90)'" : ""
    ffmpeg('-y','-f','lavfi','-i','color='+colour+':s=480x270:r=30:d=5'+marker+',drawbox=x=236:y=0:w=8:h=ih:c=white:t=fill',
      '-f','lavfi','-i','sine=frequency='+[330,440,660][i]+':sample_rate=48000:duration=5',
      '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movie_timescale','48000',files[i])
  }
  if (tail) {
    const line=ffmpeg('-i',files[1],'-an','-vf','format=rgb24,crop=1:1:120:68','-pix_fmt','rgb24','-f','rawvideo','-')
    const before=[...line.subarray(89*3,90*3)], after=[...line.subarray(90*3,91*3)]
    assert.ok(before[1]>230 && before[0]<12 && after[0]>230 && after[1]<12)
    report.fixture={frame89:before,frame90:after}
  }
  await importSample(page,{editor,tools},sample)
  await save()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),button('导入素材',tools).click()])
  await chooser.setFiles(files.slice(1))
  await save()
  const draft = await read()
  const {id:trackId,clips:[{id:a}]} = draft.tracks[0]
  const insert = async file => (await command({action:'insert',trackId,
    mediaId:draft.media.find(m=>m.name===basename(file)).id})).clipId
  const b = await insert(files[1]), c = await insert(files[2])
  await op('captions.import',{clipId:b,text:'1\n00:00:00,250 --> 00:00:01,000\nCut\n\n2\n00:00:01,500 --> 00:00:03,000\nKeep\n'})
  await op('captions.import',{clipId:c,text:'1\n00:00:01,000 --> 00:00:03,000\nMove\n'})
  const transitions = [
    {clipId:a,rightClipId:b,type:'crossfade',duration:0.5,settings:{curve:'linear',audioFade:true}},
    {clipId:b,rightClipId:c,type:'blur',duration:0.4,settings:{intensity:1.25,audioFade:true}},
  ]
  for (const transition of transitions) await op('transition.add',transition)
  if (tail) await op('draft.background',{mode:'color',color:'#000000'})

  async function state() {
    const {duration,revision} = await read()
    const {entries} = await inspect('items')
    const byTime = (a,b) => a.startTime-b.startTime
    const clips = entries.filter(i=>i.type==='video').sort(byTime)
      .map(i=>[i.id,i.startTime,i.inPoint,i.outPoint])
    const captions = entries.filter(i=>i.caption).sort(byTime)
      .map(i=>[i.sourceClipId,i.startTime,i.duration])
    // Verify the actual saved parameters as well as the public Agent readback.
    const saved = await frame.evaluate(async (iframe,{key,trackId})=>{
      const get = req => new Promise((ok,bad)=>{
        req.onsuccess = () => ok(req.result)
        req.onerror = () => bad(req.error)
      })
      const db = await get(iframe.contentWindow.indexedDB.open('openreel.dsh'))
      try {
        const {project,revision} = await get(db.transaction('projects').objectStore('projects').get(key))
        return {revision,transitions:project.timeline.tracks.find(t=>t.id===trackId).transitions}
      } finally { db.close() }
    },{key:[scope.workspaceId,scope.sessionId],trackId})
    assert.equal(saved.revision,revision)
    const track = (await inspect('tracks')).entries.find(t=>t.id===trackId)
    const summary = ({id,clipAId,clipBId,type,duration,params,audioFade,curve,intensity}) => ({
      id,clipAId,clipBId,type,duration,audioFade:params?.audioFade??audioFade,
      curve:params?.curve??curve,intensity:params?.intensity??intensity,
    })
    assert.deepEqual(track.transitions.map(summary),saved.transitions.map(summary))
    // Confirm that both visible timeline badges still sit on the correct cuts.
    for (const t of saved.transitions) {
      const badge = editor.locator('[data-transition-id="'+t.id+'"]')
      await badge.waitFor()
      assert.match(await badge.getAttribute('aria-label'),t.type==='blur'?/模糊叠化/:/交叉淡化/)
      const distance = await badge.evaluate((node,rightId)=>{
        const right = node.ownerDocument.querySelector('[data-or-clip-id="'+rightId+'"]')
        const box = node.getBoundingClientRect()
        return box.left+box.width/2-right.getBoundingClientRect().left
      },t.clipBId)
      assert.ok(Math.abs(distance)<=1,'Transition handle is detached from its cut: '+distance)
    }
    return {duration,clips,captions,transitions:saved.transitions}
  }

  const initial = report.original = await state()
  assert.deepEqual(initial.clips,[[a,0,0,5],[b,5,0,5],[c,10,0,5]])
  assert.equal(initial.duration,15)
  assert.deepEqual(initial.captions,[[b,5.25,0.75],[b,6.5,1.5],[c,11,2]])
  assert.equal(new Set(initial.transitions.map(t=>t.id)).size,2)
  assert.deepEqual(initial.transitions.map(({clipAId,clipBId,type,duration,params})=>({
    clipId:clipAId,rightClipId:clipBId,type,duration,settings:params,
  })),transitions)
  const expected = {...initial,duration:13,clips:[[a,0,0,5],tail?[b,5,0,3]:[b,5,2,5],[c,8,0,5]],
    captions:tail?[[b,5.25,0.75],[b,6.5,1.5],[c,9,2]]:[[b,5,1],[c,9,2]]}
  write()

  async function select() {
    await op('timeline.zoom',{pixelsPerSecond:40})
    await op('selection.set',{ids:[b]})
  }
  const dialog = editor.getByRole('dialog',{name:'裁短并接上'})
  const seconds = dialog.locator('input[name="seconds"]')
  async function show() {
    await editor.getByTestId('timeline-tracks-scroll').locator('[data-or-clip-id="'+b+'"]').click({button:'right'})
    await editor.getByText('裁短并接上…',{exact:true}).filter({visible:true}).last().click()
    await dialog.locator('select[name="edge"]').selectOption(edge)
  }
  const start = (await read()).revision
  // The tail fixture deliberately changes the old outgoing colour at 10s.
  report.preview.original = await preview('original',tail?[[5,'crossfade'],[9,'red']]:[[5,'crossfade'],[10,'blur']])
  write()
  const available = await inspect('operations',{query:'clip.rippleTrim',clipId:b})
  assert.equal(available.entries[0].disabledReason,undefined)
  assert.equal(available.entries[0].minimumRemainingSeconds,0.45)
  await select()
  await show()
  await seconds.fill('4.7') // 0.3s cannot fit both 0.25s incoming and 0.2s outgoing.
  assert.ok(await button('应用',dialog).isDisabled())
  assert.match(await dialog.getByRole('alert').innerText(),/0\.45/)
  await seconds.fill('2')
  assert.ok(await button('应用',dialog).isEnabled())
  await button('取消',dialog).click()
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(await state(),initial)
  assert.equal((await read()).revision,start)
  report.cancelled = true
  await assert.rejects(op('clip.rippleTrim',{clipId:b,edge,seconds:4.7}),/transition/i)
  assert.equal((await read()).revision,start)
  assert.deepEqual(await state(),initial)
  report.rejected = true
  write()

  async function preview(source,points=samples) {
    const results = []
    const canvas = editor.locator('[data-pi-preview-frame] canvas').first()
    for (const [time,kind] of points) {
      await op('preview.seek',{time})
      const deadline = Date.now()+8000
      let rgb
      do {
        rgb = await canvas.evaluate(async canvas=>{
          await new Promise(resolve=>requestAnimationFrame(resolve))
          const pixel = x => canvas.getContext('2d').getImageData(canvas.width*x,canvas.height/4,1,1).data.slice(0,3)
          return [...pixel(0.25),...pixel(0.5)]
        })
      } while (!matches(kind,rgb) && Date.now()<deadline)
      assert.ok(matches(kind,rgb),source+' preview '+time+'s '+kind+' '+rgb)
      results.push({time,kind,rgb,hash:digest(Buffer.from(await canvas.evaluate(c=>c.toDataURL().split(',')[1]),'base64'))})
      if (kind==='crossfade'||kind==='blur') {
        await page.screenshot({path:join(dir,source+'-'+kind+'.png'),animations:'disabled'})
      }
    }
    return results
  }

  for (const source of ['manual','agent']) {
    const manual = source==='manual'
    await select()
    const revision = (await read()).revision
    if (manual) {
      await show()
      await seconds.fill('2')
      await button('应用',dialog).click()
      await save()
    } else await op('clip.rippleTrim',{clipId:b,edge,seconds:2})
    assert.equal((await read()).revision,revision+1)
    report[source] = await state()
    assert.deepEqual(report[source],expected)
    report.preview[source] = await preview(source)
    for (const {kind,rgb} of report.preview.original) {
      if (tail && kind==='red') continue // removed with the last two seconds
      assert.deepEqual(report.preview[source].find(frame=>frame.kind===kind).rgb,rgb,kind+' changed')
    }
    write()
    await open()
    assert.deepEqual(await state(),expected)
    if (tail) {
      report.playback ??= {}
      report.playback[source]=[]
      await verifyHeldPlayback(editor,op,8,trace=>{
        report.playback[source].push(trace)
        write()
      })
    }
    const [download] = await Promise.all([
      page.waitForEvent('download',{timeout:120000}),
      manual ? button('导出').click() : command({action:'export',operation:'start',preset:'mp4'}),
    ])
    const file = join(dir,source+'.mp4')
    await download.saveAs(file)
    await idle()
    report.movies[source] = movie(file)
    assert.equal((await read()).revision,revision+1)
    if (manual) {
      await button('撤销').click()
      await save()
    } else await op('undo')
    assert.deepEqual(await state(),initial)
    await open()
    await op('redo')
    assert.deepEqual(await state(),expected)
    assert.equal((await read()).revision,revision+3)
    if (manual) {
      await op('undo')
      assert.deepEqual(await state(),initial)
    }
  }
  assert.deepEqual(report.manual,report.agent)
  assert.deepEqual(report.preview.manual,report.preview.agent)
  assert.deepEqual(report.movies.manual,report.movies.agent)
  Object.assign(report,{passed:true,frames:390,undo:true,redo:true})
  write()
  console.log('PASS: ripple trim preserved both transitions in the reopened draft, preview and export',edge)
}

await runAcceptance('ripple-transitions',context=>verifyTrim('start',context))
await runAcceptance('ripple-tail',context=>verifyTrim('end',context))
