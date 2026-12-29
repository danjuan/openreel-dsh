// A real 320-second synthetic file, isolated editor and production caption client.
// Only the outer Harness transport is replaced by a Playwright binding.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAcceptance } from './accept-fixture.mjs'
import { watchCaptionConfirmations } from './chat-workflow.mjs'
import { synthesize, service, prompts, quality } from './accept-speech.mjs'
import { createCaptions } from '../src/host/captions.js'
import { digest } from '../scripts/harness-package.mjs'

if(!process.argv.includes('--live')) throw new Error('Use --live to send a synthetic fixture to the intranet service.')
const endpoint=service()
const varied = process.argv.includes('--varied')
const automatic = process.argv.includes('--automatic')
const baseline = process.argv.includes('--baseline')
const irregular = process.argv.includes('--irregular')
const detect = process.argv.includes('--detect')
assert.ok(!(irregular && varied),'Choose one audio fixture')
const name=(varied?'long-varied':irregular?'long-irregular':'long')+(automatic?'-automatic':'')+(detect?'-detect':'')
const client=digest(readFileSync(join(process.env.OPENREEL_PACKAGE || 'dist','client.js')))
const scenes = [
  '早上六点钟，窗外传来了鸟叫声','我拉开窗帘，看见远处的青山','山脚下有一条清澈的小河','清晨的阳光照亮了整个村庄',
  '早餐准备了豆浆和两个包子','今天我们去河边拍一段视频','出门以前，记得带上雨伞','相机和水杯都放在背包里',
  '沿着石板路一直往前走','路边的桂花散发着清香','一辆蓝色的自行车停在树下','两只小猫在草地上玩耍',
  '我们来到桥头的小商店','店里的老板正在整理书架','他向我们介绍了附近的风景','过桥以后，可以看见一座白塔',
  '河面上有几条小船','一位老人坐在岸边钓鱼','孩子们围在一起画画','他们把天空画成了淡紫色',
  '中午的风越来越大','乌云从山的那边慢慢飘过来','我们在亭子里休息了一会儿','阵雨过后，空气更加清新',
  '下午我们回到村口的车站','从这里坐车回家需要半个小时','回家以后，先把照片整理好','然后挑选一段清晰的录像',
  '请把开头的空白剪掉','给每一段对白加上字幕','检查声音和画面是否同步','今天的拍摄和剪辑就到这里',
]
// Read the actual saved project and the outer cut points. Never pass the
// checkpoint itself (which includes the endpoint) out of the editor.
async function stored(frame,scope,clipId){
  return frame.evaluate(async (iframe,{scope,clipId})=>{
    const wait=r=>new Promise((ok,bad)=>{ r.onsuccess=()=>ok(r.result); r.onerror=()=>bad(r.error) })
    const db=await wait(iframe.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const key=[scope.workspaceId,scope.sessionId]
      const store=db.transaction('projects').objectStore('projects')
      const [{project,revision},task]=await Promise.all([wait(store.get(key)),wait(store.get([...key,'captions',clipId]))])
      return {revision,batches:task?.batches.map(({start,end})=>({start,end})),
        clips:project.timeline.tracks.flatMap(t=>t.clips.map(c=>c.id)),
        cues:(project.textClips??[]).map(c=>({source:c.metadata?.captionSourceClipId,text:c.text,
          start:c.startTime,end:c.startTime+c.duration})).sort((a,b)=>a.start-b.start)}
    } finally { db.close() }
  },{scope,clipId})
}

// Midpoint coverage alone lets one overlong line hide several missing lines.
// Count matches in both directions. The two raw responses can legitimately
// include the same words at their shared edge, the final captions cannot.
function coverage(reference,ranges){
  const hits=reference.map(({start,end})=>ranges.filter(([a,b])=>a<=(start+end)/2 && (start+end)/2<=b).length)
  const matches=ranges.map(([a,b])=>reference.filter(({start,end})=>a<=(start+end)/2 && (start+end)/2<=b).length)
  return {midpoints:hits.filter(Boolean).length,missed:reference.filter((_,i)=>!hits[i]).map(r=>r.start),
    duplicate:hits.filter(n=>n>1).length,spanning:matches.filter(n=>n>1).length,unmatched:matches.filter(n=>!n).length}
}

await runAcceptance(name,async ({page,frame,editor,tools,execute,read,dir,scope,open})=>{
  const temp=mkdtempSync(join(tmpdir(),'openreel-long-'))
  const result={client,automatic,baseline,irregular,language:detect?'auto':'zh',uploads:[],verified:false}
  const controller=new AbortController()
  const captions=createCaptions(()=>scope,temp,temp)
  try {
    const file=join(temp,'long.wav')
    const repeated=varied?null:synthesize('zh')
    const seconds=320, step=10, rate=16000
    const audio=Buffer.alloc(seconds*rate*2)
    const reference=[]
    for(let t=0;t<seconds;t+=step) {
      const {pcm,spans}=repeated??synthesize('zh',[scenes[t/step]])
      assert.ok(pcm.length<=step*rate*2)
      // A second repeat fixture moves each group by -375 to +625 ms.
      // Keep every spoken sample and vary the pauses independently of the
      // editor's clock. Derive the reference directly from the source spans.
      const shift=irregular?((5*(t/step)%9)-3)/8:0
      const first=Math.round(spans[0][0]*rate), last=Math.round(spans.at(-1)[1]*rate)
      assert.ok(first+shift*rate>=0 && last+shift*rate<=step*rate)
      pcm.copy(audio,((t+shift)*rate+first)*2,first*2,last*2)
      reference.push(...spans.map(([a,b],i)=>({start:t+shift+a,end:t+shift+b,index:i})))
    }
    execFileSync('ffmpeg',['-loglevel','error','-f','s16le','-ar','16000','-ac','1','-i','pipe:0',file],{input:audio})
    writeFileSync(join(temp,'openreel-caption-service.json'),JSON.stringify({endpoint}),{mode:0o600})
    let batch=0, cursor=0
    async function speechTest(op,fields){
      assert.ok(['settings','transcribe'].includes(op))
      if(op==='settings') return captions.handle({...scope,op},controller.signal)
      assert.equal(!!fields.intranetOnly,automatic)
      assert.equal(fields.language,result.language)
      const {revision,batches,cues}=await stored(frame,scope,insert.clipId)
      assert.equal(revision,insert.revision)
      assert.equal(cues.length,0)
      assert.equal(batches.length,2)
      assert.deepEqual([batches[0].start,batches[0].end-batches[1].start,batches[1].end],[0,2,seconds])
      assert.ok(batches.every(b=>b.end>b.start && b.end-b.start<=300))
      result.batches??=batches
      assert.deepEqual(batches,result.batches)
      if(batch===0 && cursor===batches[0].end*rate){
        batch=1
        cursor=batches[1].start*rate
      }
      const data=Buffer.from(fields.audio,'base64')
      const samples=Number(data.readBigUInt64BE(18)&((1n<<36n)-1n))
      const duration=samples/rate, start=cursor/rate
      assert.ok(samples>0 && cursor+samples<=batches[batch].end*rate)
      // Check the selected samples before transmitting. This detects missing
      // or duplicated audio even when the sum of request durations is right.
      const decoded=execFileSync('ffmpeg',['-v','error','-xerror','-f','flac','-i','pipe:0','-f','s16le','pipe:1'],
        {input:data,maxBuffer:16*1024*1024})
      assert.ok(decoded.equals(audio.subarray(cursor*2,(cursor+samples)*2)),'Uploaded PCM differs from the source')
      const sent=Date.now()
      const r=await captions.handle({...scope,...fields,op},controller.signal)
      const info={batch:batch+1,start,duration,cues:r.cues.length,ms:Date.now()-sent,
        fixtureSha256:digest(data),pcmMatched:true,intranetOnly:!!fields.intranetOnly}
      result.uploads.push({...info,relative:r.cues.map(c=>[c.startTime,c.endTime]),
        absolute:r.cues.map(c=>[start+c.startTime,start+c.endTime])})
      cursor+=samples
      console.log('Completed intranet request',info)
      return r
    }
    // Surface bridge errors in the test directly instead of timing out while
    // the editor waits for a manual retry.
    const failure=Promise.withResolvers()
    failure.promise.catch(()=>{})
    await page.exposeFunction('speechTest',async (op,fields)=>{
      try { return await speechTest(op,fields) }
      catch(error){ failure.reject(error); throw error }
    })
    await frame.evaluate(iframe=>{
      const w=iframe.contentWindow
      w.openReelDsh.setCaptionBridge({
        signal:new w.AbortController().signal,
        settings:()=>window.speechTest('settings',{}),
        transcribe:(version,bytes,language,_signal,intranetOnly)=>{
          const parts=[]
          for(let i=0;i<bytes.length;i+=24576) parts.push(w.btoa(String.fromCharCode(...bytes.subarray(i,i+24576))))
          return window.speechTest('transcribe',{version,language,intranetOnly,audio:parts.join('')})
        }
      })
    })
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),tools.getByRole('button',{name:'导入素材'}).click()])
    await chooser.setFiles(file)
    await editor.locator('.dsh-tools[aria-busy="false"]').waitFor({timeout:30000})
    await tools.getByText('未保存').waitFor()
    await tools.getByRole('button',{name:'保存草稿'}).click()
    await tools.getByText(/已保存/).waitFor()
    const draft=await read()
    const insert=await execute({action:'insert',mediaId:draft.media[0].id,startTime:0,expectedRevision:draft.revision})
    assert.equal(insert.duration,seconds)
    const before=await stored(frame,scope,insert.clipId)
    assert.deepEqual([before.revision,before.clips,before.cues],[insert.revision,[insert.clipId],[]])
    const confirmations=await watchCaptionConfirmations(frame)
    const command={action:'caption_start',clipId:insert.clipId,expectedRevision:insert.revision,...(!detect&&{language:'zh'})}
    // Simulate only the trusted call context normally supplied by the host.
    // No approval field is accepted in the command.
    const job=automatic?await frame.evaluate((iframe,command)=>iframe.contentWindow.openReelDsh.execute(command,{
      captionIntent:'a'.repeat(64),deadline:Date.now()+30000,signal:new AbortController().signal,isActive:async()=>true,
    }),command):await execute(command)
    let preview
    if(!automatic){
      const dialog=editor.getByRole('dialog',{name:'云端自动字幕'})
      const btn=name=>dialog.getByRole('button',{name,exact:true})
      await btn('生成云端字幕').waitFor()
      assert.equal(result.uploads.length,0)
      await btn('生成云端字幕').click()
      await Promise.race([btn('保存可编辑字幕').waitFor({timeout:250000}),failure.promise])
      preview=await dialog.locator('ol > li').evaluateAll(rows=>rows.map(row=>{
        const [start,end]=row.querySelector('small').textContent.match(/[\d.]+/g).map(Number)
        return {start,end,text:row.querySelector('div').textContent}
      }))
      assert.equal((await read()).revision,insert.revision)
      await btn('保存可编辑字幕').click()
    }
    const committed=editor.locator('[data-pi-draft-revision="'+(insert.revision+1)+'"][data-pi-draft-dirty="false"]')
    await Promise.race([committed.waitFor({timeout:250000}),failure.promise])
    result.confirmations=await confirmations()
    assert.equal(result.confirmations,automatic?0:1)
    assert.equal(batch,1)
    assert.equal(cursor,seconds*rate)
    assert.ok(Math.abs(result.uploads.reduce((n,u)=>n+u.duration,0)-322)<0.005)
    const status=await execute({action:'job',operation:'status',jobId:job.jobId})
    assert.equal(status.status,'completed')
    assert.deepEqual([status.savedRevision,status.totalBatches,status.completedBatches],[insert.revision+1,2,2])
    const saved=await stored(frame,scope,insert.clipId)
    assert.deepEqual([saved.revision,saved.clips,saved.batches],[status.savedRevision,[insert.clipId],undefined])
    assert.ok(saved.cues.every(c=>c.source===insert.clipId))
    const items=[]
    for(let offset=0;offset!==undefined;){
      const page=await execute({action:'inspect',operation:'items',offset})
      items.push(...page.entries.filter(item=>item.sourceClipId===insert.clipId))
      offset=page.nextOffset
    }
    items.sort((a,b)=>a.startTime-b.startTime)
    const intervals=items.map(c=>[c.startTime,c.startTime+c.duration])
    const serviceRanges=result.uploads.flatMap(u=>u.absolute)
    const serviceCoverage=coverage(reference,serviceRanges)
    const timelineCoverage=coverage(reference,intervals)
    const previewCoverage=preview && coverage(reference,preview.map(c=>[c.start,c.end]))
    const pluginMissed=timelineCoverage.missed.filter(start=>!serviceCoverage.missed.includes(start))
    const explicit = ['歡迎來到視頻剪輯測試','今天是星期三','我們一起給視頻添加字幕']
    const expectedLines=reference.map((r,i)=>varied?scenes[i]:prompts.zh[r.index])
    const original=expectedLines.join('')
    const raw=saved.cues.map(c=>c.text).join('')
    const simplified=execFileSync('swift',['-module-cache-path',join(tmpdir(),'ore-accept-swift-cache'),'-e',
      'import Foundation; let s=String(data:FileHandle.standardInput.readDataToEndOfFile(),encoding:.utf8)!;print(s.applyingTransform(StringTransform("Traditional-Simplified"),reverse:false)!)'],
      {input:raw,encoding:'utf8'})
    const lineScores=reference.map(({start,end},i)=>{
      const matches=saved.cues.filter(c=>c.start<=(start+end)/2 && c.end>=(start+end)/2)
      return quality('zh',matches.map(c=>c.text).join(''),expectedLines[i])
    })
    writeFileSync(join(dir,'alignment.json'),JSON.stringify({reference,lineScores,serviceRanges,
      previewRanges:preview?.map(c=>[c.start,c.end]),savedRanges:intervals},null,2))
    Object.assign(result,{ words:quality('zh',raw,original), simplified:quality('zh',simplified,original),
      ...(!varied&&{traditional:quality('zh',raw,explicit.join('').repeat(seconds/step))}),
      worstLineError:Math.max(...lineScores.map(s=>s.charErrorRate)),
      serviceCoverage,previewCoverage,timelineCoverage,pluginMissed,
      expected:reference.length,preview:preview?.length,saved:items.length,midpoints:timelineCoverage.midpoints,
      missed:timelineCoverage.missed,status:status.status,
      slices:items.map(i=>[i.startTime,i.duration]),revision:status.savedRevision })
    assert.equal(status.captionCount,items.length)
    assert.equal(saved.cues.length,items.length)
    assert.deepEqual(intervals,saved.cues.map(c=>[c.start,c.end]))
    if(preview){
      assert.equal(result.preview,result.saved)
      // The timeline renderer wraps long titles using explicit newlines.
      assert.ok(preview.every((c,i)=>c.text.replaceAll('\n','')===saved.cues[i].text.replaceAll('\n','') &&
        Math.abs(c.start-saved.cues[i].start)<=0.000501 && Math.abs(c.end-saved.cues[i].end)<=0.000501),
        'Saved subtitles differ from the reviewed preview')
    }
    const full={midpoints:reference.length,missed:[],duplicate:0,spanning:0,unmatched:0}
    if(baseline) assert.equal(result.uploads.length,2)
    else if(!varied) {
      const head=result.uploads.filter(u=>u.batch===1)
      assert.ok(head.length>1,'Dense dialogue needs shorter requests')
      if(irregular) assert.ok(head.some(u=>u.start%20!==0),'The requests must adjust to the pauses')
    }
    assert.equal(serviceCoverage.midpoints,reference.length,'Missing speech in original service responses')
    assert.deepEqual(pluginMissed,[],'The editor dropped speech returned by the service')
    if(preview) assert.deepEqual(previewCoverage,full)
    assert.deepEqual(timelineCoverage,full)
    assert.equal(result.midpoints,reference.length)
    assert.equal(result.saved,reference.length)
    assert.ok(items.every(c=>c.startTime>=0 && c.duration>0 && c.startTime+c.duration<=320.001))
    const reopened=await open(scope)
    const matchesSaved=async (panel,revision)=>{
      const state=await stored(panel.frame,scope,insert.clipId)
      assert.ok(state.revision===revision && JSON.stringify(state.cues)===JSON.stringify(saved.cues),
        'Reopened captions differ from the saved timeline')
    }
    await matchesSaved(reopened,status.savedRevision)
    const undo=await reopened.execute({action:'operate',operation:'undo',expectedRevision:status.savedRevision})
    assert.equal((await reopened.execute({action:'inspect',operation:'items'})).total,1)
    const again=await open(scope)
    const undone=await stored(again.frame,scope,insert.clipId)
    assert.deepEqual([undone.revision,undone.clips,undone.cues.length],[status.savedRevision+1,[insert.clipId],0])
    const redo=await again.execute({action:'operate',operation:'redo',expectedRevision:undo.revision})
    assert.equal(redo.revision,status.savedRevision+2)
    assert.equal((await again.execute({action:'inspect',operation:'items'})).total,items.length+1)
    await matchesSaved(again,redo.revision)
    result.reopenedRedo=true
    result.undo=true
    result.verified=true
    console.log('Long speech',{name,expected:reference.length,saved:items.length,
      raw:serviceCoverage.midpoints,midpoints:result.midpoints,edits:result.words.edits})
  }finally{
    controller.abort()
    captions.stop()
    writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2)+'\n')
    rmSync(temp,{recursive:true,force:true})
  }
})
