import { blockHash, mine, parseBlock, type Block } from './block.ts'
import { Blockchain } from './chain.ts'
import type { ChainConfig } from './config.ts'
import { Mempool } from './mempool.ts'
import { txId, type Transaction } from './transaction.ts'

export type Status = {
  name: string
  url: string
  online: boolean
  height: number
  work: number
  difficulty: number
  tip: string
  mempool: number
  peers: string[]
}

export type Event = { time: number; text: string }

const TIMEOUT_MS = 3000

export class Node {
  readonly name: string
  readonly url: string
  readonly chain: Blockchain
  readonly mempool: Mempool
  readonly peers = new Set<string>()
  readonly events: Event[] = []
  online = true
  private mining = false

  constructor(name: string, url: string, config: ChainConfig, file: string | null = null) {
    this.name = name
    this.url = url
    this.chain = new Blockchain(config, file)
    this.mempool = new Mempool(this.chain)
  }

  status(): Status {
    const { chain } = this
    return {
      name: this.name,
      url: this.url,
      online: this.online,
      height: chain.tip.header.height,
      work: chain.work,
      difficulty: chain.tip.header.difficulty,
      tip: chain.tip.hash,
      mempool: this.mempool.list.length,
      peers: [...this.peers],
    }
  }

  log(text: string): void {
    this.events.push({ time: Date.now(), text })
    if (this.events.length > 200) this.events.shift()
    console.log(`${new Date().toISOString().slice(11, 23)} [${this.name}] ${text}`)
  }

  addPeer(url: string): void {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:') throw new Error('Адреса сусіда має починатися з http://')
    if (parsed.origin !== this.url) this.peers.add(parsed.origin)
  }

  submit(tx: Transaction, sender?: string): string {
    const id = txId(tx)
    if (sender && (this.mempool.has(id) || this.chain.heightOf(id) !== undefined)) return id
    this.mempool.add(tx)
    this.log(`Транзакція ${id.slice(0, 12)} у черзі, сума ${tx.amount}, комісія ${tx.fee}`)
    this.broadcast('/p2p/transactions', tx, sender)
    return id
  }

  async mineBlock(address: string): Promise<Block | null> {
    if (this.mining) throw new Error('Вузол уже майнить')
    this.mining = true
    try {
      const transactions = this.mempool.select(address)
      const header = this.chain.nextHeader(transactions)
      const found = await mine(header, () => this.chain.tip.hash !== header.prevHash)
      if (!found) return null
      if (this.chain.tip.hash !== header.prevHash) return null
      const block: Block = { header: found, hash: blockHash(found), transactions }
      this.chain.add(block)
      this.mempool.rebuild()
      this.log(`Знайдено блок ${header.height} ${block.hash.slice(0, 12)}, транзакцій ${transactions.length}`)
      this.broadcast('/p2p/blocks', block)
      return block
    } finally {
      this.mining = false
    }
  }

  async receiveBlock(block: Block, sender: string): Promise<void> {
    const { chain } = this
    if (chain.blocks[block.header.height]?.hash === block.hash) return
    if (block.header.prevHash === chain.tip.hash) {
      chain.add(block)
      this.mempool.rebuild()
      this.log(`Отримано блок ${block.header.height} ${block.hash.slice(0, 12)}`)
      this.broadcast('/p2p/blocks', block, sender)
      return
    }
    if (!this.peers.has(sender) || block.header.height < chain.tip.header.height) return
    this.log(`Блок ${block.header.height} ${block.hash.slice(0, 12)} з іншої гілки, порівнюю ланцюги`)
    await this.syncWith(sender)
  }

  async sync(): Promise<boolean> {
    let changed = false
    for (const peer of this.peers) changed = (await this.syncWith(peer)) || changed
    return changed
  }

  async syncWith(peer: string): Promise<boolean> {
    if (!this.online) return false
    try {
      const status = (await this.request(peer, '/p2p/status')) as Status
      if (status.work <= this.chain.work) return false
      const blocks = ((await this.request(peer, '/p2p/chain')) as unknown[]).map(parseBlock)
      const before = this.chain.tip
      const mineWork = this.chain.work
      const returned = this.chain.replace(blocks)
      if (!returned) return false
      this.mempool.rebuild(returned)
      const reorganized = this.chain.blocks[before.header.height]?.hash !== before.hash
      this.log(
        `${reorganized ? 'Перехід на іншу гілку' : 'Синхронізовано'}: блок ${this.chain.tip.header.height}, ` +
          `робота ${mineWork} → ${this.chain.work}, повернуто в чергу ${returned.length}`,
      )
      this.broadcast('/p2p/blocks', this.chain.tip, peer)
      for (const tx of returned) this.broadcast('/p2p/transactions', tx)
      return true
    } catch (error) {
      this.log(`Синхронізація з ${peer} не вдалася: ${(error as Error).message}`)
      return false
    }
  }

  async neighbours(): Promise<(Status | { url: string; error: string })[]> {
    return Promise.all(
      [...this.peers].map(async (url) => {
        try {
          return (await this.request(url, '/status')) as Status
        } catch {
          return { url, error: 'недоступний' }
        }
      }),
    )
  }

  private broadcast(path: string, body: unknown, except?: string): void {
    if (!this.online) return
    for (const peer of this.peers) {
      if (peer !== except) this.request(peer, path, body).catch(() => undefined)
    }
  }

  private async request(peer: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(peer + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-node-url': this.url },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = (await response.json()) as { error?: string }
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`)
    return data
  }
}
