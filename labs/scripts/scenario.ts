import { mkdirSync, writeFileSync } from 'node:fs'
import { call, contracts, ethers, isDone, local, networkName, roles, signHeader, signerKey, view, waitBlock, waitUntil } from './lib/chain.ts'
import { printReputation, storage, submitRound } from './lib/oracle.ts'

const ROUNDS = 4
const SLOTS = 8
const GUILTY = 4
const LEAVING = 5
const { arbiter, reporter, owner } = roles
const { selector, stakes, court } = await contracts()

console.log('1. Модель знижує репутацію ненадійного валідатора 3')
for (let round = 1; round <= ROUNDS; round++) await submitRound(round)
await printReputation()

console.log('\n2. Валідатор 5 починає вихід')
await call('Запит на вихід', owner, stakes, 'requestExit', [LEAVING])

console.log('\n3. Нова епоха і вибір авторів')
await call('Початок епохи', owner, selector, 'startEpoch')
if (!isDone('Вибір автора, слот 0')) {
  const seedBlock = await view('Епоха', () => selector.seedBlock(), (block: any) => block > 0n)
  if (await ethers.provider.getBlockNumber() > Number(seedBlock) + 200) await call('Початок епохи після перерви', owner, selector, 'startEpoch')
  await waitBlock(await view('Епоха', () => selector.seedBlock()))
}
const epoch = await selector.startedEpoch()
for (let slot = 0; slot < SLOTS; slot++) await call(`Вибір автора, слот ${slot}`, owner, selector, 'selectProposer', [slot])
const authors = await view('Автори', () => Promise.all(Array.from({ length: SLOTS }, (_, slot) => selector.proposerOf(epoch, slot))), (ids) => ids.every((id) => id > 0n))
console.log(`  епоха ${epoch}, автори слотів: ${authors.join(', ')}`)

console.log('\n4. Валідатор 4 підписав два блоки для одного слоту')
const now = await selector.currentEpoch()
const first = { epoch: now, slot: 7, blockHash: ethers.id('block-a') }
const second = { epoch: now, slot: 7, blockHash: ethers.id('block-b') }
const key = signerKey(GUILTY)
await call('Доказ подвійного підпису', reporter, court, 'reportDoubleSign', [GUILTY, first, await signHeader(court, key, first), second, await signHeader(court, key, second)])
const appealFile = storage.put('appeal-1.json', JSON.stringify({ caseId: 1, validatorId: GUILTY, text: 'Після збою запасний вузол запустився з тим самим ключем' }, null, 2))
await call('Апеляція', owner, court, 'appeal', [1, appealFile])
await call('Рішення арбітра: штраф 10 %', arbiter, court, 'resolveAppeal', [1, 1000])
await call('Винагорода повідомника', reporter, stakes, 'claim')

console.log('\n5. Заборонений перехід: вивести стейк активного валідатора')
const refusal = await stakes.connect(owner).withdraw.staticCall(1).then(() => 'виконано', (error: any) => error.revert?.name ?? stakes.interface.parseError(error.data)?.name)
console.log(`  відповідь контракту: ${refusal}`)
if (refusal !== 'WrongStatus') throw new Error('Очікували відмову WrongStatus')

console.log('\n6. Валідатор 5 забирає стейк після затримки')
if (!isDone('Виведення стейку')) await waitUntil((await view('Затримка', () => stakes.validatorOf(LEAVING), (v: any) => v.withdrawableAt > 0n)).withdrawableAt, 'затримка виведення')
await call('Виведення стейку', owner, stakes, 'withdraw', [LEAVING])

console.log('\nПідсумок')
await view('Підсумок', () => stakes.validatorOf(LEAVING), (v: any) => v.status === 5n)
await printReputation()
if (!local) {
  const folder = `deployments/${networkName}-files`
  mkdirSync(folder, { recursive: true })
  for (const { name, content } of storage.all()) writeFileSync(`${folder}/${name}`, content)
  console.log(`Файли раундів збережено в ${folder}`)
}
