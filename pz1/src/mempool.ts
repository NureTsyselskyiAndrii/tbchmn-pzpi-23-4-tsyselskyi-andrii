import type { Blockchain } from './chain.ts'
import { createCoinbase, signatureError, txId, txSize, type Transaction } from './transaction.ts'

export class Mempool {
  private items = new Map<string, Transaction>()
  private chain: Blockchain

  constructor(chain: Blockchain) {
    this.chain = chain
  }

  get list(): Transaction[] {
    return [...this.items.values()]
  }

  has(id: string): boolean {
    return this.items.has(id)
  }

  nextNonce(address: string): number {
    return this.pendingState().nonce(address)
  }

  check(tx: Transaction): string[] {
    const errors: string[] = []
    const id = txId(tx)
    const signature = signatureError(tx)
    if (signature) errors.push(signature)
    if (this.items.has(id)) errors.push('Транзакція вже є в черзі')
    const height = this.chain.heightOf(id)
    if (height !== undefined) errors.push(`Транзакція вже підтверджена в блоці ${height}`)
    const spend = this.pendingState().spendError(tx)
    if (spend) errors.push(spend)
    return errors
  }

  add(tx: Transaction): void {
    const errors = this.check(tx)
    if (errors.length > 0) throw new Error(errors.join('; '))
    this.items.set(txId(tx), tx)
  }

  rebuild(returned: Transaction[] = []): void {
    const candidates = [...returned, ...this.items.values()].sort((a, b) => a.nonce - b.nonce)
    this.items.clear()
    for (const tx of candidates) if (this.check(tx).length === 0) this.items.set(txId(tx), tx)
  }

  select(miner: string): Transaction[] {
    const { reward, maxBlockBytes } = this.chain.config
    const height = this.chain.blocks.length
    const queues = Map.groupBy(this.list.sort((a, b) => a.nonce - b.nonce), (tx) => tx.from)
    const chosen: Transaction[] = []
    let free = maxBlockBytes - txSize(createCoinbase(miner, Number.MAX_SAFE_INTEGER, height))
    const rate = (tx: Transaction) => tx.fee / txSize(tx)
    while (queues.size > 0) {
      const [sender, queue] = [...queues].reduce((best, item) => (rate(item[1][0]) > rate(best[1][0]) ? item : best))
      const tx = queue.shift()!
      if (txSize(tx) > free) {
        queues.delete(sender)
        continue
      }
      free -= txSize(tx)
      chosen.push(tx)
      if (queue.length === 0) queues.delete(sender)
    }
    const fees = chosen.reduce((sum, tx) => sum + tx.fee, 0)
    return [createCoinbase(miner, reward + fees, height), ...chosen]
  }

  private pendingState() {
    const state = this.chain.state.clone()
    for (const tx of this.items.values()) state.debit(tx)
    return state
  }
}
