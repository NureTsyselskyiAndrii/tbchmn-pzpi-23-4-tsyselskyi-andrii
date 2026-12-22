import { writeFileSync } from 'node:fs'
import { APPEAL, DELAY, INPUT, MIN, MODEL, ROUND, deployWith, ethers, evidence, key, mine, prove, skipEpochs, time } from '../tests/contracts/fixture.ts'

const SIZE = 100
const gas: Record<string, number> = {}
const used = async (tx: Promise<any>) => Number((await (await tx).wait()).gasUsed)
const measure = async (name: string, tx: Promise<any>) => { gas[name] = await used(tx) }
const list = Array.from({ length: SIZE }, (_, i) => i + 1)

async function prepared(name: 'ProposerSelector' | 'LinearSelector' | 'OneByOneSelector', count = SIZE) {
  const f = await deployWith(name, count)
  await skipEpochs(ROUND)
  return f
}
const targets = (count: number) => Array.from({ length: count }, (_, i) => i % 7 ? 10_000 : 0)
const round = (f: any, count: number, number = 1) => f.selector.connect(f.oracle).submitReputations(number, ROUND * number, MODEL, INPUT, list.slice(0, count), targets(count))
const EPOCHS = 10
async function averageSelect(f: any): Promise<number> {
  let total = 0
  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    await (await f.selector.startEpoch()).wait()
    await mine(1)
    await (await f.selector.selectProposer(31)).wait()
    for (let slot = 0; slot < 31; slot++) total += await used(f.selector.selectProposer(slot))
    await skipEpochs(1)
  }
  return Math.round(total / (31 * EPOCHS))
}

const f = await prepared('ProposerSelector')
for (const [name, contract] of [['ProposerSelector', f.selector], ['StakeManager', f.stakes], ['SlashingCourt', f.court]]) gas[`розгортання ${name}`] = await used(Promise.resolve(contract.deploymentTransaction()))
const owner = f.owners[0]
await measure('register', f.stakes.connect(owner).register(key(500).address, await prove(f.stakes, key(500), owner.address), { value: MIN }))
await measure('addStake', f.stakes.connect(owner).addStake(1, { value: 10n ** 9n }))
await measure('registerModel', f.selector.registerModel(ethers.id('m2'), 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'))
await measure('activateModel', f.selector.activateModel(ethers.id('m2')))
await measure('revokeModel', f.selector.revokeModel(ethers.id('m2')))
await f.selector.activateModel(MODEL)
await measure('submitReputations (100)', round(f, SIZE))
await measure('startEpoch', f.selector.startEpoch())
await mine(1)
await measure('selectProposer (перший)', f.selector.selectProposer(31))
let sum = 0
for (let slot = 0; slot < 30; slot++) sum += await used(f.selector.selectProposer(slot))
gas['selectProposer'] = Math.round(sum / 30)
await measure('replaceOracle', f.selector.replaceOracle(f.stranger))
await measure('pause (оракул)', f.selector.connect(f.pauser).pause())
await measure('unpause (оракул)', f.selector.unpause())
await measure('pause (стейк)', f.stakes.connect(f.pauser).pause())
await measure('unpause (стейк)', f.stakes.unpause())
const epoch = await f.selector.currentEpoch()
const report = async (id: number) => f.court.connect(f.reporter).reportDoubleSign(id, ...await evidence(f.court, key(id), epoch))
await measure('reportDoubleSign', report(1))
await report(2); await report(3); await report(4)
const cid = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'
const records: any = await ethers.deployContract('AppealRecord')
await measure('appeal', f.court.connect(f.owners[1]).appeal(2, ethers.id('x')))
await f.court.connect(f.owners[2]).appeal(3, ethers.id('x'))
await measure('resolveAppeal (штраф)', f.court.connect(f.arbiter).resolveAppeal(2, 1000))
await measure('resolveAppeal (виправдано)', f.court.connect(f.arbiter).resolveAppeal(3, 0))
await time.increase(APPEAL + 1)
await measure('finalize', f.court.finalize(1))
await measure('requestExit', f.stakes.connect(f.owners[9]).requestExit(10))
await time.increase(DELAY)
await measure('withdraw', f.stakes.connect(f.owners[9]).withdraw(10))
await measure('claim', f.stakes.connect(f.reporter).claim())

const select: Record<string, [number, number]> = {}
for (const count of [10, 25, 50, 100, 200]) select[count] = [await averageSelect(await prepared('LinearSelector', count)), await averageSelect(await prepared('ProposerSelector', count))]
const update: Record<string, [number, number]> = {}
for (const count of [10, 50, 100]) {
  update[count] = [await used(round(await prepared('OneByOneSelector'), count)), await used(round(await prepared('ProposerSelector'), count))]
}
const optimizations = { select, update, appeal: [await used(records.storeCid(1, cid)), await used(records.storeHash(1, ethers.id('x')))] }
const { gasLimit } = (await ethers.provider.getBlock('latest'))!
writeFileSync('docs/gas.json', JSON.stringify({ validators: SIZE, functions: gas, optimizations }, null, 2) + '\n')
for (const [name, value] of Object.entries(gas)) console.log(`${name.padEnd(30)} ${value.toLocaleString('uk-UA').padStart(12)}`)
console.log(`\nВибір автора: прохід по всіх → дерево\n${Object.entries(select).map(([n, [a, b]]) => `  ${n.padStart(3)} валідаторів ${a} → ${b} (${((b / a - 1) * 100).toFixed(1)} %)`).join('\n')}`)
console.log(`Раунд рішень: по одному → пакетом\n${Object.entries(update).map(([n, [a, b]]) => `  ${n.padStart(3)} валідаторів ${a} → ${b} (${((b / a - 1) * 100).toFixed(1)} %)`).join('\n')}`)
console.log(`Апеляція: CID рядком → хеш\n  ${optimizations.appeal.join(' → ')}\nЛіміт блоку локальної мережі ${gasLimit}`)
