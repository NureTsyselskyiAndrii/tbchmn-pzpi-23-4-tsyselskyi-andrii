import { BrowserProvider, Contract, Interface, JsonRpcProvider, formatEther, getAddress, id as keccakText } from '/ethers.js'

export const $ = (name) => document.getElementById(name)
export const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children.filter((c) => c !== null && c !== undefined)); return node }
export async function api(path, options) {
  const response = await fetch(`/api/${path}`, options)
  if (!response.ok) throw Object.assign(new Error(path), { status: response.status, userMessage: (await response.json().catch(() => ({}))).detail ?? 'Сервер не відповідає.' })
  return response.json()
}

export const config = await api('config')
export const networkName = config.chainId === 11155111 ? 'Sepolia' : `Локальна мережа ${config.chainId}`
const codecs = Object.values(config.abis).map((abi) => new Interface(abi))
const reader = new JsonRpcProvider(config.rpc, config.chainId, { staticNetwork: true, batchMaxCount: 10 })
export const at = (name, runner = reader) => new Contract(config.contracts[name], config.abis[name], runner)
export const chain = { selector: at('ProposerSelector'), stakes: at('StakeManager'), court: at('SlashingCourt'), reader }

export const STATES = ['–', 'Активний', 'Виходить', 'Заморожено', 'Оштрафовано', 'Виведено']
export const CASES = ['–', 'Відкрито', 'Апеляція', 'Штраф', 'Закрито']
export const FEATURES = {
  miss_3: 'Пропуски за 3 епохи', miss_10: 'Пропуски за 10 епох', miss_50: 'Пропуски за 50 епох', miss_200: 'Пропуски за 200 епох', miss_trend: 'Зростання пропусків',
  longest_miss_50: 'Найдовша серія пропусків', since_miss: 'Епох від останнього пропуску', block_miss_200: 'Пропущені блоки', double_signs_200: 'Подвійні підписи', since_double_sign: 'Епох від подвійного підпису',
  delay_mean_50: 'Середня затримка, с', delay_std_50: 'Розкид затримки, с', delay_trend: 'Зміна затримки', peers_mean_50: 'Середня кількість пірів', peers_trend: 'Зміна кількості пірів',
  client_lag: 'Епох без оновлення клієнта', operator_miss_50: 'Пропуски оператора', client_miss_5: 'Пропуски інших із тим самим клієнтом',
}
export const number = (value, digits = 0) => Number(value).toLocaleString('uk', { maximumFractionDigits: digits, minimumFractionDigits: digits })
export const percent = (value, digits = 1) => `${number(value * 100, digits)} %`
export const ether = (gwei) => `${number(formatEther(BigInt(gwei) * 10n ** 9n), 4)} ETH`
export const date = (seconds) => new Date(Number(seconds) * 1000).toLocaleString('uk', { dateStyle: 'short', timeStyle: 'medium' })
export const short = (value) => `${value.slice(0, 8)}…${value.slice(-6)}`
export const code = (value) => el('code', { textContent: short(value), title: value })
export const txLink = (hash) => config.chainId === 11155111
  ? el('a', { href: `https://eth-sepolia.blockscout.com/tx/${hash}`, target: '_blank', rel: 'noopener', textContent: short(hash), title: hash })
  : code(hash)
export const table = (heads, rows, numeric = []) => el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...heads.map((h, i) => el('th', { textContent: h, className: numeric.includes(i) ? 'num' : '' })))), el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((cell, i) => el('td', { className: numeric.includes(i) ? 'num' : '' }, cell instanceof Node ? cell : String(cell))))))))

export const ERRORS = {
  AccessControlUnauthorizedAccount: () => 'Ваш акаунт не має потрібної ролі.',
  EnforcedPause: () => 'Дію тимчасово зупинено оператором.', ExpectedPause: () => 'Паузу вже знято.',
  StakeTooSmall: ([, minimum]) => `Стейк замалий, потрібно щонайменше ${number(formatEther(minimum), 4)} ETH.`,
  StakeNotWholeGwei: () => 'Стейк має бути кратним 1 gwei.',
  SignerAlreadyUsed: () => 'Цей ключ підпису вже зареєстровано.', InvalidSignerProof: () => 'Підпис не належить указаному ключу.',
  NotValidatorOwner: () => 'Це може зробити лише власник валідатора.', WrongStatus: ([, state]) => `Дія неможлива у стані «${STATES[Number(state)]}».`,
  StakeStillLocked: ([, time]) => `Стейк можна забрати ${date(time)}.`, NothingToClaim: () => 'Для вас немає нарахувань.',
  EpochAlreadyStarted: () => 'Цю епоху вже розпочато.', EpochNotStarted: () => 'Спершу почніть епоху.', SeedNotReady: () => 'Зерно ще не готове, зачекайте на наступний блок.',
  SeedExpired: () => 'Зерно застаріло, почніть нову епоху.', ProposerAlreadySelected: () => 'Автора цього слоту вже вибрано.', NoActiveValidators: () => 'Немає активних валідаторів.',
  SameBlock: () => 'Обидва підписи стосуються одного блоку, порушення немає.', DifferentSlots: () => 'Підписи стосуються різних слотів, порушення немає.',
  InvalidSignature: () => 'Підпис не належить цьому валідатору.', EvidenceTooOld: () => 'Доказ застарів.', EvidenceFromFuture: () => 'Епоха доказу ще не настала.', EvidenceAlreadyUsed: () => 'Цей доказ уже використано.',
  WrongCaseStatus: ([, state]) => `Справа вже у стані «${CASES[Number(state)]}».`, DeadlinePassed: ([, time]) => `Строк минув ${date(time)}.`, DeadlineNotPassed: ([, time]) => `Дія стане доступною ${date(time)}.`,
  PenaltyTooHigh: ([, max]) => `Штраф не може перевищувати ${Number(max) / 100} %.`, ArbiterIsParty: () => 'Арбітр не може судити власну справу.',
  ModelAlreadyRegistered: () => 'Цю модель уже зареєстровано.', ModelNotRegistered: () => 'Спершу зареєструйте модель.', ModelAlreadyRevoked: () => 'Модель відкликано.', ZeroAddress: () => 'Адреса порожня.',
  CapacityExceeded: () => 'Вільних місць для валідаторів немає.',
}

export function explain(error) {
  if (error.code === 'ACTION_REJECTED' || error.code === 4001) return 'Ви відхилили запит у гаманці.'
  if (error.code === 'INSUFFICIENT_FUNDS') return 'Недостатньо ETH для стейку та газу.'
  for (const data of [error.data, error.info?.error?.data, error.info?.error?.data?.data, error.error?.data, error.info?.error?.data?.originalError?.data]) {
    if (typeof data !== 'string' || data.length < 10) continue
    for (const codec of codecs) {
      const parsed = codec.parseError(data)
      if (parsed && ERRORS[parsed.name]) return ERRORS[parsed.name](parsed.args)
    }
  }
  if (error.userMessage) return error.userMessage
  if (error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error instanceof TypeError) return 'Мережа недоступна. Перевірте з\'єднання і повторіть.'
  return 'Дію не виконано. Перевірте гаманець і спробуйте ще раз.'
}

export function notice(text, kind = '', hash) {
  $('notice').replaceChildren(text, ...(hash ? [' ', txLink(hash)] : []))
  $('notice').className = kind
}

export const wallet = { signer: null, me: null, roles: {}, chainOk: false }
const ROLE = (name) => keccakText(name)

export async function loadWallet() {
  Object.assign(wallet, { signer: null, me: null, roles: {}, chainOk: false })
  if (!window.ethereum) return
  const provider = new BrowserProvider(window.ethereum, 'any')
  const [account] = await provider.send('eth_accounts', [])
  if (!account) return
  wallet.me = getAddress(account)
  wallet.chainOk = Number((await provider.getNetwork()).chainId) === config.chainId
  if (!wallet.chainOk) return
  wallet.signer = await provider.getSigner()
  const { selector, stakes, court } = chain
  const admin = `0x${'0'.repeat(64)}`
  const [isAdmin, models, pauser, arbiter] = await Promise.all([selector.hasRole(admin, wallet.me), selector.hasRole(ROLE('MODEL_ADMIN_ROLE'), wallet.me), selector.hasRole(ROLE('PAUSER_ROLE'), wallet.me), court.hasRole(ROLE('ARBITER_ROLE'), wallet.me)])
  const count = Number(await stakes.validatorCount())
  const owners = await Promise.all(Array.from({ length: count }, (_, i) => stakes.validatorOf(i + 1)))
  wallet.roles = { admin: isAdmin, models, pauser, arbiter, owner: owners.some((v) => v.owner === wallet.me) }
}

export async function connect() {
  if (!window.ethereum) return notice('MetaMask не знайдено. Установіть розширення і перезавантажте сторінку.', 'bad')
  try {
    await window.ethereum.request({ method: 'eth_requestAccounts' })
  } catch (error) {
    notice(explain(error), 'bad')
  }
}

export async function switchNetwork() {
  try {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${config.chainId.toString(16)}` }] })
  } catch {
    notice(`Не вдалося перемкнути мережу. Виберіть «${networkName}» у MetaMask.`, 'bad')
  }
}

export const sha256 = async (bytes) => `0x${[...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('')}`

const state = { busy: false }
export const isBusy = () => state.busy
export async function send(title, build, after) {
  if (state.busy) return
  if (!wallet.signer) return notice('Підключіть гаманець.', 'bad')
  state.busy = true
  document.querySelectorAll('button').forEach((button) => (button.disabled = true))
  try {
    notice(`${title}: підтвердьте в гаманці`)
    const tx = await build({ selector: at('ProposerSelector', wallet.signer), stakes: at('StakeManager', wallet.signer), court: at('SlashingCourt', wallet.signer), signer: wallet.signer, me: wallet.me })
    notice(`${title}: очікує підтвердження`, '', tx.hash)
    await tx.wait()
    notice(`${title}: підтверджено`, 'good', tx.hash)
  } catch (error) {
    notice(`${title}: помилка. ${explain(error)}`, 'bad')
  } finally {
    state.busy = false
    document.querySelectorAll('button').forEach((button) => (button.disabled = false))
  }
  await after()
}
