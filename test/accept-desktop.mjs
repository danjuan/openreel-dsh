// Isolated installed macOS Harness. No daily browser context, model or credentials.
import { spawn,execFileSync } from 'node:child_process'
import { mkdtempSync,mkdirSync,realpathSync,readFileSync,writeFileSync,rmSync,existsSync,statSync } from 'node:fs'
import { homedir,tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join,resolve } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { startModel } from './loopback-model.mjs'
import { stored, watchCaptionConfirmations } from './chat-workflow.mjs'
import { service, synthesize, render, quality } from './accept-speech.mjs'
import { describe } from '../scripts/harness-package.mjs'
const live=process.argv.includes('--live')
const { chromium }=createRequire(import.meta.url)('playwright')
const app='/Applications/DeepSeek Harness.app/Contents'
const home=realpathSync(mkdtempSync(join(tmpdir(),'ore-desktop-')))
const profile=join(home,'.dsh/profiles/desktop')
const data=join(home,'electron')
const work=join(home,'fixtures')
const evidence=resolve(process.env.OPENREEL_ACCEPT_DIR||'output/acceptance',live?'desktop-live':'desktop')
for(const dir of [data,work,evidence,profile])mkdirSync(dir,{recursive:true})
const name='桌面 拖放.mp4'
const model=await startModel(name)
const env={HOME:home,CFFIXED_USER_HOME:home,DSH_HOME:join(home,'.dsh'),TMPDIR:home,PATH:process.env.PATH,
  LANG:'zh_CN.UTF-8',DSH_DESKTOP_DIAGNOSTIC_FILE:join(data,'startup.log'),SHELL:'/bin/sh',...model.env}
const run=(cmd,args)=>execFileSync(cmd,args,{env,cwd:work,stdio:'pipe',encoding:'utf8'})
// Electron must initialize its own renderer sandbox. Give every profile
// and login-shell path a fresh home and reject non-loopback proxy requests.
const daily=join(homedir(),'.dsh/.credentials.yaml')
const timestamp=()=>statSync(daily,{throwIfNoEntry:false})?.mtimeMs
const before=timestamp()
const proxy='http://127.0.0.1:1'
Object.assign(env,{ZDOTDIR:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,DSH_DESKTOP_LOGIN_SHELL_TIMEOUT_MS:'1000',
  HTTP_PROXY:proxy,HTTPS_PROXY:proxy,NO_PROXY:'localhost,127.0.0.1',NODE_USE_ENV_PROXY:'1'})
let child, browser, result
const report=join(evidence,'results.json')
writeFileSync(report,JSON.stringify({passed:false}))
try{
  const file=join(work,name)
  if(live){
    const endpoint=service()
    env.NO_PROXY+=','+new URL(endpoint).hostname
    writeFileSync(join(env.DSH_HOME,'openreel-caption-service.json'),JSON.stringify({endpoint}),{mode:0o600})
    render(synthesize('zh').pcm,file)
  }else run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=purple:size=320x180:duration=2',
    '-f','lavfi','-i','sine=frequency=410:duration=2','-c:v','libx264','-c:a','aac',file])
  const dist=resolve(process.env.OPENREEL_PACKAGE||'dist')
  const manifest=join(profile,'package.json')
  writeFileSync(manifest,JSON.stringify({name:'dsh-profile-desktop',private:true,dependencies:{},dsh:{profile:{bundles:[]}}}))
  writeFileSync(join(profile,'pnpm-workspace.yaml'),'nodeLinker: hoisted\n')
  writeFileSync(join(profile,'cordis.patch.yml'),'[]\n')
  const [packed]=JSON.parse(run('npm',['pack',dist,'--offline','--json','--ignore-scripts','--pack-destination',profile]))
  run(join(app,'Resources/runtime/cli/bin/dsh'),['plugin','--profile','desktop','add',join(profile,packed.filename),'--offline','--ignore-scripts'])
  const installed=join(profile,'node_modules/dsh-plugin-openreel')
  const config=JSON.parse(readFileSync(manifest))
  config.dsh.profile.bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-desktop-host','dsh-plugin-openreel']
  writeFileSync(manifest,JSON.stringify(config))
  const tree=describe(dist).tree
  assert.equal(describe(installed).tree,tree)
  const portFile=join(data,'DevToolsActivePort')
  child=spawn(join(app,'MacOS/DeepSeek Harness'),[
    '--user-data-dir='+data,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--lang=zh-CN','--disable-background-networking',
    '--proxy-server='+proxy,'--proxy-bypass-list=localhost;127.0.0.1','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
    {env,cwd:work,stdio:['ignore','ignore','pipe']})
  const flags=new Set()
  child.stderr.on('data',chunk=>{
    for(const code of ['EACCES','EPERM','ERR_FAILED','ERR_PROXY_CONNECTION_FAILED','permission denied','DevTools listening','crashed'])if(chunk.toString().includes(code))flags.add(code)
  })
  for(let i=0;!existsSync(portFile)&&i<130&&child.exitCode===null&&!child.signalCode;i++)await delay(200)
  console.log('Desktop launched',child.exitCode,child.signalCode,[...flags])
  assert.ok(existsSync(portFile),'No isolated desktop testing port')
  const [port,path]=readFileSync(portFile,'utf8').split('\n')
  assert.match(path,/^\/devtools\/browser\/[a-z0-9-]+$/i)
  await delay(3000)
  console.log('Window',child.exitCode,[...flags])
  assert.ok(!existsSync(env.DSH_DESKTOP_DIAGNOSTIC_FILE))
  browser=await chromium.connectOverCDP('ws://127.0.0.1:'+Number(port)+path,{timeout:30000})
  const context=browser.contexts()[0]
  for(let i=0;i<24;i++){
    await delay(1000)
    const pages=context.pages()
    const page=pages.find(p=>p.url().startsWith('dsh-app://'))
    if(!page){
      if(child.exitCode!==null)break
      if(i===4)console.log('Waiting for window',child.exitCode,child.signalCode,[...flags])
      if(existsSync(env.DSH_DESKTOP_DIAGNOSTIC_FILE))break
      continue
    }
    const later=page.getByRole('button',{name:/^(稍后配置|稍后设置|以后再说|稍后再说|Configure later|继续|Continue|Skip for now)$/i}).first()
    if(await later.isVisible()){await later.click({timeout:3000});continue}
    const composer=page.getByRole('textbox').and(page.locator('[contenteditable=true]'))
    if(!await composer.isVisible())continue
    const box=await composer.boundingBox()
    const cdp=await context.newCDPSession(page)
    const x=box.x+10,y=box.y+10
    for(const type of ['dragEnter','dragOver','drop'])await cdp.send('Input.dispatchDragEvent',
      {type,x,y,data:{files:[file],items:[],dragOperationsMask:1}})
    await delay(750)
    const text=await composer.innerText()
    await page.screenshot({path:join(evidence,'desktop.png')})
    assert.ok(text.includes(name)||await page.locator('[title="'+name+'"]').count())
    await composer.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' @')
    await page.getByRole('option',{name:/剪辑专家|Video Editor/}).first().click({timeout:8000})
    const frame=page.locator('iframe')
    const editor=frame.contentFrame()
    await editor.locator('.dsh-tools').waitFor({timeout:20000})
    const confirmations=await watchCaptionConfirmations(frame)
    await composer.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' OpenReel intake test 给这个视频加字幕，并打开构图网格。')
    await page.keyboard.press('Enter')
    await editor.locator('[data-pi-draft-revision="2"]').waitFor({timeout:45000})
    const beforeSave=await stored(frame,name)
    assert.deepEqual(beforeSave,{revision:2,media:1,clips:1,captions:[],otherTitles:[]})
    await editor.getByTestId('timeline-tracks-scroll').getByText(name).first().waitFor()
    const mask=[editor.locator('.dsh-captions p, .dsh-captions input[type="url"]')]
    await page.screenshot({path:join(evidence,'desktop-inserted.png'),mask})
    const response=page.getByText(/OpenReel intake ready|OpenReel E2E failed:/).last()
    await response.waitFor({timeout:110000})
    assert.equal(model.error,undefined)
    const status=live?'completed':'settings_required'
    assert.equal((await response.innerText()).trim(),'OpenReel intake ready '+status)
    const count=await confirmations()
    assert.equal(count,0)
    assert.deepEqual(model.skillChecks,['intake'])
    const details={tree,drop:true,plugin:true,model:'loopback',skillChecks:model.skillChecks,beforeSave,verifiedFile:name,
      review:count>0,confirmations:count,upload:live,status}
    if(live){
      await editor.locator('[data-pi-draft-revision="3"][data-pi-draft-dirty="false"]').waitFor()
      const saved=await stored(frame,name)
      const score=quality('zh',saved.captions.join(''))
      assert.equal(score.edits,0)
      assert.deepEqual([saved.media,saved.clips,saved.captions.length,saved.otherTitles.length],[1,1,3,0])
      await page.screenshot({path:join(evidence,'desktop-saved.png'),mask})
      const toggle=editor.locator('[data-pi-panel-toggle="media"][aria-expanded="false"]')
      if(await toggle.count())await toggle.click()
      const row=editor.locator('#pi-media-pane [data-pi-media-id]')
      await row.getByRole('img',{name,exact:true}).waitFor()
      assert.equal(await row.count(),1)
      const id=await row.getAttribute('data-pi-media-id')
      assert.ok(id)
      const linked=await frame.evaluate(async (el,id)=>{
        const read=req=>new Promise((ok,bad)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>bad(req.error)})
        const db=await read(el.contentWindow.indexedDB.open('openreel.dsh'))
        try {
          const store=db.transaction('projects').objectStore('projects')
          const key=(await read(store.getAllKeys())).find(k=>k.length===2)
          const {project}=await read(store.get(key))
          return project.mediaLibrary.items.length===1 && project.mediaLibrary.items[0].id===id &&
            project.timeline.tracks.flatMap(t=>t.clips).filter(c=>c.mediaId===id).length===1
        }finally{db.close()}
      },id)
      assert.ok(linked)
      await page.screenshot({path:join(evidence,'desktop-library.png'),mask})
      Object.assign(details,{savedRevision:saved.revision,cues:saved.captions.length,score,libraryThumbnail:true,linked})
    }else assert.deepEqual(await stored(frame,name),beforeSave)
    result={...details,diagnostics:[...flags]}
    console.log('Desktop file drop and editing expert passed')
    break
  }
  assert.ok(result,'No desktop plugin panel')
} catch(e) {
  const page=browser?.contexts()[0]?.pages().at(-1)
  if(page&&!live)await page.screenshot({path:join(evidence,'desktop-error.png'),timeout:3000}).catch(()=>{})
  console.log('Failed:',e.name,e.code,e.message.split('\n')[0].slice(0,135),e.stack.split('\n').find(l=>l.includes('accept-desktop.mjs:'))?.slice(-38))
  process.exitCode=1
} finally {
  await browser?.close().catch(()=>{})
  if(child&&child.exitCode===null&&!child.signalCode){
    const done=once(child,'exit')
    child.kill('SIGTERM')
    await Promise.race([done,delay(4000)])
    if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await done}
  }
  await model.close()
  rmSync(home,{recursive:true,force:true})
  assert.equal(timestamp(),before,"Daily credential timestamp changed")
  if(result)writeFileSync(report,JSON.stringify({...result,credentialTimestampUnchanged:true,passed:true},null,2)+'\n')
}
