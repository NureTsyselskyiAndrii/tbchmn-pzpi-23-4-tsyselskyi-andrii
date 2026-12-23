import { mkdirSync, writeFileSync } from 'node:fs'
import { contracts, ethers, networkName, signHeader, signerKey } from './lib/chain.ts'

const validatorId = Number(process.env.VALIDATOR ?? 4)
const { selector, stakes, court } = await contracts()
const key = signerKey(validatorId)
if ((await stakes.validatorOf(validatorId)).signer !== key.address) throw new Error(`Ключ валідатора ${validatorId} не створено скриптом seed`)
const epoch = Number(await selector.currentEpoch())
const first = { epoch, slot: 3, blockHash: ethers.id(`block-a-${epoch}`) }
const second = { epoch, slot: 3, blockHash: ethers.id(`block-b-${epoch}`) }
mkdirSync('storage', { recursive: true })
const path = `storage/evidence-${networkName}-${validatorId}.json`
writeFileSync(path, JSON.stringify({ validatorId, first, firstSignature: await signHeader(court, key, first), second, secondSignature: await signHeader(court, key, second) }, null, 2) + '\n')
console.log(`Доказ за епоху ${epoch}: ${path}`)
