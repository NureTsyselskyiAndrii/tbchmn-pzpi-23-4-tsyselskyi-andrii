import { blockHash, searchNonce, type Block } from '../src/block.ts'
import { Blockchain } from '../src/chain.ts'
import { defaultConfig, type ChainConfig } from '../src/config.ts'
import { createWallet, type Wallet } from '../src/crypto.ts'
import { Mempool } from '../src/mempool.ts'
import { createTransaction, type Transaction } from '../src/transaction.ts'

export const testConfig: ChainConfig = { ...defaultConfig, initialDifficulty: 16, retargetInterval: 1000 }

export function seal(header: Block['header'], transactions: Transaction[]): Block {
  for (let from = 0; ; from += 10_000) {
    const found = searchNonce(header, from, 10_000)
    if (found) return { header: found, hash: blockHash(found), transactions }
  }
}

export function mineOn(chain: Blockchain, miner: string, mempool = new Mempool(chain), now = Date.now()): Block {
  const transactions = mempool.select(miner)
  const block = seal(chain.nextHeader(transactions, now), transactions)
  chain.add(block)
  mempool.rebuild()
  return block
}

export function scenario(config = testConfig) {
  const chain = new Blockchain(config)
  const mempool = new Mempool(chain)
  const [alice, bob, miner] = [createWallet(), createWallet(), createWallet()]
  mineOn(chain, alice.address, mempool)
  const pay = (from: Wallet, to: Wallet, amount: number, fee = 1, nonce = mempool.nextNonce(from.address)) =>
    createTransaction(from, to.address, amount, fee, nonce)
  return { chain, mempool, alice, bob, miner, pay }
}
