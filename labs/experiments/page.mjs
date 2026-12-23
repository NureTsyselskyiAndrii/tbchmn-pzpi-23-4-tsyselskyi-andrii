import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [url, rows, repeats] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const path = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find((p) => p && existsSync(p))
const port = 9377
const browser = spawn(path, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'page-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })
try {
  let target
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(150)
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null)
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
  const waiting = new Map()
  let next = 0
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    waiting.get(message.id)?.(message.result)
    waiting.delete(message.id)
  })
  const send = (method, params = {}) => new Promise((resolve) => { waiting.set(++next, resolve); socket.send(JSON.stringify({ id: next, method, params })) })
  await send('Page.enable')
  await send('Network.enable')
  await send('Network.setCacheDisabled', { cacheDisabled: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver(() => { if (!window.shown && document.querySelectorAll('table')[0]?.rows.length >= ${rows}) window.shown = performance.now() }).observe(document, { childList: true, subtree: true })` })
  const times = []
  for (let i = 0; i < repeats; i++) {
    await send('Page.navigate', { url: 'about:blank' })
    await send('Page.navigate', { url })
    for (let wait = 0; wait < 400; wait++) {
      await sleep(50)
      const { result } = await send('Runtime.evaluate', { expression: 'window.shown ?? 0' })
      if (result.value) {
        times.push(result.value)
        break
      }
    }
  }
  console.log(JSON.stringify(times))
} finally {
  browser.kill()
}
