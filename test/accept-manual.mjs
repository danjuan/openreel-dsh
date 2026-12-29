// Exercise real controls in a fresh, offline Chrome profile, then compare the
// saved result with the named operation on the same restored draft.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { describe, digest, inspectArchive } from '../scripts/harness-package.mjs'
import { runAcceptance } from './accept-fixture.mjs'

const root = resolve(process.env.OPENREEL_PACKAGE || 'dist')
const pkg = describe(root)
const archive = process.argv[2] && inspectArchive(resolve(process.argv[2]))
if (archive) assert.equal(pkg.tree, archive.tree, 'Client directory must match the supplied archive')
const sha = archive?.hash ?? pkg.tree
const report = { ...pkg, archive:archive?.hash, client:digest(readFileSync(join(root,'client.js'))), checks:[] }
const wide = { width:1500, height:900 }
const narrow = { width:390, height:844 }

await runAcceptance('manual-' + sha, async ({page, editor, tools, execute, reset, open, dir}) => {
  console.log('Evidence', dir)
  page.setDefaultTimeout(8000)
  const inspect = (operation = 'state') => execute({action:'inspect', operation})
  const op = async (operation,params = {}) => {
    const {revision:expectedRevision} = await inspect()
    const result = await execute({action:'operate',operation,params,expectedRevision})
    assert.equal(result.status,'saved',JSON.stringify(result))
    assert.equal(result.revision,expectedRevision + 1)
  }
  const read = async () => {
    const { revision, dirty, backgroundFillMode, layoutBackgroundColor } = await inspect()
    assert.equal(dirty,false)
    const items = (await inspect('items')).entries
    const media = (await inspect('media')).entries
    return {revision, data:{items,media,backgroundFillMode,layoutBackgroundColor}}
  }
  const button = (name, scope = editor) => scope.getByRole('button',{name,exact:true})
  const picture = name => page.screenshot({path:join(dir,name+'.png'),animations:'disabled'})
  const confirm = async (action,accept,needle) => {
    const event = page.waitForEvent('dialog')
    const done = action().then(() => null, error => error)
    const dialog = await event
    const message = dialog.message()
    if (accept) await dialog.accept()
    else await dialog.dismiss()
    const error = await done
    if (error) throw error
    assert.equal(dialog.type(),'confirm')
    assert.ok(message.includes(needle),message)
  }
  const checks = report.checks
  const log = () => writeFileSync(join(dir,'results.json'),JSON.stringify(report,null,2)+'\n')
  const lanes = editor.getByTestId('timeline-tracks-scroll')
  const dialog = editor.getByRole('dialog')
  const panel = async type => {
    const toggle = editor.locator('[data-pi-panel-toggle="'+type+'"]')
    if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await editor.locator('#pi-'+type+'-pane').waitFor()
  }
  try {
    for (const [locale,viewport] of [['zh-CN',narrow],['en',wide]]) {
      await page.setViewportSize(wide)
      const draft = await reset()
      const binding = { ...draft.binding, locale }
      await page.setViewportSize(viewport)
      await open(binding)
      const compact = viewport === narrow
      await editor.locator('[data-pi-layout="'+(compact?'compact':'wide')+'"]').waitFor()
      const t = (cn,en) => locale === 'zh-CN' ? cn : en
      const [{id:clipId,mediaId}] = (await read()).data.items
      const save = async () => {
        await editor.locator('[data-pi-draft-dirty="true"]').waitFor()
        await button(t('保存草稿','Save draft'),tools).click()
        await editor.locator('[data-pi-draft-dirty="false"]').waitFor()
        return read()
      }
      async function previewColor(green) {
        const sample = await editor.locator('[data-pi-preview-frame] canvas').first().evaluate(async (canvas,green) => {
          const ctx = canvas.getContext('2d')
          const pixel = y => Array.from(ctx.getImageData(canvas.width/2,canvas.height*y,1,1).data)
          let band,center
          const deadline = performance.now()+5000
          do {
            band = pixel(.08)
            center = pixel(.5)
            const purple = center[0] > 95 && center[1] < 20 && center[2] > 95 && center[3] > 245
            const filled = band[0] < 20 && band[1] > 235 && band[2] < 20 && band[3] > 245
            if (purple && filled === green) return { band,center,match:true }
            await new Promise(requestAnimationFrame)
          } while(performance.now()<deadline)
          return { band,center,match:false }
        },green)
        assert.ok(sample.match,'Expected purple center, green background='+green+' '+JSON.stringify(sample))
        return sample
      }
      let record, name
      async function contrast() {
        const colors = await dialog.evaluate(el => {
          const ctx = document.createElement('canvas').getContext('2d',{willReadFrequently:true})
          const background = getComputedStyle(el).backgroundColor
          const pixel = text => {
            ctx.clearRect(0,0,1,1)
            ctx.fillStyle = background
            ctx.fillRect(0,0,1,1)
            if (text) {
              ctx.fillStyle = getComputedStyle(text).color
              ctx.fillRect(0,0,1,1)
            }
            return Array.from(ctx.getImageData(0,0,1,1).data)
          }
          const luma = rgba => rgba.slice(0,3).map(v => v/255)
            .map(v => v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
            .reduce((sum,v,i) => sum+v*[.2126,.7152,.0722][i],0)
          const bg = pixel()
          const info = selector => {
            const node = el.querySelector(selector)
            const color = pixel(node)
            const ratio = (luma(bg)+.05)/(luma(color)+.05)
            return {text:node.textContent,color,ratio:Math.max(ratio,1/ratio)}
          }
          return {background:bg,heading:info('h2'),error:info('[role=alert]')}
        })
        record.contrast = colors
        await picture(name+'-validation')
        assert.ok(colors.background.slice(0,3).every(v=>v>180) && colors.background[3]===255,JSON.stringify(colors))
        assert.ok(colors.heading.ratio>=4.5 && colors.error.ratio>=4.5,JSON.stringify(colors))
      }
      async function visible(label,target) {
        await target.waitFor()
        await target.scrollIntoViewIfNeeded()
        const rect = await target.evaluate(el => {
          const r = el.getBoundingClientRect()
          const inside = el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
          return {x:r.x,y:r.y,width:r.width,height:r.height,inside,
            overflow:el.closest('dialog') ? el.closest('dialog').scrollWidth-el.closest('dialog').clientWidth : 0}
        })
        assert.ok(rect.inside && rect.width > 0 && rect.height > 0 && rect.x >= -1 && rect.y >= -1 &&
          rect.x+rect.width <= viewport.width+1 && rect.y+rect.height <= viewport.height+1 &&
          rect.overflow <= 1, label+' clipped or obscured '+JSON.stringify(rect))
        record.controls[label] = rect
      }
      async function compare(operation,params,manual,verify,agent = () => op(operation,params)) {
        name = locale+'-'+operation.replace('.','-')
        console.log('Checking',name,viewport)
        record = {locale,viewport,operation,params,controls:{}}
        checks.push(record)
        const before = await read()
        const unchanged = async () => assert.deepEqual(await read(),before,operation+' cancellation changed the draft')
        await manual(unchanged)
        const ui = await save()
        assert.notDeepEqual(ui.data,before.data,operation+' did not change the draft')
        await verify(ui.data,before.data)
        if (operation === 'draft.background') record.manualPixels = await previewColor(true)
        await picture(name+'-manual')
        await button(t('撤销','Undo')).click()
        const uiUndo = await save()
        assert.deepEqual(uiUndo.data,before.data,operation+' manual undo')
        if (operation === 'draft.background') record.restoredPixels = await previewColor(false)
        await agent()
        const result = await read()
        assert.deepEqual(result.data,ui.data,operation+' Agent / manual mismatch')
        await verify(result.data,before.data)
        if (operation === 'draft.background') {
          record.agentPixels = await previewColor(true)
          assert.deepEqual(record.agentPixels,record.manualPixels)
        }
        await picture(name+'-agent')
        await open(binding)
        assert.deepEqual(await read(),result,operation+' reload')
        await op('undo')
        const undo = await read()
        assert.deepEqual(undo.data,before.data,operation+' Agent undo after reload')
        const revisions = [before,ui,uiUndo,result,undo].map(v => v.revision)
        assert.deepEqual(revisions,revisions.map((_,i)=>before.revision+i))
        Object.assign(record,{revisions,initial:before.data,manual:ui.data,agent:result.data,
          cancel:true,manualUndo:true,reload:true,agentUndo:true})
        log()
      }

      const renamed = t('清晨的湖面.mp4','Morning lake.mp4')
      await compare('media.rename',{mediaId,name:renamed},async unchanged => {
        await panel('media')
        const rename = button(t('重命名素材 purple.mp4','Rename media purple.mp4'))
        await visible('rename',rename)
        await picture(name+'-entry')
        await rename.click()
        const field = dialog.getByLabel(t('素材名称','Media name'))
        const apply = button(t('保存名称','Save name'),dialog)
        await field.fill('   ')
        assert.ok(await apply.isDisabled())
        await contrast()
        await field.fill(renamed)
        await button(t('取消','Cancel'),dialog).click()
        await unchanged()
        await rename.click()
        assert.equal(await field.inputValue(),'purple.mp4')
        await field.fill('  '+renamed+'  ')
        await visible('field',field)
        await visible('save',apply)
        await picture(name+'-form')
        await apply.click()
        await dialog.waitFor({state:'hidden'})
      },async (data,before) => {
        assert.deepEqual(data,{...before,media:[{...before.media[0],name:renamed}]})
        await lanes.getByText(renamed,{exact:true}).first().waitFor()
      })

      const color = '#00ff00'
      // Square project leaves visible bands above and below our 16:9 source.
      await op('draft.settings',{width:480,height:480})
      await open(binding)
      await compare('draft.background',{mode:'color',color},async unchanged => {
        const menu = tools.locator('.dsh-draft-name')
        const entry = editor.getByRole('menuitem',{name:t('画布背景','Canvas background')})
        const mode = dialog.getByLabel(t('填充方式','Fill mode'))
        const field = dialog.getByLabel(t('背景色值','Background hex color'))
        const apply = button(t('应用背景','Apply background'),dialog)
        await visible('menu',menu)
        await menu.click()
        await visible('background',entry)
        await picture(name+'-entry')
        await entry.click()
        await mode.selectOption('blur')
        await page.keyboard.press('Escape')
        await dialog.waitFor({state:'hidden'})
        await unchanged()
        await menu.click()
        await entry.click()
        assert.equal(await mode.inputValue(),'none')
        await mode.selectOption('color')
        await field.fill('incorrect')
        assert.ok(await apply.isDisabled())
        await contrast()
        await field.fill(color)
        await visible('picker',dialog.locator('[type=color]'))
        await visible('field',field)
        await visible('apply',apply)
        await picture(name+'-form')
        await apply.click()
        await dialog.waitFor({state:'hidden'})
      },(data,before) => assert.deepEqual(data,{...before,backgroundFillMode:'color',layoutBackgroundColor:color}))

      await op('audio.add',{clipId,type:'compressor',settings:{threshold:-38,ratio:6}})
      const [effect] = (await read()).data.items[0].audioEffects
      const params = {clipId,effectId:effect.id}
      const remove = button(t('移除音频效果 1. 压缩器','Remove audio effect 1. Compressor'))
      await compare('audio.remove',params,async unchanged => {
        await lanes.locator('[data-or-clip-id]').first().click()
        await panel('inspector')
        const section = editor.locator('#pi-inspector-pane [data-section-id="audio-effects"]')
        const header = section.locator(':scope > [aria-expanded]').first()
        if (await header.getAttribute('aria-expanded') === 'false') await header.click()
        await visible('remove',remove)
        await picture(name+'-entry')
        const decide = accept => confirm(()=>remove.click(),accept,t('压缩器','Compressor'))
        await decide(false)
        await unchanged()
        await decide(true)
      },async (data,before) => {
        assert.deepEqual(data,{...before,items:[{...before.items[0],audioEffects:[]}]})
        await remove.waitFor({state:'detached'})
      },()=>confirm(()=>op('audio.remove',params),true,effect.id))
    }
    assert.equal(checks.length,6)
    assert.deepEqual(describe(root),pkg,'Package changed during acceptance')
    report.status = 'passed'
    console.log('PASS', checks.length, sha)
  } catch (error) {
    report.status = 'failed'
    report.error = error.stack
    throw error
  } finally {
    log()
  }
})
