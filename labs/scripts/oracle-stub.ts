import { contracts } from './lib/chain.ts'
import { printReputation, submitRound } from './lib/oracle.ts'

const { selector } = await contracts()
await submitRound(Number(await selector.lastRound()) + 1)
await printReputation()
