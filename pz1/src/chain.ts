import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { blockHash, genesis, meetsTarget, parseBlock, rootOf, type Block, type BlockHeader } from './block.ts'
import type { ChainConfig } from './config.ts'
import { State } from './state.ts'
import { createCoinbase, isCoinbase, signatureError, txId, txSize, type Transaction } from './transaction.ts'

export type Verdict = { ok: true; state: State } | { ok: false; height: number; error: string }

export function expectedDifficulty(blocks: Block[], height: number, config: ChainConfig): number {
  const previous = blocks[height - 1].header
  if (height % config.retargetInterval !== 0) return previous.difficulty
  const first = Math.max(height - config.retargetInterval, 1)
  const intervals = height - 1 - first
  if (intervals < 1) return previous.difficulty
  const actual = Math.max(previous.timestamp - blocks[first].header.timestamp, 1)
  const factor = Math.min(4, Math.max(0.25, (intervals * config.targetBlockMs) / actual))
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(config.minDifficulty, Math.round(previous.difficulty * factor)))
}

export function checkBlock(blocks: Block[], block: Block, state: State, config: ChainConfig, now: number): State {
  const { header, transactions } = block
  const height = blocks.length
  const previous = blocks[height - 1]
  if (header.height !== height) throw new Error(`Номер блоку ${header.height}, очікується ${height}`)
  if (header.prevHash !== previous.hash) throw new Error('Блок не посилається на справжній попередній блок')
  if (blockHash(header) !== block.hash) throw new Error('Хеш блоку не відповідає заголовку')
  if (header.timestamp <= previous.header.timestamp) throw new Error('Час блоку не більший за час попереднього')
  if (header.timestamp > now + config.maxFutureMs) throw new Error('Час блоку в майбутньому')
  const difficulty = expectedDifficulty(blocks, height, config)
  if (header.difficulty !== difficulty) throw new Error(`Складність ${header.difficulty}, очікується ${difficulty}`)
  if (!meetsTarget(block.hash, difficulty)) throw new Error('Хеш не відповідає складності')
  if (rootOf(transactions) !== header.merkleRoot) throw new Error('Корінь Меркла не збігається з транзакціями')
  if (transactions.reduce((sum, tx) => sum + txSize(tx), 0) > config.maxBlockBytes) throw new Error('Блок завеликий')

  const [reward, ...payments] = transactions
  if (!reward || !isCoinbase(reward)) throw new Error('Перша транзакція має бути винагородою майнеру')
  const next = state.clone()
  let fees = 0
  for (const tx of payments) {
    if (isCoinbase(tx)) throw new Error('У блоці більше ніж одна винагорода')
    const error = signatureError(tx) ?? next.spendError(tx)
    if (error) throw new Error(`Транзакція ${txId(tx).slice(0, 12)}: ${error}`)
    next.debit(tx)
    next.credit(tx.to, tx.amount)
    fees += tx.fee
  }
  const allowed = config.reward + fees
  if (txId(reward) !== txId(createCoinbase(reward.to, allowed, height))) {
    throw new Error(`Некоректна винагорода майнеру: ${reward.amount}, дозволено ${allowed}`)
  }
  next.credit(reward.to, reward.amount)
  return next
}

export function verifyChain(blocks: Block[], config: ChainConfig, now = Date.now()): Verdict {
  const first = genesis(config)
  if (blocks.length === 0 || JSON.stringify(blocks[0]) !== JSON.stringify(first)) {
    return { ok: false, height: 0, error: 'Інший генезис-блок' }
  }
  const accepted = [first]
  let state = new State()
  for (let height = 1; height < blocks.length; height++) {
    try {
      state = checkBlock(accepted, blocks[height], state, config, now)
      accepted.push(blocks[height])
    } catch (error) {
      return { ok: false, height, error: (error as Error).message }
    }
  }
  return { ok: true, state }
}

export const workOf = (blocks: Block[]): number => blocks.reduce((sum, block) => sum + block.header.difficulty, 0)

export class Blockchain {
  readonly config: ChainConfig
  blocks: Block[]
  state = new State()
  work: number
  private index = new Map<string, number>()
  private file: string | null

  constructor(config: ChainConfig, file: string | null = null) {
    this.config = config
    this.file = file
    this.blocks = [genesis(config)]
    this.work = workOf(this.blocks)
    if (file && existsSync(file)) this.load(file)
  }

  get tip(): Block {
    return this.blocks[this.blocks.length - 1]
  }

  heightOf(id: string): number | undefined {
    return this.index.get(id)
  }

  nextHeader(transactions: Transaction[], now = Date.now()): BlockHeader {
    const height = this.blocks.length
    return {
      height,
      timestamp: Math.max(now, this.tip.header.timestamp + 1),
      prevHash: this.tip.hash,
      merkleRoot: rootOf(transactions),
      difficulty: expectedDifficulty(this.blocks, height, this.config),
      nonce: 0,
    }
  }

  add(block: Block): void {
    this.state = checkBlock(this.blocks, block, this.state, this.config, Date.now())
    this.blocks.push(block)
    this.work += block.header.difficulty
    this.remember(block)
    this.save()
  }

  replace(candidate: Block[]): Transaction[] | null {
    if (workOf(candidate) <= this.work) return null
    const verdict = verifyChain(candidate, this.config)
    if (!verdict.ok) throw new Error(`Блок ${verdict.height}: ${verdict.error}`)
    const old = this.blocks
    let fork = 0
    while (fork < old.length && fork < candidate.length && old[fork].hash === candidate[fork].hash) fork++
    this.adopt(candidate, verdict.state)
    this.save()
    return old.slice(fork).flatMap((block) => block.transactions).filter((tx) => !isCoinbase(tx) && !this.index.has(txId(tx)))
  }

  verify(): Verdict {
    return verifyChain(this.blocks, this.config)
  }

  private adopt(blocks: Block[], state: State): void {
    this.blocks = blocks
    this.state = state
    this.work = workOf(blocks)
    this.index.clear()
    blocks.forEach((block) => this.remember(block))
  }

  private remember(block: Block): void {
    for (const tx of block.transactions) this.index.set(txId(tx), block.header.height)
  }

  private load(file: string): void {
    const blocks = (JSON.parse(readFileSync(file, 'utf8')) as unknown[]).map(parseBlock)
    const verdict = verifyChain(blocks, this.config)
    if (!verdict.ok) throw new Error(`Файл ${file} пошкоджено. Блок ${verdict.height}: ${verdict.error}`)
    this.adopt(blocks, verdict.state)
  }

  private save(): void {
    if (!this.file) return
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.blocks))
    renameSync(`${this.file}.tmp`, this.file)
  }
}
