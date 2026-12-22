import { contracts, ethers, networkName } from './lib/chain.ts'
import { storage, targetOf } from './lib/oracle.ts'
import { Storage } from './lib/storage.ts'

const { selector, court } = await contracts()
const last = Number(await selector.lastRound())
const records: [string, string][] = []
for (let round = 1; round <= last; round++) records.push([`вхід раунду ${round}`, (await selector.roundOf(round)).inputHash])
records.push(['модель', await selector.activeModel()])
if (await court.caseCount() > 0n) records.push(['апеляція 1', (await court.caseOf(1)).appealHash])

const show = (store: Storage, list: [string, string][]) => list.map(([name, recorded]) => {
  const { actual, ok } = store.verify(recorded)
  console.log(`${ok ? 'ЗБІГ     ' : 'НЕ ЗБІГ  '} ${name.padEnd(15)} у контракті ${recorded.slice(0, 18)}…  у файлі ${actual.slice(0, 18)}…`)
  return ok
})

console.log(`Мережа ${networkName}\n\nСправжні файли з бази даних`)
const genuine = show(storage, records)

const round = await selector.roundOf(last)
const file = storage.get(round.inputHash)!
const { validators } = JSON.parse(file.content.toString())
const result = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['uint32[]', 'uint16[]'], [validators.map((v: any) => v.id), validators.map((v: any) => targetOf(v.missed, v.duties))]))
console.log(`\nПовторний розрахунок раунду ${last} за файлом: ${result === round.resultHash ? 'рішення збігається із записаним' : 'рішення НЕ збігається'}`)

console.log(`\nПідмінений файл: валідатору 3 у копії бази прибрали пропуски`)
const copy = new Storage(':memory:')
copy.put(file.name, file.content.toString())
validators[2].missed = 0
copy.overwrite(round.inputHash, JSON.stringify({ ...JSON.parse(file.content.toString()), validators }, null, 2))
const [forged] = show(copy, [[`вхід раунду ${last}`, round.inputHash]])
if (genuine.includes(false) || forged || result !== round.resultHash) process.exitCode = 1
