import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')

export async function connectHarness(url, home, errors, onLaunch) {
  const browser = await chromium.launchPersistentContext(join(home, 'chrome'), {
    channel: 'chrome', headless: true, acceptDownloads: true, locale: 'zh-CN',
    viewport: { width: 1700, height: 960 },
  })
  onLaunch(browser)
  await browser.route('**/*', route => {
    const target = new URL(route.request().url())
    return target.origin === url.origin || ['blob:', 'data:'].includes(target.protocol)
      ? route.continue() : route.abort()
  })
  const page = browser.pages()[0]
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.name))
  await page.goto(url.href)
  for (const button of [page.getByRole('button', { name: '继续', exact: true }),
    page.getByRole('dialog', { name: '开始使用' }).getByRole('button', { name: '关闭' })]) {
    await page.addLocatorHandler(button, () => button.click())
  }
  const composer = page.getByRole('textbox').and(page.locator('[contenteditable=true]'))
  const frame = page.locator('iframe[title="视频剪辑"]')
  const editor = frame.contentFrame()
  const selectExpert = async () => {
    await composer.click()
    await page.keyboard.press('End')
    await page.keyboard.type((await composer.textContent()).trim() ? ' @' : '@')
    await page.getByRole('option', { name: /^剪辑专家/ }).click()
    await page.getByRole('tab', { name: /视频剪辑/, selected: true }).waitFor()
    await editor.locator('.dsh-tools').waitFor()
    assert.match(await composer.textContent(), /剪辑专家/)
    assert.equal(await frame.count(), 1)
    assert.equal(await page.getByRole('tab', { name: /视频剪辑/ }).count(), 1)
  }
  return { page, frame, editor, selectExpert, composer }
}
