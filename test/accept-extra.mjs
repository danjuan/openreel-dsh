// Check the saved project's history and actual audio/video after rendering.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runAcceptance } from './accept-fixture.mjs'

await runAcceptance('extra', async ({page,editor,reset,dir,read,execute,open})=>{
  const draft=await reset()
  const op=async (operation,params={})=>execute({action:'operate',operation,params,expectedRevision:(await read()).revision})
  const item=async ()=>(await execute({action:'inspect',operation:'items'})).entries[0]
  const source=await item()
  const clipId=source.id
  const capture=async (name,preset)=>{
    const expectedRevision=(await read()).revision
    const [download]=await Promise.all([
      page.waitForEvent('download',{timeout:90000}),
      execute({action:'export',operation:'start',preset,expectedRevision}),
    ])
    const file=join(dir,name+'.'+preset)
    await download.saveAs(file)
    await editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
    assert.equal((await read()).revision,expectedRevision)
    const args=preset==='wav'?['-ac','1','-ar','16000','-f','s16le']:
      ['-ss','1','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo']
    return execFileSync('ffmpeg',['-v','error','-i',file,...args,'-'])
  }
  const renamed='新素材名.mp4'
  const lane=editor.getByTestId('timeline-tracks-scroll')
  await op('media.rename',{mediaId:source.mediaId,name:renamed})
  await lane.getByText(renamed).first().waitFor()
  assert.deepEqual(await item(),source)
  await op('undo')
  await lane.getByText('purple.mp4').first().waitFor()
  await op('redo')
  await open(draft.binding)
  await lane.getByText(renamed).first().waitFor()
  assert.deepEqual(await item(),source)
  const revision=(await read()).revision
  await op('undo')
  assert.equal((await read()).revision,revision+1)
  await lane.getByText('purple.mp4').first().waitFor()
  await open(draft.binding)
  await op('redo')
  await lane.getByText(renamed).first().waitFor()
  assert.deepEqual(await item(),source)
  const crossSessionUndo=true
  console.log({mediaRename:true,crossSessionUndo})
  await op('draft.settings',{width:480,height:480})
  await op('draft.background',{mode:'color',color:'#00ff00'})
  await open(draft.binding)
  const rgb=await capture('background','mp4')
  assert.equal(rgb.length,480*480*3)
  const pixel=(x,y)=>Array.from(rgb.subarray(3*(480*y+x),3*(480*y+x+1)))
  const top=pixel(240,25),center=pixel(240,240)
  console.log({top,center})
  assert.ok(top[1]>235 && top[0]<20 && top[2]<20)
  assert.ok(center[0]>95 && center[1]<20 && center[2]>95)
  const original=await capture('original','wav')
  assert.equal(original.length,96000)
  await op('audio.add',{clipId,type:'compressor',settings:{threshold:-50,ratio:15}})
  const [effect]=(await item()).audioEffects
  assert.equal(effect.settings.knee,6)
  const compressed=await capture('compressed','wav')
  const command=()=>op('audio.remove',{clipId,effectId:effect.id})
  const decide=async accept=>{
    const pending=page.waitForEvent('dialog')
    const action=command()
    const dialog=await pending
    assert.ok(dialog.message().includes(effect.id))
    if(accept){ await dialog.accept(); await action }
    else { await dialog.dismiss(); await assert.rejects(action,/cancel/i) }
  }
  await decide(false)
  assert.deepEqual((await item()).audioEffects,[effect])
  await decide(true)
  assert.deepEqual((await item()).audioEffects,[])
  const restored=await capture('removed','wav')
  const identical=restored.equals(original),changed=!compressed.equals(original)
  console.log({identical,changed})
  assert.ok(changed && identical)
  await op('undo')
  assert.deepEqual((await item()).audioEffects,[effect])
  writeFileSync(join(dir,'results.json'),JSON.stringify({mediaRename:true,crossSessionUndo,background:{top,center},
    audio:{changed,identical,cancel:true,undo:true}},null,2)+'\n')
})
