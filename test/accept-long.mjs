// A real 320-second synthetic file, isolated editor and production caption client.
// Only the outer Harness transport is replaced by a Playwright binding.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAcceptance } from './accept-fixture.mjs'
import { synthesize, service, prompts, quality } from './accept-speech.mjs'
import { createCaptions } from '../src/host/captions.js'

if(!process.argv.includes('--live')) throw new Error('Use --live to send a synthetic fixture to the intranet service.')
const endpoint=service()
const varied = process.argv.includes('--varied')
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
await runAcceptance(varied?'long-varied':'long',async ({page,frame,editor,tools,execute,read,dir,scope,open})=>{
  const temp=mkdtempSync(join(tmpdir(),'openreel-long-'))
  const result={uploads:[],verified:false}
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
      pcm.copy(audio,t*rate*2)
      reference.push(...spans.map(([a,b],i)=>({start:t+a,end:t+b,index:i})))
    }
    execFileSync('ffmpeg',['-loglevel','error','-f','s16le','-ar','16000','-ac','1','-i','pipe:0',file],{input:audio})
    writeFileSync(join(temp,'openreel-caption-service.json'),JSON.stringify({endpoint}),{mode:0o600})
    await page.exposeFunction('speechTest',async (op,fields)=>{
      assert.ok(['settings','transcribe'].includes(op))
      const start=Date.now()
      const r=await captions.handle({...scope,...fields,op},controller.signal)
      if(op==='transcribe'){
        const data=Buffer.from(fields.audio,'base64')
        const duration=Number(data.readBigUInt64BE(18)&((1n<<36n)-1n))/rate
        // Compare retries of this synthetic fixture without retaining any
        // audio, transcript or service address in the report.
        const info={duration,cues:r.cues.length,ms:Date.now()-start,
          fixtureSha256:createHash('sha256').update(data).digest('hex')}
        result.uploads.push(info)
        console.log('Completed intranet batch',info)
      }
      return r
    })
    await frame.evaluate(iframe=>{
      const w=iframe.contentWindow
      w.openReelDsh.setCaptionBridge({
        signal:new w.AbortController().signal,
        settings:()=>window.speechTest('settings',{}),
        transcribe:(version,bytes,language)=>{
          const parts=[]
          for(let i=0;i<bytes.length;i+=24576) parts.push(w.btoa(String.fromCharCode(...bytes.subarray(i,i+24576))))
          return window.speechTest('transcribe',{version,language,audio:parts.join('')})
        }
      })
    })
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),tools.getByRole('button',{name:'导入素材'}).click()])
    await chooser.setFiles(file)
    await tools.getByText('未保存').waitFor()
    await tools.getByRole('button',{name:'保存草稿'}).click()
    await tools.getByText(/已保存/).waitFor()
    const draft=await read()
    const insert=await execute({action:'insert',mediaId:draft.media[0].id,startTime:0,expectedRevision:draft.revision})
    assert.equal(insert.duration,seconds)
    const job=await execute({action:'caption_start',clipId:insert.clipId,language:'zh',expectedRevision:insert.revision})
    const dialog=editor.getByRole('dialog',{name:'云端自动字幕'})
    const btn=name=>dialog.getByRole('button',{name,exact:true})
    await btn('生成云端字幕').waitFor()
    assert.equal(result.uploads.length,0)
    await btn('生成云端字幕').click()
    await btn('保存可编辑字幕').waitFor({timeout:250000})
    const lines=await dialog.locator('ol > li > div').allTextContents()
    assert.equal(result.uploads.length,2)
    assert.ok(Math.abs(result.uploads.reduce((n,u)=>n+u.duration,0)-322)<0.005)
    assert.equal((await read()).revision,insert.revision)
    await btn('保存可编辑字幕').click()
    await editor.locator('[data-pi-draft-revision="'+(insert.revision+1)+'"]').waitFor()
    const status=await execute({action:'job',operation:'status',jobId:job.jobId})
    assert.equal(status.status,'completed')
    const items=[]
    for(let offset=0;offset!==undefined;){
      const page=await execute({action:'inspect',operation:'items',offset})
      items.push(...page.entries.filter(item=>item.sourceClipId===insert.clipId))
      offset=page.nextOffset
    }
    items.sort((a,b)=>a.startTime-b.startTime)
    const timed=reference.map(r=>items.some(c=>c.startTime<=(r.start+r.end)/2&&c.startTime+c.duration>=(r.start+r.end)/2))
    const explicit = ['歡迎來到視頻剪輯測試','今天是星期三','我們一起給視頻添加字幕']
    const original=varied?scenes.join(''):prompts.zh.join('').repeat(seconds/step)
    const raw=lines.join('')
    const simplified=execFileSync('swift',['-module-cache-path',join(tmpdir(),'ore-accept-swift-cache'),'-e',
      'import Foundation; let s=String(data:FileHandle.standardInput.readDataToEndOfFile(),encoding:.utf8)!;print(s.applyingTransform(StringTransform("Traditional-Simplified"),reverse:false)!)'],
      {input:raw,encoding:'utf8'})
    writeFileSync(join(dir,'alignment.json'),JSON.stringify({reference,lines,rawCues:items.map(c=>[c.startTime,c.duration])},null,2))
    Object.assign(result,{ words:quality('zh',raw,original), simplified:quality('zh',simplified,original),
      ...(!varied&&{traditional:quality('zh',raw,explicit.join('').repeat(seconds/step))}),
      expected:reference.length,preview:lines.length,saved:items.length,midpoints:timed.filter(Boolean).length,
      missed:reference.filter((_,i)=>!timed[i]).map(v=>v.start),status:status.status,
      slices:items.map(i=>[i.startTime,i.duration]),revision:status.savedRevision })
    assert.equal(status.captionCount,items.length)
    assert.equal(result.midpoints,reference.length)
    assert.equal(result.preview,result.saved)
    assert.ok(items.every(c=>c.startTime>=0 && c.duration>0 && c.startTime+c.duration<=320.001))
    const reopened=await open(scope)
    const undo=await reopened.execute({action:'operate',operation:'undo',expectedRevision:status.savedRevision})
    assert.equal((await reopened.execute({action:'inspect',operation:'items'})).total,1)
    const again=await open(scope)
    const redo=await again.execute({action:'operate',operation:'redo',expectedRevision:undo.revision})
    assert.equal(redo.revision,status.savedRevision+2)
    assert.equal((await again.execute({action:'inspect',operation:'items'})).total,items.length+1)
    result.reopenedRedo=true
    result.undo=true
    result.verified=true
    console.log('Long speech',{expected:reference.length,saved:items.length,midpoints:result.midpoints,edits:result.words.edits})
  }finally{
    controller.abort()
    captions.stop()
    writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2)+'\n')
    rmSync(temp,{recursive:true,force:true})
  }
})
