import { parseArgs } from 'node:util'
import { blockHash, rootOf, searchNonce, type Block } from '../src/block.ts'
import { Blockchain, verifyChain } from '../src/chain.ts'
import { defaultConfig } from '../src/config.ts'
import { createWallet } from '../src/crypto.ts'
import { Mempool } from '../src/mempool.ts'
import { createTransaction, txId, type Transaction } from '../src/transaction.ts'

const { values } = parseArgs({ options: { only: { type: 'string' } } })
const config = { ...defaultConfig, initialDifficulty: 16 ** 3 }
const chain = new Blockchain(config)
const mempool = new Mempool(chain)
const [alice, bob, mallory] = [createWallet(), createWallet(), createWallet()]
let failed = 0

function seal(header: Block['header'], transactions: Transaction[]): Block {
  for (let from = 0; ; from += 10_000) {
    const found = searchNonce(header, from, 10_000)
    if (found) return { header: found, hash: blockHash(found), transactions }
  }
}

function mineNext(address: string): Block {
  const transactions = mempool.select(address)
  const block = seal(chain.nextHeader(transactions), transactions)
  chain.add(block)
  mempool.rebuild()
  return block
}

function report(number: number, title: string, steps: string[], answer: string | null): void {
  if (answer === null) failed++
  if (values.only && values.only !== String(number)) return
  console.log(`\nАтака ${number}. ${title}`)
  for (const step of steps) console.log(`  зловмисник: ${step}`)
  console.log(answer === null ? '  система:    АТАКА ВДАЛАСЯ' : `  система:    ${answer}`)
  console.log(`  підсумок:   ${answer === null ? 'не відбито' : 'відбито'}`)
}

function checkChain(blocks: Block[]): string | null {
  const verdict = verifyChain(blocks, config)
  return verdict.ok ? null : `перевірка ланцюга зупинилася на блоці ${verdict.height}: ${verdict.error}`
}

function submit(tx: Transaction): string | null {
  try {
    mempool.add(tx)
    return null
  } catch (error) {
    return `транзакцію відхилено: ${(error as Error).message}`
  }
}

mineNext(alice.address)
const payment = createTransaction(alice, bob.address, 20, 1, 0)
mempool.add(payment)
mineNext(mallory.address)
mineNext(bob.address)
console.log(`Ланцюг до атак: блоків ${chain.blocks.length}, перевірка ${chain.verify().ok ? 'успішна' : 'неуспішна'}`)

const first = structuredClone(chain.blocks)
first[2].transactions[1].amount = 45
report(1, 'Зміна суми в старому блоці', ['у блоці 2 змінює суму переказу з 20 на 45'], checkChain(first))

const second = structuredClone(chain.blocks)
const target = second[2]
const oldHash = target.hash
target.transactions[0].to = createWallet().address
second[2] = seal({ ...target.header, merkleRoot: rootOf(target.transactions), nonce: 0 }, target.transactions)
report(2, 'Зміна даних із перерахунком хешу', [
  'у блоці 2 переписує винагороду на іншу адресу',
  'перераховує корінь Меркла і заново підбирає nonce',
  `хеш блоку 2 був ${oldHash.slice(0, 16)}, став ${second[2].hash.slice(0, 16)}`,
], checkChain(second))

const forged = { ...createTransaction(mallory, mallory.address, 20, 1, 1), from: alice.address, publicKey: alice.publicKey }
report(3, 'Підроблений підпис', ['надсилає переказ 20 монет від імені Аліси, підписаний своїм ключем'], submit(forged))

const balance = chain.state.balance(bob.address)
const honest = submit(createTransaction(bob, alice.address, balance, 0, 0))
const sameNonce = submit(createTransaction(bob, mallory.address, balance, 0, 0))
const nextNonce = submit(createTransaction(bob, mallory.address, balance, 0, 1))
report(4, 'Подвійна витрата', [
  `баланс ${balance}; переказує ${balance} Алісі: ${honest === null ? 'прийнято' : honest}`,
  `переказує ті самі ${balance} іншій адресі з nonce 0 та з nonce 1`,
], honest === null && sameNonce && nextNonce ? `nonce 0: ${sameNonce}\n              nonce 1: ${nextNonce}` : null)

report(5, 'Повторне надсилання', [`вдруге надсилає підтверджену транзакцію ${txId(payment).slice(0, 16)}`], submit(payment))

if (!values.only) console.log(`\nВідбито атак: ${5 - failed} з 5`)
process.exitCode = failed === 0 ? 0 : 1
