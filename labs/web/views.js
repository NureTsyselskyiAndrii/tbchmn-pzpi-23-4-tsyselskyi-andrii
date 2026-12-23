import { AbiCoder, getAddress, keccak256, parseEther } from '/ethers.js'
import { CASES, FEATURES, STATES, api, chain, code, config, date, el, ether, notice, number, percent, sha256, short, table, txLink, wallet } from '/lib.js'

const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className })
const section = (title, ...children) => el('section', {}, el('h2', { textContent: title }), ...children)
const muted = (textContent) => el('p', { className: 'muted', textContent })
const field = (label, input) => el('label', {}, label, input)
const values = (form) => Object.fromEntries(new FormData(form))
const domain = (contract) => ({ name: 'ValidatorReputation', version: '1', chainId: config.chainId, verifyingContract: config.contracts[contract] })
const range = (count) => Array.from({ length: count }, (_, i) => i)
const optional = (promise) => promise.catch(() => null)

async function validators() {
  const { stakes, selector } = chain
  const [count, total] = await Promise.all([stakes.validatorCount(), selector.totalWeight()])
  return Promise.all(range(Number(count)).map(async (i) => {
    const id = i + 1
    const [v, reputation, weight] = await Promise.all([stakes.validatorOf(id), selector.reputationOf(id), selector.weightOf(id)])
    return { id, owner: v.owner, stake: v.stakeGwei, status: Number(v.status), withdrawableAt: v.withdrawableAt, reputation: Number(reputation), share: total ? Number(weight * 1000000n / total) / 1000000 : 0 }
  }))
}

async function cases() {
  const count = Number(await chain.court.caseCount())
  const list = await Promise.all(range(count).map(async (i) => ({ id: i + 1, data: await chain.court.caseOf(i + 1) })))
  return list.reverse()
}

export async function network({ act }) {
  const { selector } = chain
  const [list, epoch, started, seedBlock, rounds] = await Promise.all([validators(), selector.currentEpoch(), selector.startedEpoch(), selector.seedBlock(), optional(api('rounds'))])
  const chances = new Map()
  if (rounds?.length) for (const v of (await optional(api(`rounds/${rounds[0].round}`)))?.validators ?? []) chances.set(v.id, v)
  const authors = seedBlock ? await Promise.all(range(8).map((slot) => selector.proposerOf(started, slot))) : []
  const free = authors.findIndex((id) => id === 0n)
  return [
    section(`Валідатори (${list.length})`, table(['№', 'Власник', 'Стан', 'Стейк', 'Репутація', 'Частка слотів', 'Прогноз збою'], list.map((v) => {
      const chance = chances.get(v.id)
      return [v.id, code(v.owner), STATES[v.status], ether(v.stake), number(v.reputation), percent(v.share), chance ? el('span', { className: chance.risky ? 'bad' : '', textContent: `${percent(chance.probability)}${chance.risky ? ', ризик' : ''}` }) : '–']
    }), [3, 4, 5, 6])),
    section('Вибір авторів блоків',
      el('p', { textContent: seedBlock ? `Поточна епоха ${epoch}, остання розпочата ${started}. Початок епохи також запускає оракул.` : `Поточна епоха ${epoch}, жодної ще не розпочато.` }),
      authors.length ? table(range(8).map((s) => `Слот ${s}`), [authors.map((id) => id ? `№ ${id}` : '–')]) : null,
      el('div', { className: 'row' },
        seedBlock && epoch === started ? el('span', { className: 'muted', textContent: `Епоху ${epoch} вже розпочато.` }) : button(`Почати епоху ${epoch}`, () => act('Початок епохи', ({ selector: s }) => s.startEpoch()), 'main'),
        free >= 0 ? button(`Вибрати автора слоту ${free}`, () => act(`Вибір автора слоту ${free}`, ({ selector: s }) => s.selectProposer(free))) : null)),
  ]
}

const factorValue = (name, value) => value === null ? 'немає' : name.includes('miss_') && !name.startsWith('longest') ? percent(value) : number(value, Math.abs(value) < 10 && value % 1 ? 2 : 0)

export async function decisions({ state, redraw }) {
  const rounds = await api('rounds')
  const known = rounds.filter((r) => r.status === 'confirmed')
  if (!known.length) return [section('Рішення моделі', muted('Оракул ще не записав жодного раунду. Почніть епоху на вкладці «Мережа».'))]
  state.round = known.some((r) => r.round === state.round) ? state.round : known[0].round
  const choose = el('select', { onchange: (e) => { state.round = Number(e.target.value); redraw() } }, ...known.map((r) => el('option', { value: r.round, textContent: `Раунд ${r.round}, епоха ${r.epoch}`, selected: r.round === state.round })))
  const data = await api(`rounds/${state.round}`)
  state.validator = data.validators.some((v) => v.id === state.validator) ? state.validator : [...data.validators].sort((a, b) => b.probability - a.probability)[0].id
  const v = data.validators.find((item) => item.id === state.validator)
  const pick = el('select', { onchange: (e) => { state.validator = Number(e.target.value); redraw() } }, ...data.validators.map((item) => el('option', { value: item.id, textContent: `Валідатор ${item.id}`, selected: item.id === v.id })))
  const changed = await chain.selector.queryFilter(chain.selector.filters.ReputationChanged(data.round, v.id), config.block)
  const applied = changed[0]?.args
  const top = Math.max(...v.factors.map((f) => Math.abs(f.effect)))
  const fact = (label, value, className = '') => el('div', {}, el('span', { className: 'muted', textContent: label }), el('b', { textContent: value, className }))
  return [
    section('Рішення моделі', el('div', { className: 'row' }, choose, pick),
      el('div', { className: 'facts' }, fact('Прогноз збою', percent(v.probability), v.risky ? 'bad' : 'good'), fact('Висновок', v.risky ? 'Ризик збою' : 'Збій малоймовірний'), fact('Цільова репутація', number(v.target)), fact('Репутація після обмеження', applied ? `${number(applied.previous)} → ${number(applied.applied)}` : 'без змін')),
      el('p', { textContent: `Упевненість: серед ${number(v.similar)} схожих прогнозів на перевірочних даних збій справді стався у ${percent(v.failed / v.similar)} (95 % інтервал ${percent(v.interval[0])}–${percent(v.interval[1])}).` }),
      muted(`Збій – щонайменше 5 пропусків голосування або подвійний підпис у наступних 20 епохах. Ризиком вважається прогноз від ${percent(data.threshold)}.`)),
    section('Головні чинники', el('p', { className: 'muted legend' }, el('span', {}, el('span', { className: 'key up' }), 'підвищує ризик'), el('span', {}, el('span', { className: 'key down' }), 'знижує ризик'), `середній прогноз ${percent(data.base_probability)}`),
      ...v.factors.map((f) => {
        const bar = el('div', { className: `bar ${f.effect > 0 ? 'up' : 'down'}`, title: number(f.effect, 3) })
        bar.style.width = `${Math.abs(f.effect) / top * 48}%`
        return el('div', { className: 'factor' }, el('span', { textContent: FEATURES[f.feature] ?? f.feature }), el('span', { className: 'num', textContent: factorValue(f.feature, f.value) }), el('div', { className: 'axis' }, bar))
      })),
    section('Запис у блокчейні', table(['Транзакція', 'Модель', 'Файл входу', 'Газ'], [[txLink(data.tx), el('span', {}, `${data.model_name} `, code(data.model)), code(data.input), number(data.gas)]], [3])),
  ]
}

async function verify(number, out) {
  out.className = 'muted'
  out.textContent = 'Перевіряємо…'
  try {
    const record = await chain.selector.roundOf(number)
    const response = await fetch(`/api/files/${record.inputHash}`)
    if (!response.ok) throw Object.assign(new Error(), { userMessage: 'Файл не знайдено в сховищі.' })
    const actual = await sha256(await response.arrayBuffer())
    if (actual !== record.inputHash) {
      out.className = 'bad'
      out.textContent = `Файл підмінено. У контракті ${short(record.inputHash)}, у файлі ${short(actual)}.`
      return
    }
    const again = await api(`rounds/${number}/recalculate`).catch((error) => {
      if (error.status === 404 || error.status === 422) return null
      throw error
    })
    if (!again) {
      out.textContent = 'Файл справжній. Оракул не має даних для повторного розрахунку.'
      return
    }
    const result = keccak256(AbiCoder.defaultAbiCoder().encode(['uint32[]', 'uint16[]'], [again.ids, again.targets]))
    const good = result === record.resultHash && again.model === record.modelHash
    out.className = good ? 'good' : 'bad'
    out.textContent = good ? 'Файл справжній, модель дає той самий результат.' : 'Файл справжній, але повторний розрахунок не збігся.'
  } catch (error) {
    out.className = 'bad'
    out.textContent = error.userMessage ?? 'Перевірку не виконано. Повторіть пізніше.'
  }
}

export async function audit() {
  const { selector } = chain
  const from = config.block
  const [rounds, registered, activated, revoked, oracles] = await Promise.all(['RoundSubmitted', 'ModelRegistered', 'ModelActivated', 'ModelRevoked', 'OracleReplaced'].map((name) => selector.queryFilter(name, from)))
  const names = new Map()
  await Promise.all(registered.map(async (e) => names.set(e.args.modelHash, (await optional(api(`models/${e.args.modelHash}`))))))
  const label = (hash) => { const card = names.get(hash); return el('span', {}, card ? `${card.name} v${card.version} ` : 'модель без файлу ', code(hash)) }
  const active = await selector.activeModel()
  const history = [...registered.map((e) => [e, 'зареєстровано модель']), ...activated.map((e) => [e, 'модель стала чинною']), ...revoked.map((e) => [e, 'модель відкликано']), ...oracles.map((e) => [e, 'призначено оракул'])].sort(([a], [b]) => b.blockNumber - a.blockNumber || b.index - a.index)
  const details = await Promise.all([...rounds].reverse().map(async (e) => ({ e, record: await selector.roundOf(e.args.round) })))
  return [
    section('Історія рішень', muted('Дані прочитано з подій і стану контракту ProposerSelector. Перевірка виконується у вашому браузері.'),
      details.length ? table(['Раунд', 'Час', 'Модель', 'Оракул', 'Транзакція', 'Файл входу', 'Цілісність'], details.map(({ e, record }) => {
        const out = el('span', {})
        return [e.args.round, date(record.submittedAt), label(record.modelHash), code(record.oracle), txLink(e.transactionHash), code(record.inputHash), el('div', {}, button('Перевірити', () => verify(Number(e.args.round), out)), ' ', out)]
      })) : muted('Раундів ще немає.')),
    section('Моделі та оракул', el('p', {}, 'Чинна модель: ', BigInt(active) ? label(active) : 'немає'), table(['Блок', 'Подія', 'Об\'єкт', 'Транзакція'], history.map(([e, text]) => [e.blockNumber, text, e.args.modelHash ? label(e.args.modelHash) : code(e.args.current), txLink(e.transactionHash)]))),
  ]
}

export async function mine({ act }) {
  if (!wallet.me) return [section('Мій валідатор', muted('Підключіть гаманець, щоб зареєструвати валідатора.'))]
  const [list, trials, credit, minimum, now] = await Promise.all([validators(), cases(), chain.stakes.credits(wallet.me), chain.stakes.MIN_STAKE(), chain.reader.getBlock('latest')])
  const own = list.filter((v) => v.owner === wallet.me)
  const register = el('form', { onsubmit: (e) => {
    e.preventDefault()
    const { stake } = values(e.target)
    act('Реєстрація валідатора', async ({ stakes, signer, me }) => {
      const proof = await signer.signTypedData(domain('StakeManager'), { Registration: [{ name: 'owner', type: 'address' }] }, { owner: me })
      return stakes.register(me, proof, { value: parseEther(stake) })
    })
  } }, field('Стейк, ETH', el('input', { name: 'stake', required: true, inputMode: 'decimal', pattern: '[0-9]+([.][0-9]{1,9})?', value: ether(minimum).split(' ')[0].replace(/\s/g, '').replace(',', '.') })), el('button', { className: 'main', textContent: 'Зареєструвати' }), muted('Гаманець попросить два підтвердження: підпис ключа і транзакцію зі стейком.'))
  const appealable = trials.filter(({ data }) => Number(data.status) === 1 && own.some((v) => v.id === Number(data.validatorId)))
  return [
    ...own.map((v) => section(`Валідатор ${v.id}`,
      table(['Стан', 'Стейк', 'Репутація', 'Частка слотів'], [[STATES[v.status], ether(v.stake), number(v.reputation), percent(v.share)]], [1, 2, 3]),
      v.withdrawableAt && v.status !== 5 ? el('p', { textContent: `Стейк можна забрати з ${date(v.withdrawableAt)}.` }) : null,
      el('div', { className: 'row' },
        v.status === 1 ? button('Почати вихід', () => act('Запит на вихід', ({ stakes }) => stakes.requestExit(v.id))) : null,
        v.status === 2 || v.status === 4 || v.status === 1 ? button('Забрати стейк', () => act('Виведення стейку', ({ stakes }) => stakes.withdraw(v.id))) : null))),
    ...appealable.map(({ id, data }) => section(`Апеляція у справі ${id}`, el('p', { textContent: `Валідатор ${data.validatorId}, подати можна до ${date(data.deadline)}.${Number(data.deadline) < now.timestamp ? ' Строк минув.' : ''}` }),
      el('form', { onsubmit: (e) => {
        e.preventDefault()
        const { text } = values(e.target)
        act('Апеляція', async ({ court, signer }) => {
          const signature = await signer.signMessage(`Апеляція у справі ${id}, валідатор ${data.validatorId}\n\n${text}`)
          const { hash } = await api('files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ caseId: id, validatorId: Number(data.validatorId), text, signature }) })
          return court.appeal(id, hash)
        })
      } }, field('Пояснення', el('textarea', { name: 'text', required: true, minLength: 10, maxLength: 2000, rows: 3 })), el('button', { className: 'main', textContent: 'Подати апеляцію' }), muted('Гаманець попросить два підтвердження: підпис пояснення і транзакцію.')))),
    own.length ? null : section('Новий валідатор', register),
    credit ? section('Нарахування', el('p', { textContent: `Доступно ${ether(credit / 10n ** 9n)}.` }), el('div', {}, button('Забрати', () => act('Виплата', ({ stakes }) => stakes.claim()), 'main'))) : null,
  ]
}

async function appealText(hash, out) {
  try {
    const response = await fetch(`/api/files/${hash}`)
    if (response.status === 404) { out.className = 'muted'; out.textContent = 'Файлу пояснення немає на цьому сервері.'; return }
    const bytes = await response.arrayBuffer()
    const good = await sha256(bytes) === hash
    out.className = good ? '' : 'bad'
    out.textContent = good ? `«${JSON.parse(new TextDecoder().decode(bytes)).text}» (хеш збігається)` : 'Файл апеляції змінено.'
  } catch {
    out.className = 'bad'
    out.textContent = 'Файл апеляції не знайдено.'
  }
}

export async function court({ act }) {
  const [list, now, base] = await Promise.all([cases(), chain.reader.getBlock('latest'), chain.court.BASE_PENALTY()])
  const report = el('form', { onsubmit: async (e) => {
    e.preventDefault()
    try {
      const { validatorId, first, firstSignature, second, secondSignature } = JSON.parse(await e.target.elements.file.files[0].text())
      act('Доказ подвійного підпису', ({ court: c }) => c.reportDoubleSign(validatorId, first, firstSignature, second, secondSignature))
    } catch {
      notice('Файл доказу не вдалося прочитати.', 'bad')
    }
  } }, field('Файл доказу (JSON)', el('input', { name: 'file', type: 'file', accept: '.json', required: true })), el('button', { className: 'main', textContent: 'Подати доказ' }))
  const open = list.map(({ id, data }) => {
    const status = Number(data.status)
    const out = el('p', {})
    const late = Number(data.deadline) < now.timestamp
    const resolve = el('form', { className: 'row', onsubmit: (e) => { e.preventDefault(); act('Рішення арбітра', ({ court: c }) => c.resolveAppeal(id, Math.round(Number(values(e.target).penalty) * 100))) } },
      field('Штраф, %', el('input', { name: 'penalty', type: 'number', min: 0, max: Number(base) / 100, step: 0.01, value: 10, required: true })), el('button', { className: 'main', textContent: 'Ухвалити рішення' }))
    if (BigInt(data.appealHash)) appealText(data.appealHash, out)
    return el('div', { className: 'case' }, el('div', { className: 'row' }, el('h3', { textContent: `Справа ${id}, валідатор ${data.validatorId}` }), el('span', { className: 'muted', textContent: CASES[status] })),
      el('p', {}, 'Повідомник ', code(data.reporter), status < 3 ? `, строк до ${date(data.deadline)}` : ''), BigInt(data.appealHash) ? out : null,
      status === 2 && !late ? (wallet.roles.arbiter ? resolve : muted('Рішення ухвалює арбітр.')) : null,
      (status === 1 || status === 2) && late ? button('Стягнути базовий штраф', () => act('Завершення справи', ({ court: c }) => c.finalize(id))) : null)
  })
  return [section('Справи', ...(open.length ? open : [muted('Справ немає.')])), section('Повідомити про подвійний підпис', report)]
}

export async function manage({ act }) {
  const { selector, stakes } = chain
  const [paused, stakePaused, oracle, active, registered] = await Promise.all([selector.paused(), stakes.paused(), selector.oracle(), selector.activeModel(), selector.queryFilter('ModelRegistered', config.block)])
  const list = await Promise.all(registered.map(async (e) => ({ hash: e.args.modelHash, ...(await selector.modelOf(e.args.modelHash)).toObject(), card: await optional(api(`models/${e.args.modelHash}`)) })))
  const pauseRow = (title, value, name) => el('div', { className: 'row' }, el('span', { textContent: `${title}: ${value ? 'зупинено' : 'працює'}` }), button(value ? 'Відновити' : 'Зупинити', () => act(value ? 'Відновлення' : 'Аварійна зупинка', (c) => value ? c[name].unpause() : c[name].pause())))
  return [
    section('Аварійна зупинка', pauseRow('Прийом рішень оракула', paused, 'selector'), pauseRow('Реєстрація і внесення стейку', stakePaused, 'stakes')),
    section('Моделі', table(['Версія', 'Хеш', 'Зареєстровано', 'Тест: PR AUC', ''], list.map((m) => [m.card ? `${m.card.name} v${m.card.version}` : 'модель без файлу', code(m.hash), date(m.registeredAt), m.card?.card ? number(m.card.card.metrics['PR AUC'], 3) : '–',
      m.revoked ? 'відкликано' : m.hash === active ? el('div', { className: 'row' }, 'чинна', button('Відкликати', () => act('Відкликання моделі', ({ selector: s }) => s.revokeModel(m.hash)))) : button('Увімкнути', () => act('Активація моделі', ({ selector: s }) => s.activateModel(m.hash)))]), [3])),
    section('Оракул', el('p', {}, 'Адреса ', code(oracle)), el('form', { onsubmit: (e) => {
      e.preventDefault()
      const { address } = values(e.target)
      act('Заміна оракула', ({ selector: s }) => s.replaceOracle(getAddress(address)))
    } }, field('Нова адреса', el('input', { name: 'address', required: true, pattern: '0x[0-9a-fA-F]{40}', placeholder: '0x…' })), el('button', { textContent: 'Замінити' }))),
  ]
}

const ACTIONS = { round: 'раунд', epoch: 'епоха', tx: 'транзакція', gas: 'газ', count: 'кількість', what: 'запит', attempt: 'спроба', retry_in: 'повтор через, с', allowed_from: 'дозволено з епохи', validators: 'валідаторів', model: 'модель', input: 'вхід', block: 'блок', address: 'адреса', network: 'мережа', features: 'ознаки', problems: 'причини', error: 'помилка', same_input: 'той самий вхід' }
const readable = (text) => text.replace(/^\w+/, (name) => FEATURES[name] ?? name)
const detail = (data) => Object.entries(data).filter(([, v]) => v !== null).map(([k, v]) => `${ACTIONS[k] ?? k} ${typeof v === 'string' && v.length > 40 && v.startsWith('0x') ? short(v) : typeof v === 'object' ? Object.entries(v).map(([a, b]) => Array.isArray(v) ? readable(b) : `${FEATURES[a] ?? a} ${b}`).join(', ') : v}`).join(', ')
const logRow = (row) => el('li', {}, el('span', { className: 'muted', textContent: new Date(row.at).toLocaleTimeString('uk') }), el('span', { className: row.level === 'info' ? '' : 'bad' }, `${row.action}${Object.keys(row.detail).length ? ': ' : ''}${detail(row.detail)}`))

function driftChart(rounds, name, limit) {
  const points = rounds.map((r) => [r.round, r.drift[name]])
  const W = 520, H = 190, L = 44, B = 28
  const top = Math.max(limit * 1.25, ...points.map(([, v]) => v * 1.1))
  const x = (i) => L + (points.length > 1 ? i / (points.length - 1) : 0.5) * (W - L - 14)
  const y = (v) => 8 + (1 - v / top) * (H - B - 8)
  const svg = (tag, attributes, text) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v); if (text !== undefined) node.textContent = text; return node }
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Дрейф ознаки ${FEATURES[name]} за раундами` })
  for (const v of [0, top / 2, top]) root.append(svg('line', { x1: L, x2: W, y1: y(v), y2: y(v), class: 'grid' }), svg('text', { x: 0, y: y(v) + 4 }, number(v, 2)))
  root.append(svg('line', { x1: L, x2: W, y1: y(limit), y2: y(limit), class: 'limit' }), svg('polyline', { points: points.map(([, v], i) => `${x(i)},${y(v)}`).join(' '), class: 'line' }))
  const every = Math.ceil(points.length / 10)
  points.forEach(([round, v], i) => { root.append(svg('circle', { cx: x(i), cy: y(v), r: 4, class: v > limit ? 'dot over' : 'dot' })); if (i % every === 0) root.append(svg('text', { x: x(i) - 4, y: H - 8 }, round)) })
  return root
}

export async function monitor({ state, redraw, onLeave }) {
  const [oracle, alerts, rounds] = await Promise.all([api('oracle'), api('alerts'), api('rounds')])
  const log = el('ul', { className: 'log' }, ...oracle.journal.map(logRow))
  const stream = new EventSource(`/api/stream?after=${oracle.journal[0]?.id ?? 0}`)
  stream.onmessage = ({ data }) => {
    const row = JSON.parse(data)
    log.prepend(logRow(row))
    while (log.children.length > 100) log.lastChild.remove()
    if (['Раунд записано', 'Виявлено дрейф даних', 'Вхідні дані відхилено'].includes(row.action)) redraw()
  }
  onLeave(() => stream.close())
  let drift = muted('З\'явиться після першого раунду навченої моделі.')
  if (rounds.length) {
    const { drift_limits: limits } = await api(`models/${rounds[0].model}`)
    const names = Object.keys(limits)
    state.feature ??= names.reduce((a, b) => rounds[0].drift[a] / limits[a] > rounds[0].drift[b] / limits[b] ? a : b)
    drift = el('div', {}, el('select', { onchange: (e) => { state.feature = e.target.value; redraw() } }, ...names.map((n) => el('option', { value: n, textContent: FEATURES[n], selected: n === state.feature }))), driftChart([...rounds].reverse().slice(-30), state.feature, limits[state.feature]), muted('PSI за останні п\'ять вимірів, за віссю – раунди. Пунктир – межа сповіщення.'))
  }
  const names = { new: 'чекають', working: 'виконуються', done: 'виконано', skipped: 'пропущено', rejected: 'відхилено', failed: 'помилка' }
  return [el('div', { className: 'columns' },
    el('main', {}, section('Оракул', el('p', { className: oracle.alive ? 'good' : 'bad', textContent: oracle.alive ? 'Працює' : 'Не відповідає' }), el('p', { textContent: `Останній оброблений блок ${oracle.cursor ?? '–'}. Події: ${Object.entries(oracle.events).map(([k, v]) => `${names[k]} ${v}`).join(', ') || 'ще немає'}.` })), section('Дрейф даних', drift), section('Сповіщення', alerts.length ? el('ul', { className: 'log' }, ...alerts.map(logRow)) : muted('Сповіщень немає.'))),
    section('Журнал у реальному часі', log))]
}
