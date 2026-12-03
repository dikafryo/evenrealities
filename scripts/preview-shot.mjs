/**
 * Headless screenshots of the browser mock preview.
 *
 * Usage:
 *   npm run proxy:mock      # terminal 1
 *   npm run dev             # terminal 2
 *   npm run shot -- --question "핵심을 알려줘" --actions shot,click,shot
 *
 * Options:
 *   --url <url>        dev server (default http://127.0.0.1:5174/)
 *   --out <dir>        output directory (default shots)
 *   --actions <list>   comma-separated: shot | click | doubleClick | scrollUp |
 *                      scrollDown | longPress | longPressRelease
 *   --question <text>  type into the phone panel and ask before shooting
 *   --full             capture the whole page instead of just the glasses
 *
 * Requires Chrome/Chromium. Set CHROME_PATH if it is not auto-detected.
 */

import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : args[index + 1]
}

const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5174/'
const outDir = flag('--out', 'shots')
const actions = flag('--actions', 'shot,click,shot').split(',').map((a) => a.trim()).filter(Boolean)
const question = flag('--question', '')
const full = args.includes('--full')

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/snap/bin/chromium',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean)

const executablePath = CANDIDATES.find((candidate) => existsSync(candidate))
if (!executablePath) {
  console.error('No Chrome/Chromium found. Set CHROME_PATH=/path/to/chrome')
  process.exit(1)
}

await mkdir(outDir, { recursive: true })

// Snap-confined Chromium cannot write its profile to hidden dirs, so keep the
// scratch profile next to the screenshots.
const profileDir = join(process.cwd(), '.tmp', 'chrome-profile')
await mkdir(profileDir, { recursive: true })

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  userDataDir: profileDir,
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=900,900'],
})

const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 960, deviceScaleFactor: 2 })

const messages = []
page.on('console', (msg) => messages.push(`${msg.type()}: ${msg.text()}`))
page.on('pageerror', (error) => messages.push(`pageerror: ${error.message}`))

await page.goto(url, { waitUntil: 'networkidle0' })
await page.waitForSelector('canvas.er-lens', { timeout: 15_000 })
await page.waitForFunction('window.__evenMock?.ping === "pong"', { timeout: 15_000 })
await new Promise((resolve) => setTimeout(resolve, 500))

if (question) {
  await page.waitForSelector('.nb-work .nb-primary', { timeout: 10_000 })
  await page.type('.nb-input', question, { delay: 8 })
  await page.click('.nb-work .nb-primary')
  await page.waitForFunction(
    () => {
      const root = document.querySelector('.nb')
      return root instanceof HTMLElement && root.dataset.status !== undefined && root.dataset.status !== 'loading'
    },
    { timeout: 40_000 },
  )
  await new Promise((resolve) => setTimeout(resolve, 300))
}

let step = 0
for (const action of actions) {
  if (action !== 'shot') {
    await page.evaluate((value) => window.__evenMock.input(value), action)
    await new Promise((resolve) => setTimeout(resolve, 350))
  }
  const file = join(outDir, `${String(step).padStart(2, '0')}-${action}.png`)
  if (full) {
    await page.screenshot({ path: file, fullPage: true })
  } else {
    const canvas = await page.$('canvas.er-lens')
    await canvas.screenshot({ path: file })
  }
  console.log(`saved ${file}`)
  step += 1
}

const errors = messages.filter((line) => /^(error|pageerror)/.test(line))
if (errors.length > 0) {
  console.error('\nConsole errors:')
  for (const line of errors) console.error('  ' + line)
} else {
  console.log('\nNo console errors.')
}

await browser.close()
process.exit(errors.length > 0 ? 1 : 0)
