import { mkdirSync, writeFileSync } from 'node:fs'
import { blockHash, searchNonce, type Block } from '../src/block.ts'
import { Blockchain } from '../src/chain.ts'
import { defaultConfig } from '../src/config.ts'
import { createWallet } from '../src/crypto.ts'
import { Mempool } from '../src/mempool.ts'
import { createTransaction, txId } from '../src/transaction.ts'

const TRIALS = 5000
const MAX_STEPS = 20_000
const GIVE_UP = 60

function attack(share: number, confirmations: number): boolean {
  let honest = 0
  let attacker = 0
  for (let step = 0; step < MAX_STEPS; step++) {
    if (Math.random() < share) attacker++
    else honest++
    if (honest >= confirmations && attacker > honest) return true
    if (share < 0.5 && honest - attacker > GIVE_UP) return false
  }
  return false
}

function theory(share: number, confirmations: number): number {
  if (share >= 0.5) return 1
  const ratio = share / (1 - share)
  let term = (1 - share) ** confirmations
  let fail = 0
  for (let k = 0; k <= confirmations; k++) {
    fail += term * (1 - ratio ** (confirmations - k + 1))
    term *= (share * (confirmations + k)) / (k + 1)
  }
  return 1 - fail
}

const rows = ['share,confirmations,simulated,theory']
console.log('частка   z=1 сим/теор     z=3 сим/теор     z=6 сим/теор')
for (let percent = 5; percent <= 60; percent += 5) {
  const cells = [1, 3, 6].map((z) => {
    let wins = 0
    for (let i = 0; i < TRIALS; i++) if (attack(percent / 100, z)) wins++
    const expected = theory(percent / 100, z)
    rows.push([percent / 100, z, wins / TRIALS, expected.toFixed(6)].join(','))
    return `${(wins / TRIALS).toFixed(4)} / ${expected.toFixed(4)}`
  })
  console.log(`${String(percent).padStart(4)} %  ${cells.join('  ')}`)
}
mkdirSync('results', { recursive: true })
writeFileSync('results/attack51.csv', rows.join('\n') + '\n')

const config = { ...defaultConfig, initialDifficulty: 256 }
const [thief, shop, miner] = [createWallet(), createWallet(), createWallet()]
const honest = new Blockchain(config)
const queue = new Mempool(honest)

function extend(chain: Blockchain, address: string, mempool = new Mempool(chain)): void {
  const transactions = mempool.select(address)
  const header = chain.nextHeader(transactions)
  let found: Block['header'] | null = null
  for (let from = 0; !found; from += 10_000) found = searchNonce(header, from, 10_000)
  chain.add({ header: found, hash: blockHash(found), transactions })
  mempool.rebuild()
}

extend(honest, thief.address, queue)
const secret = new Blockchain(config)
secret.replace([...honest.blocks])
queue.add(createTransaction(thief, shop.address, 50, 0, 0))
for (let i = 0; i < 3; i++) extend(honest, miner.address, queue)
console.log(`\nМагазин бачить оплату з 3 підтвердженнями, баланс ${honest.state.balance(shop.address)}`)

const back = createTransaction(thief, createWallet().address, 50, 0, 0)
const secretQueue = new Mempool(secret)
secretQueue.add(back)
for (let i = 0; i < 4; i++) extend(secret, thief.address, secretQueue)
const returned = honest.replace([...secret.blocks])!
queue.rebuild(returned)
console.log(`Зловмисник опублікував таємний ланцюг: робота ${honest.work}, баланс магазину ${honest.state.balance(shop.address)}`)
console.log(`Оплату магазину відхилено назавжди: у черзі ${queue.list.length}, натомість підтверджено ${txId(back).slice(0, 12)} у блоці ${honest.heightOf(txId(back))}`)
