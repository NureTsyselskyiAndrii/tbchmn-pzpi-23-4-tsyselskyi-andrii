import { setImmediate as pause } from 'node:timers/promises'
import type { ChainConfig } from './config.ts'
import { canonical, sha256 } from './crypto.ts'
import { EMPTY_ROOT, merkleRoot } from './merkle.ts'
import { parseTransaction, txId, type Transaction } from './transaction.ts'

export type BlockHeader = {
  height: number
  timestamp: number
  prevHash: string
  merkleRoot: string
  difficulty: number
  nonce: number
}

export type Block = { header: BlockHeader; hash: string; transactions: Transaction[] }

const SPACE = 2n ** 256n
const CHUNK = 20_000

export const blockHash = (header: BlockHeader): string => sha256(canonical(header))

export const targetOf = (difficulty: number): string =>
  ((SPACE - 1n) / BigInt(difficulty)).toString(16).padStart(64, '0')

export const meetsTarget = (hash: string, difficulty: number): boolean => hash <= targetOf(difficulty)

export const rootOf = (transactions: Transaction[]): string => merkleRoot(transactions.map(txId))

export function genesis(config: ChainConfig): Block {
  const header: BlockHeader = {
    height: 0,
    timestamp: config.genesisTime,
    prevHash: '0'.repeat(64),
    merkleRoot: EMPTY_ROOT,
    difficulty: config.initialDifficulty,
    nonce: 0,
  }
  return { header, hash: blockHash(header), transactions: [] }
}

export function searchNonce(header: BlockHeader, from: number, count: number): BlockHeader | null {
  const [before, after] = canonical({ ...header, nonce: 0 }).split('"nonce":0')
  const target = targetOf(header.difficulty)
  for (let nonce = from; nonce < from + count; nonce++) {
    if (sha256(`${before}"nonce":${nonce}${after}`) <= target) return { ...header, nonce }
  }
  return null
}

export async function mine(header: BlockHeader, cancelled: () => boolean = () => false): Promise<BlockHeader | null> {
  for (let nonce = 0; !cancelled(); nonce += CHUNK) {
    const found = searchNonce(header, nonce, CHUNK)
    if (found) return found
    await pause()
  }
  return null
}

export function parseBlock(value: unknown): Block {
  const v = value as Block
  const h = v?.header
  const numbers = [h?.height, h?.timestamp, h?.difficulty, h?.nonce]
  if (!numbers.every((n) => Number.isSafeInteger(n) && n >= 0) || h.difficulty < 1) throw new Error('Некоректний заголовок блоку')
  if (![h.prevHash, h.merkleRoot, v.hash].every((s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s))) {
    throw new Error('Некоректний хеш у блоці')
  }
  if (!Array.isArray(v.transactions)) throw new Error('У блоці немає списку транзакцій')
  const { height, timestamp, prevHash, merkleRoot: root, difficulty, nonce } = h
  return {
    header: { height, timestamp, prevHash, merkleRoot: root, difficulty, nonce },
    hash: v.hash,
    transactions: v.transactions.map(parseTransaction),
  }
}
