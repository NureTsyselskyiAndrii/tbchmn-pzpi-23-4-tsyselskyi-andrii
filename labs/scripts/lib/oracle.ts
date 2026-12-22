import { call, contracts, ethers, isDone, networkName, params, roles, view, waitUntil } from './chain.ts'
import { Storage } from './storage.ts'

export const storage = new Storage(`storage/${networkName}.db`)
export const MODEL_FILE = JSON.stringify({ name: 'missed-share-stub', version: 1, rule: 'target = 10000 - 20000 * missed / duties' }, null, 2)
const DUTIES = 200
const MISS_RATE: Record<number, number> = { 3: 0.45 }

function observed(round: number, id: number): number {
  const rate = MISS_RATE[id] ?? 0.01
  let missed = 0
  for (let duty = 0; duty < DUTIES; duty++) {
    const draw = Number(BigInt(ethers.id(`${round}:${id}:${duty}`)) % 10_000n) / 10_000
    if (draw < rate) missed++
  }
  return missed
}

export const targetOf = (missed: number, duties: number) => Math.max(0, Math.round(10_000 - 20_000 * missed / duties))

export async function submitRound(round: number): Promise<void> {
  const step = `Рішення оракула, раунд ${round}`
  const { selector, stakes } = await contracts()
  if (!isDone(step)) {
    await view(step, () => selector.lastRound(), (last) => Number(last) === round - 1)
    const epoch = Number((await selector.roundOf(round - 1)).epoch) + params.roundEpochs
    await waitUntil((await selector.GENESIS()) + BigInt(epoch * params.epoch), `епоха ${epoch}, раніше раунд не приймається`)
    const count = Number(await stakes.validatorCount())
    const modelHash = await selector.activeModel()
    const validators = Array.from({ length: count }, (_, i) => ({ id: i + 1, duties: DUTIES, missed: observed(round, i + 1) }))
    const input = storage.put(`round-${round}-input.json`, JSON.stringify({ round, epoch, modelHash, validators }, null, 2))
    const ids = validators.map(({ id }) => id)
    const targets = validators.map(({ missed, duties }) => targetOf(missed, duties))
    await call(step, roles.oracle, selector, 'submitReputations', [round, epoch, modelHash, input, ids, targets])
  } else {
    await call(step, roles.oracle, selector, 'submitReputations')
  }
}

export async function printReputation(): Promise<void> {
  const { selector, stakes } = await contracts()
  const status = ['None', 'Active', 'Exiting', 'Frozen', 'Slashed', 'Withdrawn']
  const total = await selector.totalWeight()
  console.log('  №  стан        репутація  частка слотів')
  for (let id = 1; id <= Number(await stakes.validatorCount()); id++) {
    const [validator, reputation, weight] = await Promise.all([stakes.validatorOf(id), selector.reputationOf(id), selector.weightOf(id)])
    const share = total === 0n ? 0 : Number(weight * 10_000n / total) / 100
    console.log(`  ${id}  ${status[Number(validator.status)].padEnd(10)} ${String(reputation).padStart(9)}  ${share.toFixed(2).padStart(11)} %`)
  }
}
