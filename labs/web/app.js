import { $, chain, connect, el, explain, isBusy, loadWallet, networkName, notice, send, short, switchNetwork, wallet } from '/lib.js'
import * as views from '/views.js'

const TABS = [
  ['network', 'Мережа', () => true], ['decisions', 'Рішення моделі', () => true], ['audit', 'Аудит', () => true], ['mine', 'Мій валідатор', () => true], ['court', 'Справи', () => true],
  ['manage', 'Керування', (r) => r.admin || r.models || r.pauser], ['monitor', 'Моніторинг', () => true],
]
const LABELS = { admin: 'адміністратор', arbiter: 'арбітр', owner: 'власник валідатора' }
const state = {}
let leave = null
let drawing = 0

const current = () => TABS.find(([id, , allowed]) => id === location.hash.slice(1) && allowed(wallet.roles))?.[0] ?? 'network'

function frame() {
  const right = wallet.me && wallet.chainOk
  $('network').textContent = wallet.me && !wallet.chainOk ? 'Неправильна мережа' : networkName
  $('network').className = wallet.me && !wallet.chainOk ? 'bad' : 'muted'
  $('account').textContent = wallet.me ? short(wallet.me) : ''
  $('roles').textContent = Object.entries(LABELS).filter(([k]) => wallet.roles[k]).map(([, v]) => v).join(', ')
  $('connect').hidden = right
  $('connect').textContent = wallet.me ? `Перемкнути на «${networkName}»` : 'Підключити MetaMask'
  $('connect').onclick = wallet.me ? switchNetwork : async () => { await connect(); await start() }
  $('tabs').replaceChildren(...TABS.filter(([, , allowed]) => allowed(wallet.roles)).map(([id, title]) => {
    const tab = el('button', { type: 'button', textContent: title, onclick: () => { location.hash = id } })
    if (id === current()) tab.setAttribute('aria-current', 'page')
    return tab
  }))
}

async function draw() {
  const turn = ++drawing
  frame()
  const cleanups = []
  try {
    const nodes = await views[current()]({ state, redraw: draw, onLeave: (f) => cleanups.push(f), act: (title, build) => send(title, build, async () => { await loadWallet(); await draw() }) })
    if (turn !== drawing) return cleanups.forEach((f) => f())
    leave?.()
    leave = () => cleanups.forEach((f) => f())
    $('view').replaceChildren(...nodes.filter(Boolean))
  } catch (error) {
    cleanups.forEach((f) => f())
    if (turn === drawing) $('view').replaceChildren(el('section', {}, el('p', { className: 'bad', textContent: explain(error) }), el('button', { textContent: 'Повторити', onclick: draw })))
  }
}

async function start() {
  try {
    await loadWallet()
  } catch (error) {
    notice(explain(error), 'bad')
  }
  await draw()
}

window.addEventListener('hashchange', () => { notice(''); draw() })
window.ethereum?.on?.('accountsChanged', () => { notice(''); start() })
window.ethereum?.on?.('chainChanged', start)
let seen = 0
setInterval(async () => {
  if (isBusy() || document.hidden || ['mine', 'court', 'manage', 'monitor'].includes(current())) return
  const last = Number(await chain.selector.lastRound().catch(() => seen))
  const started = Number(await chain.selector.startedEpoch().catch(() => 0))
  if (last * 1e9 + started !== seen) { seen = last * 1e9 + started; if (!isBusy()) draw() }
}, 4000)
await start()
