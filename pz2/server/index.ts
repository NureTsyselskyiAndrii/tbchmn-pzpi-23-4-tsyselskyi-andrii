import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { Interface, JsonRpcProvider } from 'ethers'

const network = process.env.DEPLOYMENT ?? 'localhost'
const port = Number(process.env.PORT ?? 3000)
const rpc = process.env.RPC_URL ?? (network === 'localhost' ? 'http://127.0.0.1:8545' : 'https://ethereum-sepolia-rpc.publicnode.com')
const RANGE = 2000
const REORG_DEPTH = 12

const deployment = JSON.parse(readFileSync(`deployments/${network}.json`, 'utf8'))
const names = ['Escrow', 'UserRegistry', 'PaymentToken']
const abis = Object.fromEntries(names.map((name) => [name, JSON.parse(readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, 'utf8')).abi]))
const tracked = new Map<string, { name: string; codec: Interface }>(
  ['Escrow', 'UserRegistry'].map((name) => [deployment.contracts[name].address.toLowerCase(), { name, codec: new Interface(abis[name]) }]),
)
const provider = new JsonRpcProvider(rpc, deployment.chainId, { staticNetwork: true })

type Entry = { block: number; index: number; tx: string; event: string; args: Record<string, string> }
type Store = { escrow: string; next: number; entries: Entry[] }

const file = `data/${network}.json`
const empty = (): Store => ({ escrow: deployment.contracts.Escrow.address, next: deployment.block, entries: [] })
let store = empty()
try {
  const saved: Store = JSON.parse(readFileSync(file, 'utf8'))
  if (saved.escrow === store.escrow) store = saved
} catch {
  mkdirSync('data', { recursive: true })
}

async function index(): Promise<void> {
  const latest = await provider.getBlockNumber()
  if (latest + 1 < store.next - REORG_DEPTH) store = empty()
  let from = Math.max(deployment.block, store.next - REORG_DEPTH)
  while (from <= latest) {
    const to = Math.min(from + RANGE - 1, latest)
    const logs = await provider.getLogs({ address: [...tracked.keys()], fromBlock: from, toBlock: to })
    const fresh = logs.flatMap((log): Entry[] => {
      const parsed = tracked.get(log.address.toLowerCase())!.codec.parseLog(log)
      if (!parsed) return []
      const args = Object.fromEntries(parsed.fragment.inputs.map((input, i) => [input.name, String(parsed.args[i])]))
      return [{ block: log.blockNumber, index: log.index, tx: log.transactionHash, event: parsed.name, args }]
    })
    store.entries = [...store.entries.filter((entry) => entry.block < from), ...fresh]
    store.next = to + 1
    from = to + 1
  }
  writeFileSync(`${file}.tmp`, JSON.stringify(store))
  renameSync(`${file}.tmp`, file)
}

let healthy = true
async function loop(): Promise<void> {
  try {
    await index()
    healthy = true
  } catch (error) {
    if (healthy) console.error(`Індексатор: ${(error as Error).message}`)
    healthy = false
  }
  setTimeout(loop, network === 'localhost' ? 1000 : 12_000)
}

const assets: Record<string, [string, string]> = {
  '/': ['web/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['web/style.css', 'text/css; charset=utf-8'],
  '/ethers.js': ['node_modules/ethers/dist/ethers.min.js', 'text/javascript; charset=utf-8'],
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const json = (value: unknown) => response.setHeader('content-type', 'application/json; charset=utf-8').end(JSON.stringify(value))
  if (url.pathname === '/api/config') return json({ ...deployment, abis })
  if (url.pathname === '/api/events') {
    const deal = url.searchParams.get('deal')
    const entries = deal === null ? store.entries.slice(-50) : store.entries.filter((entry) => entry.args.id === deal)
    return json({ healthy, next: store.next, total: store.entries.length, entries })
  }
  const asset = assets[url.pathname]
  if (!asset) return response.writeHead(404).end()
  response.setHeader('content-type', asset[1]).end(readFileSync(asset[0]))
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}, мережа ${network}`))

await loop()
