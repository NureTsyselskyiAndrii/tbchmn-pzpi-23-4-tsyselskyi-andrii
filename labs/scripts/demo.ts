import { mkdirSync, writeFileSync } from 'node:fs'
import { ethers, local } from './lib/chain.ts'

if (!local || !process.env.DEMO) throw new Error('Демонстрація працює лише в локальній мережі з DEMO=1')
await ethers.provider.send('evm_setIntervalMining', [Number(process.env.BLOCK_MS ?? 4000)])
for (const step of ['deploy', 'seed', 'model', 'oracle-key']) {
  console.log(`\n=== ${step} ===`)
  await import(`./${step}.ts`)
}
mkdirSync('storage', { recursive: true })
writeFileSync('storage/ready', new Date().toISOString())
