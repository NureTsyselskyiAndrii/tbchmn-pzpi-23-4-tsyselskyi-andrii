import { BrowserProvider, Contract, Interface, formatUnits, getAddress, parseUnits } from '/ethers.js'

const $ = (id) => document.getElementById(id)
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node }
const config = await (await fetch('/api/config')).json()
const codecs = Object.values(config.abis).map((abi) => new Interface(abi))
const networkName = config.chainId === 11155111 ? 'Sepolia' : `Локальна мережа ${config.chainId}`
const PAGE = 10

const STATES = ['–', 'Очікує виконавця', 'У роботі', 'На перевірці', 'Спір', 'Завершено', 'Спір вирішено', 'Депозит повернуто', 'Скасовано']
const money = (value) => `${Number(formatUnits(value, 18)).toLocaleString('uk', { maximumFractionDigits: 4 })} SRV`
const date = (seconds) => new Date(Number(seconds) * 1000).toLocaleString('uk', { dateStyle: 'short', timeStyle: 'short' })
const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`

const ERRORS = {
  InvalidAmount: () => 'Сума має бути більшою за нуль.',
  InvalidDeadline: () => 'Строк має бути в майбутньому і не довшим за рік.',
  InvalidText: () => 'Текст порожній або довший за 512 байтів.',
  SelfDeal: () => 'Не можна укласти угоду із собою.',
  UserNotRegistered: ([user]) => `Користувач ${short(user)} ще не зареєструвався.`,
  NotParty: () => 'Цю дію може виконати лише інша сторона угоди.',
  WrongState: ([, state]) => `Стан угоди вже змінився: «${STATES[Number(state)]}».`,
  TooLate: ([time]) => `Строк для цієї дії минув ${date(time)}.`,
  TooEarly: ([time]) => `Дія стане доступною ${date(time)}.`,
  ArbiterIsParty: () => 'Арбітр не може вирішувати власний спір.',
  InvalidShare: () => 'Частка має бути від 0 до 100 %.',
  InvalidSignature: () => 'Підпис не належить замовнику цієї угоди.',
  NothingToWithdraw: () => 'Немає коштів для виплати.',
  AlreadyRegistered: () => 'Ви вже зареєстровані.',
  InvalidName: () => 'Ім\'я порожнє або довше за 64 байти.',
  FaucetNotReady: ([time]) => `Тестові токени знову будуть доступні ${date(time)}.`,
  EnforcedPause: () => 'Нові угоди тимчасово зупинено адміністратором.',
  AccessControlUnauthorizedAccount: () => 'Ваш акаунт не має потрібної ролі.',
  ERC20InsufficientBalance: ([, balance, needed]) => `Недостатньо токенів: потрібно ${money(needed)}, є ${money(balance)}.`,
  ERC20InsufficientAllowance: () => 'Спершу дозвольте списання токенів.',
}

function explain(error) {
  if (error.code === 'ACTION_REJECTED' || error.code === 4001) return 'Ви відхилили запит у гаманці.'
  if (error.code === 'INSUFFICIENT_FUNDS') return 'Недостатньо ETH для оплати газу.'
  const candidates = [error.data, error.info?.error?.data, error.info?.error?.data?.data, error.error?.data, error.info?.error?.data?.originalError?.data]
  for (const data of candidates) {
    if (typeof data !== 'string' || data.length < 10) continue
    for (const codec of codecs) {
      const parsed = codec.parseError(data)
      if (parsed && ERRORS[parsed.name]) return ERRORS[parsed.name](parsed.args)
    }
  }
  return error.userMessage ?? 'Транзакцію не виконано. Перевірте гаманець і спробуйте ще раз.'
}

let provider, signer, me, escrow, registry, token
let shown = PAGE
let busy = false

function notice(text, kind = '') {
  $('notice').textContent = text
  $('notice').className = kind
}

async function send(title, ...steps) {
  if (busy) return
  busy = true
  document.querySelectorAll('button').forEach((button) => (button.disabled = true))
  try {
    for (const step of steps) {
      notice(`${title}: підтвердьте в гаманці`)
      const tx = await step()
      if (!tx) continue
      notice(`${title}: очікує підтвердження, ${tx.hash.slice(0, 14)}…`)
      await tx.wait()
    }
    notice(`${title}: підтверджено`, 'good')
  } catch (error) {
    notice(`${title}: помилка. ${explain(error)}`, 'bad')
  } finally {
    busy = false
    document.querySelectorAll('button').forEach((button) => (button.disabled = false))
  }
  await refresh()
}

async function connect() {
  if (!window.ethereum) return notice('MetaMask не знайдено. Установіть розширення і перезавантажте сторінку.', 'bad')
  try {
    await window.ethereum.request({ method: 'eth_requestAccounts' })
    await setup()
  } catch (error) {
    notice(explain(error), 'bad')
  }
}

async function switchNetwork() {
  try {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${config.chainId.toString(16)}` }] })
  } catch {
    notice(`Не вдалося перемкнути мережу. Виберіть «${networkName}» у MetaMask.`, 'bad')
  }
}

async function setup() {
  await escrow?.removeAllListeners()
  await registry?.removeAllListeners()
  provider = new BrowserProvider(window.ethereum, 'any')
  const accounts = await provider.send('eth_accounts', [])
  if (!accounts.length) { me = undefined; return }
  me = getAddress(accounts[0])
  $('account').textContent = short(me)
  const { chainId } = await provider.getNetwork()
  const right = Number(chainId) === config.chainId
  $('network').textContent = right ? networkName : `Неправильна мережа: ${chainId}`
  $('network').className = right ? 'good' : 'bad'
  $('connect').hidden = right
  $('connect').textContent = `Перемкнути на «${networkName}»`
  $('connect').onclick = switchNetwork
  for (const id of ['profile', 'new', 'relay']) $(id).hidden = !right
  if (!right) { $('deals').replaceChildren(el('p', { textContent: `Перемкніть гаманець на мережу «${networkName}».` })); return }
  signer = await provider.getSigner()
  const at = (name) => new Contract(config.contracts[name].address, config.abis[name], signer)
  escrow = at('Escrow'); registry = at('UserRegistry'); token = at('PaymentToken')
  let timer
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => busy || refresh(), 300) }
  await escrow.on('*', changed)
  await registry.on('*', changed)
  await refresh()
}

async function approvalFor(amount) {
  return (await token.allowance(me, escrow)) >= amount ? null : token.approve(escrow, amount)
}

async function signApproval(id) {
  try {
    const { timestamp } = await provider.getBlock('latest')
    const validUntil = timestamp + 86_400
    const domain = { name: 'Escrow', version: '1', chainId: config.chainId, verifyingContract: config.contracts.Escrow.address }
    const types = { Approval: [{ name: 'dealId', type: 'uint256' }, { name: 'validUntil', type: 'uint256' }] }
    const signature = await signer.signTypedData(domain, types, { dealId: id, validUntil })
    $('relayForm').elements.message.value = `${id}:${validUntil}:${signature}`
    notice(`Угоду ${id} підписано без витрат газу. Передайте рядок із поля «Прийняття за підписом» тому, хто подасть його.`, 'good')
  } catch (error) {
    notice(explain(error), 'bad')
  }
}

function ask(title, action, placeholder, props = {}) {
  const input = el('input', { required: true, placeholder, maxLength: 250, ...props })
  const form = el('form', { className: 'row' }, input, el('button', { textContent: title }))
  form.style.display = 'flex'
  form.onsubmit = (event) => { event.preventDefault(); send(title, () => action(input.value)) }
  return form
}

function actions(id, deal, now, isArbiter) {
  const customer = deal.customer === me
  const contractor = deal.contractor === me
  const button = (title, method, main) => el('button', { textContent: title, className: main ? 'main' : '', onclick: () => send(title, () => escrow[method](id)) })
  const list = []
  switch (Number(deal.state)) {
    case 1:
      if (contractor && now <= deal.deadline) list.push(button('Взяти в роботу', 'acceptDeal', true))
      if (customer) list.push(button('Скасувати', 'cancelDeal'))
      break
    case 2:
      if (contractor && now <= deal.deadline) list.push(ask('Передати роботу', (text) => escrow.submitWork(id, text), 'Посилання на результат'))
      if (customer && now > deal.deadline) list.push(button('Повернути депозит', 'refundExpired', true))
      break
    case 3:
      if (customer) {
        list.push(button('Прийняти роботу', 'approveWork', true), el('button', { textContent: 'Підписати без газу', onclick: () => signApproval(id) }))
        if (now <= deal.timer) list.push(ask('Відкрити спір', (text) => escrow.openDispute(id, text), 'Причина спору'))
      }
      if (contractor && now > deal.timer) list.push(button('Отримати оплату без відповіді', 'claimAfterReview', true))
      break
    case 4:
      if (isArbiter && !customer && !contractor) list.push(ask('Вирішити спір', (share) => escrow.resolveDispute(id, Math.round(Number(share) * 100)), 'Частка виконавця, %', { type: 'number', min: 0, max: 100, step: '0.01' }))
      if ((customer || contractor) && now > deal.timer) list.push(button('Поділити навпіл', 'settleStaleDispute'))
  }
  return list
}

async function showDeals(now, isArbiter) {
  const total = Number(await escrow.dealCount())
  const offset = Math.max(0, total - shown)
  const deals = []
  for (let from = offset; from < total; from += 50) deals.push(...(await escrow.getDeals(from, Math.min(50, total - from))))
  $('more').hidden = offset === 0
  const texts = await Promise.all(deals.map((_, i) => fetch(`/api/events?deal=${offset + i + 1}`).then((r) => r.json())))
  const cards = deals.map((deal, i) => {
    const id = offset + i + 1
    const find = (event, field) => texts[i].entries.find((entry) => entry.event === event)?.args[field]
    const role = deal.customer === me ? 'ви замовник' : deal.contractor === me ? 'ви виконавець' : `${short(deal.customer)} → ${short(deal.contractor)}`
    const card = el('div', { className: 'deal' }, el('div', { className: 'row' }, el('strong', { textContent: `№ ${id}, ${money(deal.amount)}` }), el('span', { textContent: STATES[Number(deal.state)] })))
    const line = (text) => text && card.append(el('p', { textContent: text }))
    line(find('DealCreated', 'terms'))
    card.append(el('p', { className: 'muted', textContent: `${role}, здати до ${date(deal.deadline)}` }))
    const result = find('WorkSubmitted', 'result')
    const reason = find('DisputeOpened', 'reason')
    line(result && `Результат: ${result}`)
    line(reason && `Спір: ${reason}`)
    if (Number(deal.state) === 3) card.append(el('p', { className: 'muted', textContent: `Перевірка до ${date(deal.timer)}` }))
    if (Number(deal.state) === 4) card.append(el('p', { className: 'muted', textContent: `Рішення арбітра до ${date(deal.timer)}` }))
    const available = actions(id, deal, now, isArbiter)
    if (available.length) card.append(el('div', { className: 'row' }, ...available))
    return card
  }).reverse()
  $('deals').replaceChildren(...(cards.length ? cards : [el('p', { className: 'muted', textContent: 'Угод ще немає.' })]))
}

async function showProfile(isArbiter) {
  const [registered, balance, available] = await Promise.all([registry.isRegistered(me), token.balanceOf(me), escrow.withdrawable(me)])
  const parts = []
  if (registered) {
    const profile = await registry.profileOf(me)
    parts.push(el('h2', { textContent: profile.name }), el('p', { textContent: `Репутація ${profile.reputation}: успішно ${profile.succeeded}, порушень ${profile.failed}` }))
  } else {
    parts.push(el('h2', { textContent: 'Реєстрація' }), ask('Зареєструватися', (name) => registry.register(name), 'Ваше ім\'я', { maxLength: 32 }))
  }
  if (isArbiter) parts.push(el('p', { textContent: 'Ви арбітр платформи' }))
  parts.push(el('p', { textContent: `Баланс: ${money(balance)}` }), el('p', { textContent: `До виплати: ${money(available)}` }))
  const row = el('div', { className: 'row' })
  if (available > 0n) row.append(el('button', { className: 'main', textContent: 'Забрати кошти', onclick: () => send('Виплата', () => escrow.withdraw()) }))
  row.append(el('button', { textContent: 'Тестові токени', onclick: () => send('Тестові токени', () => token.faucet()) }))
  $('profile').replaceChildren(el('div', { className: 'side' }, ...parts, row))
  $('new').hidden = !registered
}

const EVENTS = {
  DealCreated: (a) => `Угода ${a.id}: внесено ${money(a.amount)}`, DealAccepted: (a) => `Угода ${a.id}: взято в роботу`,
  WorkSubmitted: (a) => `Угода ${a.id}: роботу передано`, DealCompleted: (a) => `Угода ${a.id}: завершено, виконавцю ${money(a.payout)}`,
  DisputeOpened: (a) => `Угода ${a.id}: відкрито спір`, DisputeResolved: (a) => `Угода ${a.id}: виконавцю ${money(a.toContractor)}, замовнику ${money(a.toCustomer)}`,
  DealCancelled: (a) => `Угода ${a.id}: скасовано`, DealRefunded: (a) => `Угода ${a.id}: депозит повернуто`,
  Withdrawn: (a) => `${short(a.user)} забирає ${money(a.amount)}`, UserRegistered: (a) => `Новий користувач: ${a.name}`,
  ReputationChanged: (a) => `${short(a.user)}: репутація ${a.reputation}`, Paused: () => 'Нові угоди зупинено', Unpaused: () => 'Роботу відновлено',
}

async function showHistory() {
  const { entries, healthy } = await (await fetch('/api/events')).json()
  const items = entries.filter((entry) => EVENTS[entry.event]).slice(-12).reverse().map((entry) => el('li', { textContent: `${EVENTS[entry.event](entry.args)} `, title: entry.tx }, el('span', { className: 'muted', textContent: `блок ${entry.block}` })))
  if (!healthy) items.unshift(el('li', { className: 'bad', textContent: 'Індексатор не має зв\'язку з мережею.' }))
  $('history').replaceChildren(...(items.length ? items : [el('li', { className: 'muted', textContent: 'Подій ще немає.' })]))
}

let running = null
let again = false
function refresh() {
  if (running) { again = true; return running }
  running = (async () => {
    do {
      again = false
      try {
        await showHistory()
        if (!me || $('profile').hidden) continue
        const [{ timestamp }, isArbiter] = await Promise.all([provider.getBlock('latest'), escrow.hasRole(await escrow.ARBITER_ROLE(), me)])
        await Promise.all([showProfile(isArbiter), showDeals(timestamp, isArbiter)])
      } catch (error) {
        console.error(error)
        notice('Не вдалося прочитати стан контракту. Перевірте з\'єднання з мережею.', 'bad')
      }
    } while (again)
    running = null
  })()
  return running
}

$('connect').onclick = connect
$('more').onclick = () => { shown += PAGE; refresh() }
$('create').onsubmit = (event) => {
  event.preventDefault()
  const form = event.target
  const { contractor, amount, days, terms } = Object.fromEntries(new FormData(form))
  const value = parseUnits(amount, 18)
  send('Нова угода', () => approvalFor(value), async () => {
    const { timestamp } = await provider.getBlock('latest')
    const tx = await escrow.createDeal(contractor, value, timestamp + Number(days) * 86_400 - 60, terms)
    form.reset()
    return tx
  })
}
$('relayForm').onsubmit = (event) => {
  event.preventDefault()
  const match = event.target.elements.message.value.trim().match(/^(\d+):(\d+):(0x[0-9a-fA-F]+)$/)
  if (!match) return notice('Рядок із підписом має неправильний формат.', 'bad')
  send('Прийняття за підписом', () => escrow.approveWorkBySig(match[1], match[2], match[3]))
}
window.ethereum?.on?.('accountsChanged', () => location.reload())
window.ethereum?.on?.('chainChanged', () => location.reload())
if (window.ethereum) await setup().catch((error) => notice(explain(error), 'bad'))
let seen = -1
const poll = async () => {
  const { next } = await fetch('/api/events').then((r) => r.json()).catch(() => ({ next: seen }))
  if (next !== seen && !busy) { seen = next; await refresh() }
}
await poll()
setInterval(poll, 3000)
