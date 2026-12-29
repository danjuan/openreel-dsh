// Offline Chrome regression. Only the host's caption-intent context and ASR
// bridge are simulated. All audio extraction and saves use the shipped editor.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { digest } from '../scripts/harness-package.mjs'
import { runAcceptance } from './accept-fixture.mjs'
import { watchCaptionConfirmations } from './chat-workflow.mjs'

const client = digest(readFileSync(join(process.env.OPENREEL_PACKAGE || 'dist', 'client.js')))
const rate = 16000
// Distinct signals with a quiet window around 20s and 40s, even after
// trimming the first two seconds. Each FLAC request must match its source.
const source = Buffer.alloc(60 * rate * 2)
for (const [start, hz] of [[4,320],[24,640],[44,880]]) {
  for (let n = start * rate; n < (start + 4) * rate; n++) {
    source.writeInt16LE(Math.round(6000 * Math.sin(2 * Math.PI * hz * n / rate)), n * 2)
  }
}
function identify(encoded) {
  const pcm = execFileSync('ffmpeg',['-v','error','-xerror','-f','flac','-i','pipe:0','-f','s16le','pipe:1'],
    {input:Buffer.from(encoded,'base64'),maxBuffer:4*1024*1024})
  const matches = [0,2,20,22,40,42].filter(start => {
    const offset = start * rate * 2
    return pcm.equals(source.subarray(offset,offset + pcm.length))
  })
  assert.equal(matches.length,1,'Request must match one exact source interval')
  return [matches[0],matches[0]+pcm.length/(2*rate)]
}

// Read only timing and counters, never the saved text or the service settings.
async function checkpoint(frame, scope, clipId) {
  return frame.evaluate(async (f,key) => {
    const read = req => new Promise((ok,bad) => {
      req.onsuccess = () => ok(req.result)
      req.onerror = () => bad(req.error)
    })
    const db = await read(f.contentWindow.indexedDB.open('openreel.dsh'))
    try {
      const task = await read(db.transaction('projects').objectStore('projects').get(key))
      return task ? [task.completed.length,task.partial?.nextStart,task.partial?.cues.length] : null
    } finally { db.close() }
  }, [scope.workspaceId,scope.sessionId,'captions',clipId])
}

async function attach(frame) {
  await frame.evaluate(iframe => {
    const w = iframe.contentWindow
    w.openReelDsh.setCaptionBridge({
      signal:new w.AbortController().signal,
      settings:async () => ({endpoint:'fixture',version:'offline'}),
      async transcribe(_version,bytes,_language,_signal,intranetOnly) {
        const parts = []
        for (let i=0;i<bytes.length;i+=24576) parts.push(w.btoa(String.fromCharCode(...bytes.subarray(i,i+24576))))
        const cue = await window.simulateASR(parts.join(''),intranetOnly)
        if (!cue) throw Object.assign(new Error('Interrupted fixture'),{code:'openreel/caption-http-500'})
        return {cues:[cue]}
      },
    })
  })
}

await runAcceptance('ripple-resume', async ({page,frame,editor,tools,scope,open,read,execute,dir,sample}) => {
  const report = {client,simulated:true,passed:false,cases:[]}
  const save = () => writeFileSync(join(dir,'results.json'),JSON.stringify(report,null,2)+'\n')
  save()
  const file = join(dirname(sample),'pauses.wav')
  execFileSync('ffmpeg',['-v','error','-f','s16le','-ar',String(rate),'-ac','1','-i','pipe:0',file],{input:source})
  const requests = []
  await page.exposeFunction('simulateASR',(encoded,intranetOnly) => {
    assert.equal(intranetOnly,true)
    const range = identify(encoded)
    requests.push(range)
    // The first response is durable. The next request fails before a reply.
    if (requests.length === 2) return null
    const startTime = 5 - range[0] % 20
    return {startTime,endTime:startTime+2,text:'cue-'+Math.floor(range[0]/20)}
  })
  const authorized = command => frame.evaluate((f,cmd) => f.contentWindow.openReelDsh.execute(cmd,{
    captionIntent:'a'.repeat(64),deadline:Date.now()+30000,signal:new AbortController().signal,isActive:async()=>true,
  }),command)
  async function finish({jobId}, expected) {
    const deadline = Date.now()+30000
    while (Date.now()<deadline) {
      const job = await execute({action:'job',jobId,operation:'status'})
      if (!['starting','running','saving','loading'].includes(job.status)) {
        assert.equal(job.status,expected,job.failure)
        return job
      }
      await page.waitForTimeout(50)
    }
    throw new Error('Caption fixture did not finish')
  }

  for (const kind of ['move','trim']) {
    const binding = {...scope,sessionId:scope.sessionId+'-'+kind}
    requests.length = 0
    let confirmations = 0, stop
    async function reopen() {
      if (stop) confirmations += await stop()
      await open(binding)
      stop = await watchCaptionConfirmations(frame)
      await attach(frame)
    }
    await reopen()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),tools.getByRole('button',{name:'导入素材'}).click()])
    await chooser.setFiles(file)
    await editor.locator('.dsh-tools[aria-busy="false"]').waitFor({timeout:30000})
    await tools.getByText('未保存').waitFor()
    await tools.getByRole('button',{name:'保存草稿'}).click()
    await tools.getByText(/已保存/).waitFor()
    const initial = await read()
    assert.equal(initial.media.length,1)
    const mediaId = initial.media[0].id
    const lead = await execute({action:'insert',mediaId,duration:5,expectedRevision:initial.revision})
    const target = await execute({action:'insert',mediaId,duration:60,expectedRevision:lead.revision})
    const clipId = target.clipId
    const operate = async (operation,params={}) => execute({action:'operate',operation,params,expectedRevision:(await read()).revision})
    const start = async () => authorized({action:'caption_start',clipId,language:'en',expectedRevision:(await read()).revision})
    const revisions = []
    async function state(edited,captioned) {
      const draft = await read()
      const clips = draft.tracks.flatMap(t=>t.clips).sort((a,b)=>a.startTime-b.startTime)
      const position = edited && kind==='move' ? 3 : 5
      const offset = edited && kind==='trim' ? 2 : 0
      assert.equal(draft.duration,edited ? 63 : 65)
      assert.deepEqual(clips.map(c=>[c.id,c.startTime,c.inPoint,c.outPoint]),[
        [lead.clipId,0,0,position],[clipId,position,offset,60],
      ])
      const items = await execute({action:'inspect',operation:'items'})
      const cues = items.entries.filter(c=>c.caption).sort((a,b)=>a.startTime-b.startTime)
      assert.ok(cues.every(c=>c.sourceClipId===clipId))
      const intervals = cues.map(c=>[c.startTime,c.startTime+c.duration])
      assert.deepEqual(intervals,captioned ? [[8,10],[28,30],[48,50]] : [])
      assert.equal(draft.revision,target.revision+revisions.length)
      revisions.push(draft.revision)
      return intervals
    }

    const first = await finish(await start(),'failed')
    assert.equal(first.failure,'caption-http-500')
    assert.equal(first.checkpoint,true)
    const interrupted = requests.slice()
    assert.deepEqual(interrupted,[[0,20],[20,40]])
    await reopen()
    await state(false,false)
    assert.deepEqual(await checkpoint(frame,binding,clipId),[0,20,1])
    const paused = await execute({action:'job',operation:'status',jobId:first.jobId})
    assert.equal(paused.status,'paused')
    const move = kind==='move'
    await operate('clip.rippleTrim',{clipId:move ? lead.clipId : clipId,edge:move ? 'end' : 'start',seconds:2})
    await reopen()
    await state(true,false)
    assert.deepEqual(requests,interrupted)
    // Reuse only for an unchanged source. A newly requested trim must start
    // from the new source in-point, even though the clip ID stayed the same.
    const next = move ? await authorized({action:'job',operation:'resume',jobId:first.jobId}) : await start()
    const saved = await finish(next,'completed')
    assert.equal(saved.savedRevision,target.revision+2)
    assert.equal(saved.captionCount,3)
    const resumed = requests.slice(interrupted.length)
    assert.deepEqual(resumed,move ? [[20,40],[40,60]] : [[2,22],[22,42],[42,60]])
    assert.equal(await checkpoint(frame,binding,clipId),null)
    await reopen()
    const intervals = await state(true,true)
    for (const [operation,edited,captioned] of [
      ['undo',true,false],['undo',false,false],['redo',true,false],['redo',true,true],
    ]) {
      await operate(operation)
      await reopen()
      await state(edited,captioned)
    }
    confirmations += await stop()
    assert.equal(confirmations,0)
    assert.deepEqual(requests,[...interrupted,...resumed])
    report.cases.push({kind,interrupted,resumed,checkpoint:20,confirmations,intervals,revisions,
      pcmMatched:true,noRetransmit:true})
    console.log('PASS ripple-resume',kind,revisions)
    save()
  }
  report.passed = true
  save()
})
