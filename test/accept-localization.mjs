// Run against an extracted plugin. Only the outer Harness is simulated.
// The snapshot contains generated media and a fresh throwaway draft.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { digest } from '../scripts/harness-package.mjs'
import { runAcceptance } from './accept-fixture.mjs'

const client = digest(readFileSync(resolve(process.env.OPENREEL_PACKAGE || 'dist', 'client.js')))
await runAcceptance('localization', async ({ page, editor, open, reset, dir, scope, execute }) => {
  const body = editor.locator('body')
  const button = (name, root = editor) => root.getByRole('button', { name, exact:true })
  const screenshot = name => page.screenshot({ path: join(dir, name + '.png'), animations:'disabled' })
  const views = {}
  const save = (passed = false) => writeFileSync(join(dir,'results.json'), JSON.stringify({client, passed, views}, null, 2))
  const record = async (name, root = body) => {
    const [text, aria] = await Promise.all([root.innerText(), root.ariaSnapshot()])
    views[name] = { text, aria }
    save()
    return text
  }
  const tab = async name => {
    const target = editor.locator('[data-pi-asset-tab="' + name + '"]')
    if (await target.isVisible()) await target.click()
    else {
      await editor.locator('[data-pi-assets-nav] .pi-assets-more button').first().click()
      await editor.locator('[data-pi-asset-menu-item="' + name + '"]').click()
    }
  }

  // Open each mounted inspector individually, including the nested controls
  // which are absent when selection changes. Record accessible names as well.
  async function inspect(type) {
    const sections = editor.locator('#pi-inspector-pane [data-section-id]')
    const ids = await sections.evaluateAll(items => items.map(item => item.dataset.sectionId))
    for (const id of ids) {
      const section = editor.locator('#pi-inspector-pane [data-section-id="' + id + '"]')
      const toggle = section.locator(':scope > [aria-expanded]').first()
      const expandable = await toggle.count()
      if (expandable && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      if (id === 'motion-tracking') await button('高级选项', section).click()
      await record(type + '-' + id, section)
      if (id === 'text-properties') {
        await button('选择背景', section).click()
        await editor.getByText('已启用透明背景', { exact:true }).waitFor()
        const input = editor.getByPlaceholder('#000000 或透明')
        assert.equal(await input.inputValue(), '透明')
        await record('transparent')
        await page.keyboard.press('Escape')
      }
      if (['text-animation','speed-curves','transitions','particle-effects'].includes(id)) {
        await section.scrollIntoViewIfNeeded()
        await screenshot(type + '-' + id)
      }
      if (expandable && await toggle.getAttribute('aria-expanded') === 'true') await toggle.click()
    }
  }

  await record('empty')
  await tab('text')
  await button('添加标题').click()
  await button('选择文字片段 新建标题').waitFor()
  await record('title')
  await screenshot('title')
  await inspect('title')
  await button('操作历史').click()
  await record('title-history')
  const draft = await reset()
  const {entries} = await execute({action:'inspect', operation:'items'})
  await execute({action:'operate',operation:'selection.set',params:{ids:[entries[0].id]}, expectedRevision:draft.revision})
  await editor.locator('[data-section-id="speed"]').waitFor()
  await inspect('video')
  for (const name of ['recipes','graphics','effects','transitions','text','media']) {
    await tab(name)
    await record(name)
    if (['graphics','recipes'].includes(name)) await screenshot(name)
  }
  const clip = editor.getByTestId('timeline-tracks-scroll').getByText('purple.mp4').first()
  await clip.click({button:'right'})
  assert.match(await record('context'), /视频片段/)
  await screenshot('context')
  await page.keyboard.press('Escape')
  await button('导出选项').click()
  await record('export-menu')
  await editor.getByText('自定义导出…',{exact:true}).click()
  await record('export-dialog')
  for (const name of ['归档','网页','广播电视','更小文件','自定义设置']) {
    await editor.getByText(name,{exact:true}).first().click()
    await record(name)
  }
  await page.keyboard.press('Escape')
  await button('操作历史').click()
  assert.match(await record('history'), /更新项目设置[\s\S]*添加视频轨[\s\S]*添加片段/)
  await screenshot('history')
  await button('关闭操作历史').click()

  const media = (await execute({action:'inspect', operation:'media'})).entries[0]
  const review = page.waitForEvent('dialog').then(async dialog => {
    const message = dialog.message()
    await dialog.dismiss()
    return message
  })
  await assert.rejects(execute({action:'operate',operation:'media.remove',params:{mediaId:media.id},
    expectedRevision:draft.revision}), /User cancelled/)
  const message = await review
  assert.match(message, /^OpenReel · 确认删除素材及引用它的片段？/)
  assert.deepEqual((await execute({action:'inspect',operation:'items'})).entries, entries)
  assert.deepEqual((await execute({action:'inspect',operation:'media'})).entries, [media])
  views.review = {text:message.split('\n')[0],aria:''}

  const invalidFile = async (key, timing, expected) => {
    await editor.getByLabel('全片字幕文件',{exact:true}).setInputFiles({
      name:'bad.srt', mimeType:'text/plain', buffer:Buffer.from('1\n' + timing + '\nBroken') })
    await editor.getByText(expected,{exact:true}).waitFor()
    assert.match(await record(key), /字幕导入失败/)
    await screenshot(key)
    assert.deepEqual((await execute({action:'inspect',operation:'items'})).entries, entries)
  }
  await invalidFile('subtitle-error','not-a-time -->','第 2 行：时间码格式无效')
  await invalidFile('subtitle-missing','not-a-time','第 1 行：缺少字幕时间码')

  await tab('recipes')
  await editor.getByText('电影宽银幕',{exact:true}).first().hover()
  await button('编辑剪辑方案设置').first().click()
  const controls = await record('recipe-controls')
  assert.match(controls,/颗粒强度/)
  assert.match(controls,/黑边不透明度/)
  await screenshot('recipe-controls')
  await tab('graphics')
  await button('添加笑脸').scrollIntoViewIfNeeded()
  assert.match(await record('emoji'),/手势/)
  await button('贴纸').click()
  assert.match(await record('stickers'),/箭头/)
  await screenshot('stickers')
  const theme = editor.getByRole('button',{name:/当前主题为.+切换到/}).first()
  const original = await theme.getAttribute('aria-label')
  await theme.click()
  await record('theme')
  assert.notEqual(await theme.getAttribute('aria-label'),original)
  assert.match(views.theme.aria,/当前主题为(深色|浅色)/)
  await theme.click()
  const emphasis = editor.locator('#pi-inspector-pane [data-section-id="emphasis-animation"]')
  const toggle = emphasis.locator(':scope > [aria-expanded]').first()
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await button('焦点缩放',emphasis).click()
  await button('聚焦左上',emphasis).scrollIntoViewIfNeeded()
  assert.match(await record('focus',emphasis), /右下/)
  await screenshot('focus')

  assert.match(views['video-motion-tracking'].text, /光流法/)
  assert.match(views['video-speed-curves'].text, /跳切/)
  assert.match(views['video-transitions'].text, /交叉淡化/)
  assert.match(views['video-particle-effects'].text, /柔和溶解/)
  assert.match(views['title-text-animation'].text, /字符逐个出现/)
  assert.equal(views['title-text-animation'].aria.match(/- option "/g)?.length,25)
  assert.match(views.recipes.text,/电影宽银幕/)
  assert.match(views.graphics.text,/浅色网格/)
  assert.match(views['自定义设置'].text,/帧\/秒/)
  for (const [key,{text,aria}] of Object.entries(views)) {
    assert.doesNotMatch(text + '\n' + aria, /\b(New Title|TRANSPARENT|Typewriter|Crossfade|Optical Flow|Soft Dissolve|Jump Cut|Video Clip|Import media|Add video track|Update settings|Add clip|text: create|media\.remove|Invalid timestamp format|not-a-time|Smallest file|Estimated size)\b/i, key)
  }
  await open({...scope,sessionId:scope.sessionId+'-en',locale:'en'})
  await tab('text')
  await button('Add Title').click()
  await button('Select text clip New Title').waitFor()
  assert.match(await record('en'), /New Title/)
  save(true)
  console.log('Verified', Object.keys(views).length - 1, 'Chinese views and one English control case', client)
})
