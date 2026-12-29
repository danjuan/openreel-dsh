// Opt-in, isolated DSH web profile with the existing desktop model route.
// Only test-generated media and the prompts below can be used here.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { service, synthesize, render, quality, prompts } from './accept-speech.mjs'
import { connectHarness } from './harness-ui.mjs'
import { dropVideos, watchCaptionConfirmations } from './chat-workflow.mjs'
import { describe } from '../scripts/harness-package.mjs'

if (!process.argv.includes('--live')) throw new Error('Use --live only to test with the configured model and intranet service.')
const three=process.argv.includes('--three')
const batch=three||process.argv.includes('--batch')
const root = resolve(process.env.DSH_RUNTIME_ROOT)
const cli = join(root,'node_modules/@deepseek-ai/dsh/lib/bin.js')
const hostRequire = createRequire(join(root,'package.json'))
const yaml = hostRequire('yaml')
const real = join(homedir(),'.dsh')
const credentials = join(real,'.credentials.yaml')
const before=statSync(credentials).mtimeMs
const desktop = yaml.parse(readFileSync(join(real,'profiles/desktop/cordis.patch.yml'),'utf8'))
const selected = desktop.find(x=>x.id==='agent-default-model').config
const {provider,model}=selected
const route=desktop.find(x=>x.id==='llm-pi-ai').config.providers[provider]
const url=new URL(route.baseURL)
assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname) && route.apiKeyEnv && !url.username && !url.password && !url.search)
assert.ok(route.models.some(m=>m.id===model))
const endpoint=service()
const dir=resolve(process.env.OPENREEL_ACCEPT_DIR || 'output/acceptance',three?'live-three':batch?'live-batch':'live')
mkdirSync(dir,{ recursive:true })
const home=realpathSync(mkdtempSync(join(tmpdir(),'openreel-live-')))
const cwd=join(home,'sample')
mkdirSync(cwd)
const env={HOME:home,DSH_HOME:join(home,'dsh'),PATH:process.env.PATH,LANG:'zh_CN.UTF-8'}
const events=[]
const errors=[]
const run=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd,env,stdio:'pipe'})
let browser,server,active,phase='setup'
const fixture='测试 视频.mp4'
const names=[fixture,'第二段 视频.mp4','第三段 视频.mp4'].slice(0,three?3:batch?2:1)
const references=[prompts.zh,[...prompts.zh].reverse(),[prompts.zh[1],prompts.zh[2],prompts.zh[0]]]
const evidence={provider,model,events,passed:false}
function record(name,values={}){
  phase=name
  events.push({name,...values})
  console.log(name,values)
  writeFileSync(join(dir,'results.json'),JSON.stringify(evidence,null,2)+'\n')
}
async function state(frame,sourceName=fixture){
  return frame.evaluate(async (iframe,name)=>{
    const w=iframe.contentWindow
    const wait=r=>new Promise((ok,bad)=>{ r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error) })
    const db=await wait(w.indexedDB.open('openreel.dsh'))
    try{
      const store=db.transaction('projects').objectStore('projects')
      const key=(await wait(store.getAllKeys())).find(k=>Array.isArray(k)&&k.length===2)
      if(!key)return {revision:0,media:0,clips:0,captions:[]}
      const {project,revision}=await wait(store.get(key))
      const library=project.mediaLibrary.items
      const media=library.filter(m=>m.name===name)
      const clips=project.timeline.tracks.flatMap(t=>t.clips).filter(c=>c.mediaId===media[0]?.id)
      const captions=project.textClips.filter(t=>clips[0] && t.metadata?.captionSourceClipId===clips[0].id)
      const clip=clips[0]
      return {revision,media:media.length,clips:clips.length,total:library.length,start:clip?.startTime,
        totalCues:project.textClips.length,totalClips:project.timeline.tracks.flatMap(t=>t.clips).length,
        offset:clip?.inPoint,length:clip?.duration,clipId:clip?.id,
        captions:captions.map(c=>({text:c.text,start:c.startTime,duration:c.duration}))}
    }finally{db.close()}
  },sourceName)
}
async function saveEvidenceShot(name) {
  if (await active?.frame.count()) await active.frame.screenshot({path:join(dir,name+'.png'),timeout:4500,
    mask:[active.editor.locator('.dsh-captions p, .dsh-captions input[type="url"]')]})
}
async function send(text) {
  const {page,composer}=active
  await composer.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' '+text)
  await page.keyboard.press('Enter')
}
async function waitFor(name,test,ms=160000) {
  const until=Date.now()+ms
  let prev=-1
  while(Date.now()<until){
    const draft=await state(active.frame)
    if(draft.revision!==prev){
      prev=draft.revision
      record(name,{revision:prev,media:draft.media,clips:draft.clips,cues:draft.captions.length,offset:draft.offset,length:draft.length})
    }
    if(await test(draft))return draft
    const problem=await active.page.locator('body').evaluate(el=>{
      const text=el.innerText
      return ['401 Unauthorized','403 Forbidden','429 Too Many Requests','Model not found','API key is missing',
        'ECONNREFUSED','MISSING_CREDENTIAL','无可用模型','授权失败','请求失败','模型不可用'].find(word=>text.includes(word))
    })
    if(problem)throw new Error('Harness '+problem)
    await delay(500)
  }
  throw new Error('Timeout waiting for '+name)
}
async function verifySingle(reopen) {
  const {frame,editor}=active
  const confirmations=await watchCaptionConfirmations(frame)
  await send('给这个视频加字幕')
  const added=await waitFor('chat-to-timeline',d=>d.clips===1)
  assert.deepEqual([added.revision,added.total,added.captions.length],[2,1,0])
  const start=Date.now()
  await editor.getByTestId('timeline-tracks-scroll').getByText(fixture).first().waitFor()
  await saveEvidenceShot('01-inserted')
  const saved=await waitFor('saved',d=>d.captions.length>0)
  assert.deepEqual([saved.revision,saved.total,saved.media,saved.clips,saved.captions.length],[3,1,1,1,3])
  assert.equal(saved.clipId,added.clipId)
  await editor.locator('[data-pi-draft-revision="3"][data-pi-draft-dirty="false"]').waitFor()
  const count=await confirmations()
  record('real-auto-save',{cues:saved.captions.length,confirmations:count,ms:Date.now()-start})
  assert.equal(count,0)
  const text=saved.captions.map(c=>c.text).join('')
  const score=quality('zh',text)
  record('quality',{...score,intervals:saved.captions.map(c=>[c.start,c.duration])})
  assert.equal(score.edits,0,'Expected the fixed Mandarin sample in simplified Chinese')
  await saveEvidenceShot('03-saved')
  await reopen(3)
  assert.deepEqual(await state(active.frame),saved)
  record('reopened')
  await send('把时间线上刚才加字幕的那段视频剪掉开头一秒，保留剩余部分，字幕同步跟随。')
  const trimmed=await waitFor('chat-trim',d=>d.revision>3)
  assert.equal(trimmed.offset,1)
  assert.ok(Math.abs(saved.length-trimmed.length-1)<0.05)
  assert.equal(trimmed.clipId,saved.clipId)
  assert.equal(trimmed.captions.length,saved.captions.length)
  for(const [i,c] of trimmed.captions.entries()){
    const prev=saved.captions[i]
    assert.ok(Math.abs(c.start-Math.max(0,prev.start-1))<0.05)
    assert.ok(Math.abs(c.start+c.duration-(prev.start+prev.duration-1))<0.05)
  }
  await saveEvidenceShot('04-trimmed')
  await send('撤销刚才的裁剪，恢复这段视频与字幕。')
  const undone=await waitFor('chat-undo',d=>d.revision>trimmed.revision)
  assert.deepEqual(undone,{...saved,revision:5})
}
async function verifyBatch(reopen) {
  const {frame,editor}=active
  const confirmations=await watchCaptionConfirmations(frame)
  const states=()=>Promise.all(names.map(name=>state(active.frame,name)))
  // The shorter prompt intentionally doesn't enumerate the attachments.
  await send(three?'添加字幕':'给这两个视频都加字幕')
  const placed=2*names.length, committed=placed+1
  const inserted=await waitFor('chat-to-timeline',d=>d.revision>=placed)
  assert.deepEqual([inserted.revision,inserted.total,inserted.totalClips,inserted.totalCues],[placed,names.length,names.length,0])
  const beforeSave=await states()
  for(const clip of beforeSave)assert.deepEqual([clip.revision,clip.media,clip.clips,clip.captions.length],[placed,1,1,0])
  assert.equal(new Set(beforeSave.map(clip=>clip.clipId)).size,names.length)
  assert.ok(Math.abs(beforeSave[0].start)<0.001)
  for(let i=1;i<names.length;i++)assert.ok(Math.abs(beforeSave[i].start-beforeSave[i-1].start-beforeSave[i-1].length)<0.05)
  await saveEvidenceShot('01-inserted')
  await waitFor('saved',d=>d.revision>placed)
  await editor.locator('[data-pi-draft-revision="'+committed+'"][data-pi-draft-dirty="false"]').waitFor()
  const saved=await states()
  const count=await confirmations()
  const counts=saved.map(d=>d.captions.length)
  const edits=saved.map((d,i)=>quality('zh',d.captions.map(c=>c.text).join(''),references[i].join('')).edits)
  const summary=([draft])=>({revision:draft.revision,media:draft.total,clips:draft.totalClips,cues:draft.totalCues})
  record('real-auto-batch',{...summary(saved),counts,edits,confirmations:count})
  assert.equal(count,0)
  assert.deepEqual(counts,names.map(()=>3))
  assert.deepEqual(edits,names.map(()=>0))
  for(const [i,d] of saved.entries()){
    assert.deepEqual(d,{...beforeSave[i],revision:committed,totalCues:3*names.length,captions:d.captions})
    for(const c of d.captions)assert.ok(c.duration>0 && c.start>=d.start && c.start+c.duration<=d.start+d.length+0.001)
  }
  await saveEvidenceShot('02-batch-saved')
  await reopen(committed)
  assert.deepEqual(await states(),saved)
  record('reopened')
  await send(three?'撤销刚才整批字幕，保留三个视频。':'撤销刚才整批字幕，保留两个视频。')
  await waitFor('chat-undo',d=>d.revision>committed)
  const undone=await states()
  assert.deepEqual(undone,beforeSave.map(clip=>({...clip,revision:committed+1})))
  record('batch-undo',summary(undone))
  await saveEvidenceShot('03-batch-undone')
  if (three) {
    // Keep the batch undo above a separate assertion. The next chat turn has
    // no attachment and must edit the saved clips, not import them again.
    await reopen(committed+1)
    await send('剪掉第二段视频开头 2 秒，后面接上。第一段和第三段的内容保持不变，整个裁剪能一次撤销。')
    const revision=committed+2
    await waitFor('chat-ripple',d=>d.revision>=revision)
    const edited=await states()
    const [first,middle,last]=undone
    assert.deepEqual(edited[0],{...first,revision})
    assert.deepEqual(edited[1],{...middle,revision,offset:middle.offset+2,length:middle.length-2})
    assert.ok(Math.abs(edited[2].start-last.start+2)<1e-6)
    assert.ok(Math.abs(edited[2].start-edited[1].start-edited[1].length)<1e-6)
    assert.deepEqual(edited[2],{...last,revision,start:edited[2].start})
    await saveEvidenceShot('04-ripple')
    await reopen(revision)
    assert.deepEqual(await states(),edited)
    await send('只撤销刚才这次裁剪，恢复三段原来的位置和时长。')
    await waitFor('chat-ripple-undo',d=>d.revision>revision)
    assert.deepEqual(await states(),undone.map(clip=>({...clip,revision:revision+1})))
    record('ripple-restored',{revision:revision+1,trimmed:2,shifted:2})
    // Ask the real model to create the two transitions first. Check the
    // persisted objects, including their IDs and effect parameters, after
    // the next turn, a reload and an undo.
    const transitions=()=>active.frame.evaluate(async iframe=>{
      const wait=r=>new Promise((ok,bad)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error)})
      const db=await wait(iframe.contentWindow.indexedDB.open('openreel.dsh'))
      try {
        const store=db.transaction('projects').objectStore('projects')
        const key=(await wait(store.getAllKeys())).find(k=>Array.isArray(k)&&k.length===2)
        const {project}=await wait(store.get(key))
        return project.timeline.tracks.flatMap(t=>t.transitions)
      } finally { db.close() }
    })
    await reopen(revision+1)
    await send('只添加两个转场。第一段和第二段之间加 0.5 秒交叉淡化，第二段和第三段之间加 0.4 秒模糊叠化，保留所有片段位置和长度。')
    const withEffects=revision+3
    await waitFor('chat-transitions',d=>d.revision>=withEffects)
    assert.deepEqual(await states(),undone.map(c=>({...c,revision:withEffects})))
    const original=await transitions()
    assert.equal(new Set(original.map(t=>t.id)).size,2)
    assert.deepEqual(original.map(t=>[t.clipAId,t.clipBId,t.type,t.duration]).sort(),[
      [first.clipId,middle.clipId,'crossfade',0.5],[middle.clipId,last.clipId,'blur',0.4],
    ].sort())
    await reopen(withEffects)
    await send('把第二段结尾裁掉 2 秒，后面接上，保留原来的两个转场效果和时长。整个裁剪一次撤销。')
    const cut=withEffects+1
    await waitFor('chat-ripple-transitions',d=>d.revision>=cut)
    const shortened=await states()
    assert.deepEqual(shortened,[{...first,revision:cut},{...middle,revision:cut,length:middle.length-2},
      {...last,revision:cut,start:edited[2].start}])
    assert.deepEqual(await transitions(),original)
    await saveEvidenceShot('05-transition-trim')
    await reopen(cut)
    assert.deepEqual(await states(),shortened)
    assert.deepEqual(await transitions(),original)
    await send('撤销刚刚的裁剪，恢复原片段时长和位置，保留转场。')
    await waitFor('chat-transition-undo',d=>d.revision>cut)
    assert.deepEqual(await states(),undone.map(c=>({...c,revision:cut+1})))
    assert.deepEqual(await transitions(),original)
    record('transition-ripple-restored',{revision:cut+1,trimmed:2,shifted:2,transitions:original.length})
  }
}
try{
  const paths=names.map((name,i)=>{
    const path=join(cwd,name)
    render(synthesize('zh',references[i]).pcm,path)
    return path
  })
  run('web','--help')
  const dirToInstall=resolve(process.env.OPENREEL_PACKAGE||'dist')
  run('plugin','--profile','web','add',dirToInstall)
  evidence.tree=describe(dirToInstall).tree
  const config=join(env.DSH_HOME,'profiles/web/cordis.patch.yml')
  const patch=yaml.parse(readFileSync(config,'utf8'))||[]
  // Keep the temporary profile's own credentials provider. Never mount the
  // daily store here, including account records that can refresh on startup.
  patch.push({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{[provider]:{
      apiKeyEnv:route.apiKeyEnv,baseURL:route.baseURL,api:route.api,models:route.models.filter(m=>m.id===model)
    }}}},{id:'agent-default-model',name:'@deepseek-ai/dsh-agent-default-model',config:{provider,model}})
  writeFileSync(config,yaml.stringify(patch))
  writeFileSync(join(env.DSH_HOME,'openreel-caption-service.json'),JSON.stringify({endpoint}),{mode:0o600})
  record('isolated-profile')
  // Read only the named model ref through DSH's document parser. The child
  // gets that ref via its standard launch environment, with no credential file.
  assert.equal(route.apiKeyEnv,'CODEX_API_KEY')
  const { parseCredentialsDocument }=await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-credentials-local')))
  function launch() {
    const key=parseCredentialsDocument(readFileSync(credentials,'utf8'),credentials).refs.get(route.apiKeyEnv)
    if(!key || typeof key!=='string') throw new Error('Missing selected model credential')
    // Enforce isolation for native code and subprocesses as well. DSH's
    // workspace detection needs access(2) on the parents of its temp root.
    const profile='(version 1)(allow default)(deny file-write* (subpath '+JSON.stringify(homedir())+
      '))(deny file-read* (subpath '+JSON.stringify(real)+'))'
    return spawn('/usr/bin/sandbox-exec',['-p',profile,process.execPath,cli,'web','--host','127.0.0.1','--port','0','--no-open'],
      {cwd,env:{ ...env,[route.apiKeyEnv]:key },stdio:['ignore','pipe','pipe']})
  }
  server=launch()
  const diagnostics=new Set()
  evidence.diagnostics=[]
  const origin=await new Promise((ok,bad)=>{
    const timer=setTimeout(()=>bad(new Error('DSH startup timeout')),40000)
    server.once('exit',()=>{clearTimeout(timer);bad(new Error('DSH early exit'))})
    for(const pipe of [server.stdout,server.stderr])createInterface({input:pipe}).on('line',s=>{
      for(const word of ['ERR_ACCESS_DENIED','EACCES','EPERM','MISSING_CREDENTIAL','ECONNREFUSED','UNAVAILABLE_MODEL','Invalid config','authorization failed','HTTP 401','HTTP 403','HTTP 429','HTTP 500']){
        if(s.includes(word))diagnostics.add(word)
      }
      evidence.diagnostics=[...diagnostics]
      const link=s.match(/http:\/\/127\.0\.0\.1:\d+\S*/)?.[0]
      if(link){clearTimeout(timer);ok(new URL(link))}
    })
  })
  async function connect(){
    active=await connectHarness(origin,home,errors,b=>{browser=b})
    const start=active.page.getByRole('button',{name:'新会话',exact:true}).first()
    if(!await active.composer.isVisible() && await start.isVisible() && phase==='isolated-profile') await start.click()
    await active.composer.waitFor({timeout:30000})
  }
  await connect()
  async function reopen(revision){
    await browser.close()
    await connect()
    if(!await active.frame.count())await active.selectExpert()
    await active.editor.locator('[data-pi-draft-revision="'+revision+'"]').waitFor()
  }
  await dropVideos(active.page,paths)
  await active.selectExpert()
  assert.equal((await state(active.frame)).revision,0)
  record('empty-chat-drop',{files:names.length})
  if(batch) await verifyBatch(reopen)
  else await verifySingle(reopen)
  assert.deepEqual(errors,[])
  record('restored')
}catch(error){
  evidence.failure={phase,type:error.name,code:error.code??null,at:error.stack?.split('\n').find(s=>s.includes('/accept-live.mjs:'))?.match(/accept-live.mjs:\d+/)?.[0]}
  const body=await active?.page.locator('body').innerText({timeout:1500}).catch(()=>'')
  evidence.uiMarkers=['权限','允许一次','拒绝','API Key','错误','无法','失败','找不到','不支持','剪辑专家','openreel','生成云端字幕','素材库','新会话','确认','请求授权'].filter(t=>body?.includes(t))
  if(active && phase==='isolated-profile') {
    evidence.startButtons=await active.page.getByRole('button').allTextContents().then(list=>list.filter(s=>s.length<18 && /^[\p{Script=Han} ]+$/u.test(s))).catch(()=>[])
  }
  await saveEvidenceShot('error').catch(()=>{})
  record('failed',evidence.failure)
  process.exitCode=1
}finally{
  await browser?.close()
  if(server && server.exitCode===null && !server.signalCode){const done=once(server,'exit');server.kill('SIGTERM');await done}
  rmSync(home,{recursive:true,force:true})
  evidence.credentialTimestampUnchanged=statSync(credentials).mtimeMs===before
  evidence.passed=evidence.credentialTimestampUnchanged && !evidence.failure && phase==='restored'
  record('isolation-check',{unchanged:evidence.credentialTimestampUnchanged})
  assert.equal(evidence.passed,true)
}
