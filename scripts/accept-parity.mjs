// npm run check:parity first verifies the source fingerprints and operation tests.
// Never infer a manual comparison from an event binding or an operation name.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { describe, digest, inspectArchive } from './harness-package.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const result = name => resolve(root,process.env.OPENREEL_PACKAGE_RESULTS || 'output/acceptance',name)
const read = path => JSON.parse(readFileSync(result(path),'utf8'))
const proof=read('package-proof.json')
assert.ok(proof.file,'Incomplete package run')
const archive=inspectArchive(resolve(root, proof.file))
assert.equal(proof.hash,archive.hash)
assert.equal(proof.tree,archive.tree)
assert.equal(proof.tree,describe(resolve(root,'dist')).tree,'Package is stale')
assert.equal(proof.client,digest(readFileSync(resolve(root,'dist/client.js'))))
const {summary,entries} = read('operations/evidence.json')
assert.equal(summary.ok,true)
const rows = new Map(entries.map(entry => [entry.name, { ...entry, direct:[], checked:[] }]))
assert.equal(rows.size,entries.length)
function include(keys,evidence,direct=true) {
  for(const key of keys.split(' ')){
    const item = rows.get(key)
    assert.ok(item, 'Unregistered operation '+key)
    item[direct?'direct':'checked'].push(evidence)
  }
}
for(const entry of entries){
  assert.equal(entry.result,'passed',entry.name)
  if(entry.comparison==='direct'){
    const method=entry.ui.every(test=>test.test.includes('[handler]'))?'编辑器处理函数':'React 控件或键盘'
    include(entry.name,method)
  }
}
// Do not combine partial reruns of different package versions.
const mcp = read('final/mcp/results.json')
assert.equal(mcp.archive, proof.hash)
assert.equal(mcp.tree, proof.tree)
assert.equal(mcp.host, digest(readFileSync(resolve(root,'dist/host.js'))))
assert.equal(mcp.client, proof.client)
assert.deepEqual([mcp.status, mcp.model, mcp.service], ['passed','loopback','loopback'])
const managed = entries.filter(entry => entry.name.startsWith('mcp.')).map(entry => entry.name).sort()
assert.deepEqual(managed, ['add','cancel','close','edit','enable','exit','list','open','permission','refresh','remove','test']
  .map(name => 'mcp.' + name))
for (const run of [mcp.manual, mcp.agent]) {
  assert.deepEqual(run.operations, managed)
  assert.deepEqual(run.calls, [['ore_find','ocean'],['ore_render','sunset']])
  const stages = run.stages
  assert.deepEqual([stages.name, stages.cancelled, stages.added.enabled, stages.initial.enabled, stages.disabled.enabled,
    stages.removed, stages.exited], ['ExpertStock',true,false,true,false,true,true])
  assert.deepEqual(stages.lifecycle, ['paused','resumed','other-session','returned','closed','reopened','restarted','reauthorized'])
  assert.deepEqual(stages.initial.permissions, [['ore_blocked','ask'],['ore_find','ask'],['ore_render','ask']])
  assert.deepEqual(stages.configured.permissions, [['ore_blocked','deny'],['ore_find','auto'],['ore_render','ask']])
  assert.deepEqual(stages.refreshed.permissions, [['ore_blocked','deny'],['ore_find','ask'],['ore_render','ask']])
  assert.deepEqual(stages.stdio, { count:1, ephemeral:true })
  assert.ok(run.observations.some(step => step.visible && step.operation === 'call'))
  assert.ok(run.observations.some(step => !step.visible && step.operation === 'call'))
}
assert.deepEqual(mcp.manual.stages, mcp.agent.stages)
for (const mode of ['manual','agent']) for (const name of ['permissions','approval']) {
  assert.ok(existsSync(result('final/mcp/' + mode + '-' + name + '.png')))
}
include(managed.join(' '), '隔离 DSH 聊天与 Chrome 控件，脚本模型和本地 MCP')
include('inspect operate', 'DSH MCP 授权、取消、停用与实际收包', false)
const inspector = read('final/inspector/results.json')
assert.equal(inspector.client,proof.client)
assert.deepEqual(inspector.failures,[])
const cases = new Map(inspector.reports.map(item=>[item.name,item]))
assert.ok(cases.size>=38,'Incomplete inspector tests')
assert.equal(cases.size,inspector.passed)
const pixels=[]
// The acceptance fixture fixes the Chrome viewport at 1500 x 900. Keep
// selection handles in this crop. They can differ even when the MP4 matches.
const crop={left:537,top:126,width:574,height:323}
function preview(path) {
  const data=execFileSync('ffmpeg',['-v','error','-i',result(path),'-vf',
    'format=rgb24,crop=574:323:537:126','-f','rawvideo','-pix_fmt','rgb24','-'])
  assert.equal(data.length,crop.width*crop.height*3)
  return data
}
for(const item of cases.values()){
  assert.deepEqual(item.ui,item.agent,item.name)
  assert.notDeepEqual(item.ui,item.before,item.name)
  assert.deepEqual(item.uiUndo,item.before,item.name)
  assert.deepEqual(item.uiUndo,item.agentUndo,item.name)
  assert.deepEqual(item.revisions,[0,1,2,3,4].map(i=>item.revisions[0]+i))
  for(const source of ['ui','agent'])assert.ok(existsSync(result('final/inspector/'+item.name+'-'+source+'.png')),item.name)
  const prefix='final/inspector/'+item.name+'-'
  const ui=preview(prefix+'ui.png'),agent=preview(prefix+'agent.png')
  let differences=0,left=Infinity,top=Infinity,right=-1,bottom=-1
  for(let i=0;i<ui.length;i+=3){
    if(ui[i]===agent[i]&&ui[i+1]===agent[i+1]&&ui[i+2]===agent[i+2])continue
    differences++
    const x=crop.left+(i/3)%crop.width,y=crop.top+Math.floor(i/3/crop.width)
    left=Math.min(left,x);right=Math.max(right,x)
    top=Math.min(top,y);bottom=Math.max(bottom,y)
  }
  pixels.push({name:item.name,operation:item.operation,differences,...(differences&&{left,top,right,bottom})})
  include(item.operation,'Chrome '+item.name)
}
const comparison={crop,cases:pixels.length,exact:pixels.filter(p=>!p.differences).length,items:pixels}
writeFileSync(result('final/inspector/comparison.json'),JSON.stringify(comparison,null,2)+'\n')
console.log('Preview pixel matches',comparison.exact,'/',comparison.cases)
assert.equal(comparison.exact,comparison.cases,'A manual and Agent preview differ')
const scenarios=read('final/timeline/timeline.json')
assert.ok(scenarios.length>=13)
for(const row of scenarios)assert.equal(row.status,'passed',row.name)
const evidence = {
  'timeline-views':'timeline.maximize timeline.zoom timeline.snap timeline.trackHeight timeline.scroll',
  'preview-controls':'preview.grid preview.margins preview.snap preview.mute preview.quality preview.zoom',
  'preview-transport':'preview.play preview.pause preview.seek',
  'context-duplicate-selection':'clip.duplicate selection.set',
  'context-split-history':'split undo redo',
  'drag-trim-gap':'move clip.closeGap trim',
  'ripple-trim':'clip.rippleTrim',
  'media-drop':'insert',
  'reviewed-removal':'delete ripple_delete',
  'track-lock':'track.lock track.hide track.rename',
  'canvas-handles':'clip.transform',
  'audio-waveform':'audio.separate track.mute track.solo'
}
for(const [test,names] of Object.entries(evidence)){
  assert.ok(scenarios.find(item=>item.name===test&&Object.keys(item.evidence).length),test)
  include(names,'Chrome '+test)
}
const linkedSplit=scenarios.find(item=>item.name==='ripple-trim').evidence['linked-split']
assert.deepEqual(linkedSplit.manual,[[1,5.5,0.5],[1,6.5,0.5],[2,7,1],[3,11,2]])
assert.deepEqual(linkedSplit.agent,linkedSplit.manual)
include('split','Chrome 分割跨界字幕，重开及撤销')
const ripple=scenarios.find(item=>item.name==='ripple-trim').evidence['clip.rippleTrim']
assert.equal(ripple.client,proof.client)
assert.deepEqual(ripple.manual,ripple.agent)
assert.equal(ripple.original.duration,15)
assert.equal(ripple.manual.duration,13)
assert.deepEqual(ripple.manual.video.map(v=>[v.startTime,v.duration,v.inPoint,v.outPoint,v.volume]),
  [[0,5,0,5,1],[5,3,5,8,0.63],[8,5,8,13,1]])
assert.deepEqual(ripple.manual.captions.map(c=>[c.startTime,c.duration]),[[5,1],[9,2]])
assert.deepEqual([ripple.cancelled,ripple.reopenedUndo,ripple.reopenedRedo,ripple.frames],[true,true,true,390])
assert.deepEqual(preview('final/timeline/ripple-manual.png'),preview('final/timeline/ripple-agent.png'),
  'Ripple trim previews differ at 8.2 seconds')
const preserved=read('final/ripple-transitions/results.json')
assert.equal(preserved.client,proof.client)
assert.deepEqual([preserved.passed,preserved.cancelled,preserved.rejected,preserved.undo,preserved.redo,preserved.frames],
  [true,true,true,true,true,390])
const [a,b,c]=preserved.original.clips.map(clip=>clip[0])
assert.equal(new Set([a,b,c]).size,3)
assert.equal(preserved.original.duration,15)
assert.deepEqual(preserved.original.clips,[[a,0,0,5],[b,5,0,5],[c,10,0,5]])
const effects=preserved.original.transitions
assert.equal(new Set(effects.map(t=>t.id)).size,2)
assert.deepEqual(effects.map(t=>[t.clipAId,t.clipBId,t.type,t.duration,t.params]),[
  [a,b,'crossfade',0.5,{curve:'linear',audioFade:true}],[b,c,'blur',0.4,{intensity:1.25,audioFade:true}]
])
assert.deepEqual(preserved.manual,{duration:13,clips:[[a,0,0,5],[b,5,2,5],[c,8,0,5]],
  captions:[[b,5,1],[c,9,2]],transitions:effects})
assert.deepEqual(preserved.agent,preserved.manual)
assert.deepEqual(preserved.preview.original.map(p=>[p.time,p.kind]),[[5,'crossfade'],[10,'blur']])
assert.deepEqual(preserved.preview.manual.map(p=>[p.time,p.kind]),
  [[4.6,'red'],[5,'crossfade'],[5.4,'green'],[10,'blue'],[7.6,'green'],[8,'blur'],[8.4,'blue']])
for(const sample of preserved.preview.manual)assert.match(sample.hash,/^[a-f0-9]{64}$/)
assert.deepEqual(preserved.preview.agent,preserved.preview.manual)
assert.deepEqual(preserved.movies.manual.audioFades,[5,8])
assert.deepEqual(preserved.movies.agent,preserved.movies.manual)
include('clip.rippleTrim','Chrome 保留交叉淡化和模糊叠化，重开及导出')
const tail=read('final/ripple-tail/results.json')
assert.equal(tail.client,proof.client)
assert.deepEqual([tail.passed,tail.cancelled,tail.rejected,tail.undo,tail.redo,tail.frames],[true,true,true,true,true,390])
assert.ok(tail.fixture.frame89[1]>230 && tail.fixture.frame90[0]>230)
const [first,middle,last]=tail.original.clips.map(clip=>clip[0])
assert.deepEqual(tail.original.transitions.map(t=>[t.clipAId,t.clipBId,t.type,t.duration]),
  [[first,middle,'crossfade',0.5],[middle,last,'blur',0.4]])
assert.deepEqual(tail.manual,{duration:13,clips:[[first,0,0,5],[middle,5,0,3],[last,8,0,5]],
  captions:[[middle,5.25,0.75],[middle,6.5,1.5],[last,9,2]],transitions:tail.original.transitions})
assert.deepEqual(tail.agent,tail.manual)
assert.deepEqual(tail.preview.agent,tail.preview.manual)
assert.deepEqual(tail.preview.manual.map(p=>[p.time,p.kind]),preserved.preview.manual.map(p=>[p.time,p.kind]))
assert.deepEqual(tail.movies.agent,tail.movies.manual)
assert.deepEqual(tail.movies.manual.audioFades,[5,8])
for(const source of ['manual','agent']){
  assert.deepEqual(tail.playback[source].map(trace=>trace.start),[7.55,8.01])
  for(const {frames} of tail.playback[source]){
    assert.ok(frames.every(({rgb:[red,green]})=>red<12 && red<=green+2))
    assert.ok(frames.slice(1).some(({rgb:[,green,blue]})=>green>7 && blue>137))
    assert.ok(frames.at(-1).rgb[2]>=253)
  }
}
include('clip.rippleTrim','Chrome 裁尾后连续播放、转场内起播和导出')
include('transition.add preview.play preview.rate','Chrome 双转场裁剪后检查画面和音频',false)
const loop=scenarios.find(item=>item.name==='timeline-loop')?.evidence
assert.ok(loop.samples.length>1 && loop.manualSamples.length>1)
for(const key of ['timeline.loop','timeline.thumbnails','timeline.autoScroll','timeline.waveforms']){
  const pair=scenarios.find(item=>item.evidence[key])?.evidence[key]
  assert.ok(pair?.manual && pair.agent,key)
  assert.deepEqual(pair.manual,pair.agent,key)
  include(key,'Chrome 时间线设置')
}
include('preview.rate preview.stop','Chrome timeline',false)
const render=read('final/render/results.json')
assert.ok(render.added>=160&&render.longest>=70&&render.meanChannelDifference<0.5)
// Compare complete decoded streams. Encoders may write different metadata
// into otherwise identical movies.
function movie(path,seconds){
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries',
    'stream=codec_type,nb_frames,duration:format=duration','-of','json',result(path)]))
  assert.equal(info.streams.length,2)
  assert.equal(Number(info.format.duration),seconds,path)
  for(const stream of info.streams)assert.equal(Number(stream.duration),seconds,path)
  assert.equal(Number(info.streams.find(s=>s.codec_type==='video').nb_frames),seconds*30,path)
  const hashes=execFileSync('ffmpeg',['-v','error','-i',result(path),'-map','0:v:0','-map','0:a:0',
    '-c:v','rawvideo','-c:a','pcm_s24le','-f','streamhash','-'],{encoding:'utf8'}).trim().split('\n')
  assert.equal(hashes.length,2)
  return {frames:seconds*30,seconds,hashes}
}
const decoded={}
for (const [manual,agent,seconds] of [['export/export.mp4','export/agent-mp4.mp4',7],
  ['final/timeline/ripple-manual.mp4','final/timeline/ripple-agent.mp4',13],
  ['final/ripple-transitions/manual.mp4','final/ripple-transitions/agent.mp4',13],
  ['final/ripple-tail/manual.mp4','final/ripple-tail/agent.mp4',13],
  ['final/render/manual.mp4','final/render/agent.mp4',3]]){
  decoded[manual]=movie(manual,seconds)
  decoded[agent]=movie(agent,seconds)
  assert.deepEqual(decoded[manual],decoded[agent],agent)
}
for(const [name,report] of [['ripple-transitions',preserved],['ripple-tail',tail]]){
  for(const source of ['manual','agent']){
    assert.deepEqual(decoded['final/'+name+'/'+source+'.mp4'].hashes,report.movies[source].hashes)
  }
}
writeFileSync(result('decoded-streams.json'),JSON.stringify(decoded,null,2)+'\n')
console.log('Decoded video and PCM matched for 210, 390, 390, 390 and 90 frames')
// Comparing the two exports alone would miss captions omitted on both paths.
// In the solid red, green and blue fixture only subtitle glyphs have high luma.
const frameSize=480*270
for(const kind of ['manual','agent']){
  const moviePath=result('final/timeline/ripple-'+kind+'.mp4')
  const luma=execFileSync('ffmpeg',['-v','error','-i',moviePath,'-an','-pix_fmt','gray','-f','rawvideo','-'],
    {maxBuffer:frameSize*391})
  assert.equal(luma.length,frameSize*390)
  for(let frame=0;frame<390;frame++){
    let white=0
    for(let i=frame*frameSize;i<(frame+1)*frameSize;i++)if(luma[i]>175)white++
    const caption=(frame>=150&&frame<180)||(frame>=270&&frame<330)
    assert.ok(caption?white>200:white===0,kind+' unexpected subtitle pixels at frame '+frame)
  }
}
console.log('Ripple preview matched and caption visibility verified on every frame of both exports')
const resume=read('final/ripple-resume/results.json')
assert.equal(resume.client,proof.client)
assert.ok(resume.simulated && resume.passed)
assert.deepEqual(resume.cases.map(row=>row.kind),['move','trim'])
for (const row of resume.cases){
  assert.ok(row.pcmMatched && row.noRetransmit)
  assert.deepEqual([row.checkpoint,row.confirmations],[20,0])
  assert.deepEqual(row.interrupted,[[0,20],[20,40]])
  assert.deepEqual(row.resumed,row.kind==='move'?[[20,40],[40,60]]:[[2,22],[22,42],[42,60]])
  assert.deepEqual(row.intervals,[[8,10],[28,30],[48,50]])
  assert.deepEqual(row.revisions,[3,4,5,6,7,8,9])
}
include('clip.rippleTrim caption_start job undo redo','Chrome 60 秒断点、分阶段撤销和重做，模拟识别',false)
// The same import offset can affect both the manual and Agent exports.
// Compare each against independent source decodes, including normal AAC files.
const sync=read('final/audio-sync/results.json')
assert.equal(sync.client,proof.client)
assert.equal(sync.passed,true)
for(const [name,frames,clips] of [['extended',1206,3],['normal',150,2]]){
  const sample=sync.cases.find(item=>item.name===name)
  assert.equal(sample.videoFrames,frames)
  assert.ok(Math.abs(sample.audioSeconds-sample.duration)<0.00005)
  assert.equal(sample.measurements.length,clips*2)
  assert.equal(sample.tails.length,clips)
  for(let i=1;i<=clips;i++){
    const windows=sample.measurements.filter(row=>row.clip===i)
    assert.equal(windows.length,2)
    assert.ok(windows[0].at < windows[1].at)
    const tail=sample.tails.find(row=>row.clip===i)
    assert.ok(tail)
    for(const row of [...windows,tail])for(const stream of [row.wav,row.mp4]){
      assert.ok(stream.correlation>0.9 && Math.abs(stream.gainDb)<1 && Math.abs(stream.delayMs)<=1,
        'Audio offset or signal mismatch: '+name+' clip '+i)
    }
  }
  console.log('Source audio alignment passed',name,frames,'frames')
}
include('text.style export','Chrome + FFmpeg')
const extra=read('final/extra/results.json')
assert.ok(extra.mediaRename)
assert.equal(extra.crossSessionUndo,true)
assert.ok(extra.background.top[1]>235&&extra.background.center[1]<20)
assert.ok(extra.audio.changed&&extra.audio.identical&&extra.audio.cancel&&extra.audio.undo)
include('media.rename','素材名称、片段引用、重开后撤销及重做',false)
include('draft.background','重开后 MP4 背景和前景像素',false)
include('audio.remove','取消、删除前后 WAV 对比及撤销',false)
const dialogs=read('manual-'+proof.hash+'/results.json')
assert.equal(dialogs.archive,proof.hash)
assert.equal(dialogs.tree,proof.tree)
assert.equal(dialogs.client,proof.client)
assert.equal(dialogs.status,'passed')
for(const name of ['media.rename','draft.background','audio.remove']){
  for(const [locale,width] of [['zh-CN',390],['en',1500]]){
    const item=dialogs.checks.find(c=>c.operation===name && c.locale===locale && c.viewport.width===width)
    assert.ok(item?.cancel && item.manualUndo && item.reload && item.agentUndo,name)
    assert.deepEqual(item.manual,item.agent,name)
    assert.notDeepEqual(item.manual,item.initial,name)
    assert.ok(Object.values(item.controls).length>0 && Object.values(item.controls).every(r=>r.inside),name)
  }
  include(name,'Chrome 390px 中文及 1500px 英文')
}
const browserLog = path => readFileSync(result(path),'utf8')
// Independent DSH runtime tests use source modules. Keep this check separate
// from the packaged Chrome comparison above.
const transport = browserLog('ore-mcp-transport.log')
assert.match(transport, /^# pass (?:[4-9]|[1-9]\d+)$/m)
for (const field of ['fail','cancelled','skipped','todo']) assert.match(transport, new RegExp('^# ' + field + ' 0$', 'm'))
assert.match(browserLog('ore-runtime.log'),/pass 1/)
assert.match(browserLog('ore-desktop.log'),/Desktop CLI passed/)
assert.match(browserLog('ore-webgl.log'),/Chrome shader tests passed/)
const upgrade = browserLog('upgrade.log')
assert.match(upgrade,/sections: 35, tabs: 8/)
assert.match(upgrade,/Old editor reopened the explicit compatibility save/)
include('workspace.section','Chrome 35 sections')
include('workspace.panel workspace.tab','Chrome layout',false)
const harness=browserLog('harness.log')
assert.match(harness,/Full OpenReel skill injected before first tool: timeline, intake, batch/)
assert.match(harness,/Chat skill, Web drop, desktop @path/)
assert.match(harness,/Batch chat drop: 2 files, 1 caption job, 0 confirmations, 4 saved cues, 1 undo and 1 redo passed/)
assert.match(harness,/MP4, custom video and WAV downloads verified/)
include('inputs import_media insert caption_start job inspect operate control.click move trim undo','DSH chat + scripted model',false)
include('auto_caption','DSH caption recovery',false)
// Keep offline checks independent of personal services. The explicit live
// mode verifies already recorded results and does not send any requests.
if(process.argv.includes('--live')){
  const live=read('final/live/results.json')
  assert.equal(live.tree,proof.tree)
  assert.ok(live.passed && live.credentialTimestampUnchanged)
  assert.equal(live.events.find(r=>r.name==='quality')?.edits,0)
  for(const name of ['real-auto-save','reopened','restored'])assert.ok(live.events.some(r=>r.name===name),name)
  const single=live.events.find(r=>r.name==='real-auto-save')
  assert.deepEqual([single.cues,single.confirmations],[3,0])
  for(const [path,count] of [['live-batch',2],['live-three',3]]){
    const multi=read('final/'+path+'/results.json')
    assert.equal(multi.tree,proof.tree)
    assert.ok(multi.passed && multi.credentialTimestampUnchanged)
    assert.equal(multi.events.find(r=>r.name==='empty-chat-drop').files,count)
    for(const name of ['reopened','restored'])assert.ok(multi.events.some(r=>r.name===name),name)
    const saved=multi.events.find(r=>r.name==='real-auto-batch')
    assert.deepEqual([saved.revision,saved.media,saved.clips,saved.cues,saved.counts,saved.edits,saved.confirmations],
      [2*count+1,count,count,3*count,Array(count).fill(3),Array(count).fill(0),0])
    const undone=multi.events.find(r=>r.name==='batch-undo')
    assert.deepEqual([undone.revision,undone.media,undone.clips,undone.cues],[2*count+2,count,count,0])
    if(count===3){
      const restored=multi.events.find(r=>r.name==='ripple-restored')
      assert.deepEqual([restored.revision,restored.trimmed,restored.shifted],[10,2,2])
      include('clip.rippleTrim','DSH Web 三段聊天裁剪、重开及撤销',false)
      const kept=multi.events.find(r=>r.name==='transition-ripple-restored')
      assert.deepEqual([kept.revision,kept.trimmed,kept.shifted,kept.transitions],[14,2,2,2])
      include('clip.rippleTrim','DSH Web 双转场裁尾、重开及撤销',false)
    }
  }
  for(const [revision,media,clips,cues] of [[1,1,0,0],[2,1,1,0],[3,1,1,3],[4,1,1,3],[5,1,1,3]]){
    assert.ok(live.events.some(r=>r.revision===revision && r.media===media && r.clips===clips && r.cues===cues),revision+'')
  }
  include('inputs import_media insert caption_start trim undo','DSH Web 真实模型及内网字幕',false)
  const desktop=read('final/desktop-live/results.json')
  assert.equal(desktop.tree,proof.tree)
  assert.deepEqual(desktop.skillChecks,['intake'])
  assert.ok(desktop.passed && desktop.credentialTimestampUnchanged && desktop.review === false && desktop.confirmations === 0 && desktop.upload)
  assert.ok(desktop.drop && desktop.plugin && desktop.linked && desktop.libraryThumbnail)
  assert.deepEqual([desktop.beforeSave.revision,desktop.beforeSave.media,desktop.beforeSave.clips,
    desktop.beforeSave.captions.length,desktop.savedRevision,desktop.cues,desktop.score.edits],[2,1,1,0,3,3,0])
  include('inputs import_media insert caption_start job','DSH 桌面拖放、脚本模型及内网字幕',false)
  const speech=read('speech/results.json')
  assert.deepEqual(speech.map(row=>row.lang+'/'+row.hint).sort(),['en/auto','en/en','zh/auto','zh/zh'])
  for(const row of speech){
    assert.ok(row.ordered && row.score.matchedScript && !row.failure)
    assert.equal(row.cues,row.spans.length)
    assert.ok(row.intervals.every(([start,end])=>start>=0 && start<end && end<=row.duration))
  }
  for(const [fixture,count] of [['long-varied',32],['long',96],['long-irregular',96]]){
    let manual
    for(const automatic of [false,true]){
      const name=fixture+(automatic?'-automatic':'')
      const batch=read('final/'+name+'/results.json')
      assert.equal(batch.client,proof.client,name)
      assert.equal(batch.irregular,fixture==='long-irregular',name)
      assert.ok(batch.verified && batch.undo && batch.reopenedRedo && batch.status==='completed',name)
      assert.deepEqual([batch.baseline,batch.automatic,batch.confirmations],[false,automatic,automatic?0:1],name)
      assert.deepEqual([batch.expected,batch.midpoints,batch.saved,batch.preview],[count,count,count,automatic?undefined:count],name)
      assert.equal(batch.serviceCoverage.midpoints,count,name)
      assert.deepEqual(batch.pluginMissed,[],name)
      const full={midpoints:count,missed:[],duplicate:0,spanning:0,unmatched:0}
      assert.deepEqual(batch.timelineCoverage,full,name)
      assert.deepEqual(batch.previewCoverage,automatic?undefined:full,name)
      assert.ok(Number.isFinite(batch.words.charErrorRate) && Number.isFinite(batch.worstLineError),name)
      // Two outer checkpoints still share exactly two seconds. Requests
      // within each checkpoint must form a contiguous, lossless partition.
      const {batches,uploads}=batch
      assert.equal(batches.length,2)
      assert.deepEqual([batches[0].start,batches[0].end-batches[1].start,batches[1].end],[0,2,320],name)
      let n=0
      for(const [i,{start,end}] of batches.entries()){
        assert.ok(end>start && end-start<=300,name)
        let cursor=start
        while(uploads[n]?.batch===i+1){
          const u=uploads[n++]
          assert.ok(u.pcmMatched && u.intranetOnly===automatic && u.duration>0 && Math.abs(u.start-cursor)<1e-8,name)
          assert.match(u.fixtureSha256,/^[a-f0-9]{64}$/)
          assert.equal(u.relative.length,u.cues)
          assert.ok(u.relative.every(([a,b])=>0<=a && a<b && b<=u.duration),name)
          assert.deepEqual(u.absolute,u.relative.map(([a,b])=>[u.start+a,u.start+b]))
          cursor+=u.duration
        }
        if(i===0 && fixture!=='long-varied') assert.ok(n>1,'Repeated dialogue must use short requests')
        assert.ok(Math.abs(cursor-end)<1e-8,name)
      }
      assert.equal(n,uploads.length)
      if(batch.irregular) assert.ok(uploads.some(u=>u.batch===1 && u.start%20!==0),name)
      const inputs=uploads.map(u=>u.fixtureSha256)
      if(automatic) assert.deepEqual(inputs,manual,'Different manual and automatic input for '+fixture)
      else manual=inputs
    }
  }
  console.log('Live Web, Desktop and 320-second caption checks passed')
}
const kinds = ['operation','action']
const report={archive:proof.hash}
const table=[['kind','name','mode','execution','independent_UI_comparison','other_browser_checks','test_file','verified']]
for(const kind of kinds){
  const items=[...rows.values()].filter(r=>r.kind===kind)
  const missing=items.filter(r=>!r.direct.length).map(r=>r.name)
  report[kind]={executed:items.length,compared:items.length-missing.length,missing}
  if(kind==='operation'){
    report[kind].handlerOnly=items.filter(item=>item.direct.length===1&&item.direct[0]==='编辑器处理函数').map(item=>item.name)
    report[kind].controls=report[kind].compared-report[kind].handlerOnly.length
  }
  for(const entry of items) table.push([kind,entry.name,entry.mode,entry.result,
    entry.direct.join(' | ')||'无独立手动对照',entry.checked.join(' | '),
    [...new Set([entry.owner,...entry.ui.map(item=>item.file.split('/').pop())])].join(' | '),entry.verified])
}
const serialized=table.map(row=>row.map(cell=>cell.replace(/[\r\n\t]/g,' ')).join('\t')).join('\n')+'\n'
writeFileSync(result('parity.tsv'),serialized)
writeFileSync(result('parity.json'),JSON.stringify(report,null,2)+'\n')
for(const kind of kinds){
  const {executed,compared,missing}=report[kind]
  console.log(kind, {executed,compared,missing:missing.length})
  if (missing.length)console.log('No independent comparison recorded for '+missing.join(', '))
}
// Only the protocol's four read/dispatch primitives have no direct UI.
assert.deepEqual(report.operation.missing,[],'Missing independent comparisons')
assert.deepEqual(report.action.missing.filter(name=>!['inputs','read','inspect','operate'].includes(name)),[])
