import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { genesis, type BlockHeader } from './block.ts'
import { configFromEnv } from './config.ts'
import { createWallet, type Wallet } from './crypto.ts'
import { LightClient, type InclusionProof } from './light.ts'
import { createTransaction } from './transaction.ts'

const HELP = `Використання: npm run cli -- <команда> [аргументи] [--node http://127.0.0.1:4001]

  wallet <ім'я>                      створити гаманець у wallets/
  send <від> <кому> <сума> [комісія] підписати й надіслати транзакцію
  mine <ім'я> [кількість]            намайнити блоки
  chain                              показати ланцюг
  mempool                            показати чергу
  balance <ім'я або адреса>          показати баланс
  verify                             перевірити весь ланцюг
  proof <id транзакції>              перевірити транзакцію легким клієнтом
  peer <url>                         додати сусіда
  sync                               синхронізуватися з мережею
  offline | online                   від'єднати або під'єднати вузол
  status                             стан вузла та його сусідів`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { node: { type: 'string', default: 'http://127.0.0.1:4001' } },
})
const [command, ...args] = positionals

async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(values.node + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  const data = (await response.json()) as any
  if (!response.ok) throw new Error(data.error)
  return data
}

const walletFile = (name: string) => {
  if (!/^[\p{L}\d_-]+$/u.test(name ?? '')) throw new Error('Вкажіть ім\'я гаманця: літери, цифри, «-» або «_»')
  return `wallets/${name}.json`
}

function loadWallet(name: string): Wallet {
  if (!existsSync(walletFile(name))) throw new Error(`Немає гаманця ${name}`)
  return JSON.parse(readFileSync(walletFile(name), 'utf8'))
}

const resolveAddress = (value: string) => (/^[0-9a-f]{40}$/.test(value ?? '') ? value : loadWallet(value).address)

const commands: Record<string, () => Promise<unknown>> = {
  async wallet() {
    const file = walletFile(args[0])
    if (existsSync(file)) throw new Error(`Гаманець ${args[0]} уже є`)
    const wallet = createWallet()
    mkdirSync('wallets', { recursive: true })
    writeFileSync(file, JSON.stringify(wallet, null, 2), { mode: 0o600 })
    return `Гаманець ${args[0]}: ${wallet.address}`
  },
  async send() {
    const wallet = loadWallet(args[0])
    const { nonce } = await api(`/accounts/${wallet.address}`)
    const tx = createTransaction(wallet, resolveAddress(args[1]), Number(args[2]), Number(args[3] ?? 1), nonce)
    return `Прийнято: ${(await api('/transactions', tx)).id}`
  },
  async mine() {
    const address = resolveAddress(args[0])
    for (let i = 0; i < Number(args[1] ?? 1); i++) {
      const { header, hash, transactions } = await api('/mine', { address })
      console.log(`Блок ${header.height}  ${hash}  складність ${header.difficulty}  транзакцій ${transactions.length}`)
    }
  },
  async chain() {
    return (await api<any[]>('/chain'))
      .map(({ header, hash, transactions }) => `${String(header.height).padStart(4)}  ${hash.slice(0, 20)}  ← ${header.prevHash.slice(0, 12)}  складність ${header.difficulty}  транзакцій ${transactions.length}`)
      .join('\n')
  },
  async mempool() {
    const list = await api<any[]>('/mempool')
    return list.map((tx) => `${tx.id.slice(0, 20)}  сума ${tx.amount}  комісія ${tx.fee}  nonce ${tx.nonce}`).join('\n') || 'Черга порожня'
  },
  async balance() {
    const account = await api(`/accounts/${resolveAddress(args[0])}`)
    return `${account.address}: ${account.balance}, наступний nonce ${account.nonce}`
  },
  async verify() {
    const verdict = await api('/verify')
    return verdict.ok ? `Ланцюг коректний, блоків ${verdict.blocks}` : `Помилка в блоці ${verdict.height}: ${verdict.error}`
  },
  async proof() {
    const headers = await api<BlockHeader[]>('/headers')
    const client = new LightClient(headers, genesis(configFromEnv(process.env)).hash)
    const claim = await api<InclusionProof>(`/proof/${args[0]}`)
    if (claim.id !== args[0]) throw new Error('Вузол відповів про іншу транзакцію')
    const confirmations = client.confirmations(claim)
    return confirmations > 0
      ? `Транзакція входить у блок ${claim.height}, підтверджень ${confirmations}, хешів у доказі ${claim.proof.length}`
      : 'Доказ хибний'
  },
  peer: () => api('/peers', { url: args[0] }),
  sync: () => api('/sync', {}),
  offline: () => api('/connection', { online: false }),
  online: () => api('/connection', { online: true }),
  async status() {
    return (await api<any[]>('/network'))
      .map((n) => (n.error ? `${n.url}: ${n.error}` : `${n.name}  ${n.url}  ${n.online ? 'у мережі' : 'від\'єднано'}  блок ${n.height}  робота ${n.work}  вершина ${n.tip.slice(0, 16)}  черга ${n.mempool}`))
      .join('\n')
  },
}

try {
  const run = Object.hasOwn(commands, command ?? '') ? commands[command] : null
  const result = run ? await run() : HELP
  if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2))
} catch (error) {
  console.error(`Помилка: ${(error as Error).message}`)
  process.exitCode = 1
}
