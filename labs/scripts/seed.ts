import { GWEI, call, contracts, params, roles, send, signRegistration, signerKey, view } from './lib/chain.ts'
import { MODEL_FILE, printReputation, storage } from './lib/oracle.ts'
import { cidOf } from './lib/storage.ts'

const VALIDATORS = 5
const { admin, oracle, arbiter, reporter, owner } = roles
const { selector, stakes } = await contracts()
const stake = params.minStakeGwei * GWEI

console.log('Поповнення демонстраційних акаунтів')
for (const [name, wallet, value] of [
  ['оракул', oracle, params.gasMoney], ['арбітр', arbiter, params.gasMoney], ['повідомник', reporter, params.gasMoney],
  ['власник валідаторів', owner, params.gasMoney * 2n + stake * BigInt(VALIDATORS)],
] as const) await send(`Кошти: ${name}`, admin, async () => ({ to: wallet.address, value }))

console.log('Версія моделі')
const modelHash = storage.put('model-stub.json', MODEL_FILE)
await call('Реєстрація моделі', admin, selector, 'registerModel', [modelHash, cidOf(modelHash)])
await call('Активація моделі', admin, selector, 'activateModel', [modelHash])

console.log('Валідатори')
for (let id = 1; id <= VALIDATORS; id++) {
  const key = signerKey(id)
  await call(`Реєстрація валідатора ${id}`, owner, stakes, 'register', [key.address, await signRegistration(stakes, key, owner.address)], stake)
}
await view('Реєстрація', () => stakes.validatorCount(), (count) => Number(count) >= VALIDATORS)
await printReputation()
