import { mkdirSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { blockHash, mine, searchNonce } from '../src/block.ts'
import { Blockchain } from '../src/chain.ts'
import { defaultConfig } from '../src/config.ts'
import { createWallet, sha256 } from '../src/crypto.ts'
import { createCoinbase } from '../src/transaction.ts'

const part = process.argv[2] ?? 'time'
mkdirSync('results', { recursive: true })
const { address } = createWallet()

const number = (value: number, digits = 1) => value.toFixed(digits)

if (part === 'time') {
  const plan = [[2, 40], [3, 40], [4, 40], [5, 40], [6, 10]]
  const rows = ['zeros,difficulty,run,hashes,ms']
  const base = new Blockchain(defaultConfig).nextHeader([])
  searchNonce({ ...base, difficulty: Number.MAX_SAFE_INTEGER }, 0, 300_000)
  console.log('нулів  складність  запусків  середнє, мс  відхилення, мс  середня к-ть хешів')
  for (const [zeros, runs] of plan) {
    const times: number[] = []
    let hashes = 0
    for (let run = 1; run <= runs; run++) {
      const header = { ...base, merkleRoot: sha256(`${zeros}:${run}:${address}`), difficulty: 16 ** zeros }
      const start = performance.now()
      const found = (await mine(header))!
      const ms = performance.now() - start
      times.push(ms)
      hashes += found.nonce + 1
      rows.push([zeros, header.difficulty, run, found.nonce + 1, ms.toFixed(3)].join(','))
    }
    const mean = times.reduce((a, b) => a + b) / runs
    const deviation = Math.sqrt(times.reduce((sum, t) => sum + (t - mean) ** 2, 0) / (runs - 1))
    console.log([zeros, 16 ** zeros, runs, number(mean, 2), number(deviation, 2), Math.round(hashes / runs)].map((v, i) => String(v).padStart([5, 11, 9, 12, 15, 20][i])).join(' '))
  }
  writeFileSync('results/mining-time.csv', rows.join('\n') + '\n')
} else {
  const config = { ...defaultConfig, targetBlockMs: 500, initialDifficulty: 16 ** 4 }
  const chain = new Blockchain(config)
  const rows = ['height,difficulty,ms']
  for (let height = 1; height <= 110; height++) {
    const transactions = [createCoinbase(address, config.reward, height)]
    const start = performance.now()
    const header = (await mine(chain.nextHeader(transactions)))!
    chain.add({ header, hash: blockHash(header), transactions })
    rows.push([height, header.difficulty, (performance.now() - start).toFixed(3)].join(','))
  }
  writeFileSync('results/retarget.csv', rows.join('\n') + '\n')
  console.log(`Блоків 110, остання складність ${chain.tip.header.difficulty}`)
}
