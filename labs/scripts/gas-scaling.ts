import { mkdirSync, writeFileSync } from 'node:fs'
import { INPUT, MODEL, ROUND, deployWith, ethers, mine, networkHelpers, skipEpochs } from '../tests/contracts/fixture.ts'

const REPEATS = 5
const rows: string[] = ['дослід,розмір,повтор,газ']
const used = async (tx: Promise<any>) => Number((await (await tx).wait()).gasUsed)
const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1)
const targets = (count: number, seed: number) => Array.from({ length: count }, (_, i) => (i * 7 + seed * 3) % 5 ? 10_000 : 0)
const add = (name: string, size: number, repeat: number, gas: number) => rows.push([name, size, repeat, gas].join(','))
const submit = (f: any, number: number, count: number, seed: number) => f.selector.connect(f.oracle).submitReputations(number, ROUND * number, MODEL, INPUT, ids(count), targets(count, seed))

async function fresh(name: 'ProposerSelector' | 'LinearSelector', count: number) {
  for (const signer of await ethers.getSigners()) await networkHelpers.setBalance(signer.address, ethers.parseEther('1000000'))
  return deployWith(name, count)
}

async function rounds(count: number) {
  const f = await fresh('ProposerSelector', Math.max(count, 100))
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    await skipEpochs(ROUND)
    add('валідаторів у раунді', count, repeat, await used(submit(f, repeat, count, repeat)))
  }
}

async function registered(name: 'ProposerSelector' | 'LinearSelector', count: number) {
  const f = await fresh(name, count)
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    await skipEpochs(1)
    await (await f.selector.startEpoch()).wait()
    await mine(1)
    await (await f.selector.selectProposer(31)).wait()
    let sum = 0
    for (let slot = 0; slot < 8; slot++) sum += await used(f.selector.selectProposer(slot))
    add(name === 'ProposerSelector' ? 'вибір деревом' : 'вибір проходом', count, repeat, Math.round(sum / 8))
  }
}

async function past() {
  const f = await fresh('ProposerSelector', 100)
  for (let number = 1; number <= 40; number++) {
    await skipEpochs(ROUND)
    add('записаних раундів', number, 1, await used(f.selector.connect(f.oracle).submitReputations(number, ROUND * number, MODEL, INPUT, ids(100), Array(100).fill(number % 2 ? 0 : 10_000))))
  }
}

for (const count of [1, 10, 25, 50, 100, 200, 400, 800]) await rounds(count)
for (const count of [10, 50, 100, 200, 400, 1000]) await registered('ProposerSelector', count)
for (const count of [10, 50, 100, 200, 400]) await registered('LinearSelector', count)
await past()
mkdirSync('experiments/results', { recursive: true })
writeFileSync('experiments/results/gas.csv', rows.join('\n') + '\n')
console.log(rows.length - 1)
