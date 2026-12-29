// Compare decoded output, not the tool's status or the serialized style.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { runAcceptance } from './accept-fixture.mjs'

await runAcceptance('render', async ({page,editor,tools,reset,dir,read,execute,open})=>{
  const draft=await reset()
  const op=async (operation,params={})=>execute({action:'operate',operation,params,expectedRevision:(await read()).revision})
  const capture=async (name,manual=false)=>{
    const expectedRevision=(await read()).revision
    const [download]=await Promise.all([
      page.waitForEvent('download',{timeout:90000}),
      manual ? editor.getByRole('button',{name:'导出',exact:true}).click() :
        execute({action:'export',operation:'start',preset:'mp4',expectedRevision}),
    ])
    const file=join(dir,name+'.mp4')
    await download.saveAs(file)
    await editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
    assert.equal((await read()).revision,expectedRevision)
    const data=execFileSync('ffmpeg',['-v','error','-ss','1','-i',file,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'])
    assert.equal(data.length,480*270*3)
    return data
  }
  await op('track.add',{type:'graphics',name:'Title',position:0})
  const trackId=(await execute({action:'inspect',operation:'tracks'})).entries.find(t=>t.name==='Title').id
  await op('text.add',{trackId,text:'Video',startTime:0,duration:2,style:{fontSize:48}})
  const clipId=(await execute({action:'inspect',operation:'items'})).entries.find(t=>t.type==='text').id
  const plain=await capture('plain')
  await op('selection.set',{ids:[clipId]})
  await op('workspace.tab',{tab:'style'})
  const header=editor.locator('[data-section-id="text-properties"]')
  const underline=header.getByRole('button',{name:'下划线',exact:true})
  await underline.click()
  await tools.getByText('未保存').waitFor()
  await tools.getByRole('button',{name:'保存草稿'}).click()
  await tools.getByText(/已保存/).waitFor()
  const manual=await capture('manual',true)
  await op('undo')
  await op('text.style',{clipId,style:{textDecoration:'underline'}})
  const revision=(await read()).revision
  await open(draft.binding)
  assert.equal((await read()).revision,revision)
  const agent=await capture('agent')
  // The solid purple source has zero green. Locate new white runs added
  // below the text and compare every channel of both encoded frames.
  let added=0, longest=0, run=0, changed=0, sum=0
  for(let i=0;i<agent.length;i++){
    const diff=Math.abs(agent[i]-manual[i])
    changed+=Number(diff>0)
    sum+=diff
    if(i%3!==1)continue
    if(i%(480*3)===1)run=0
    if(i>480*135*3&&agent[i]>180&&plain[i]<80){
      added++
      longest=Math.max(longest,++run)
    }else run=0
  }
  const output={width:480,height:270,second:1,added,longest,changed,meanChannelDifference:sum/agent.length}
  writeFileSync(join(dir,'results.json'),JSON.stringify(output,null,2)+'\n')
  console.log(output)
  assert.ok(added>=160 && longest>=70,'Underline must be visible after reopen and export')
  assert.ok(output.meanChannelDifference<0.5)
})
