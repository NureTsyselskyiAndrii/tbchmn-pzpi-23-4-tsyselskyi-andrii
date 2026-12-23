import { readFileSync } from 'node:fs'
import { call, contracts, roles } from './lib/chain.ts'
import { storage } from './lib/oracle.ts'
import { cidOf } from './lib/storage.ts'

const path = process.env.MODEL_FILE ?? 'models/boosting-v1.json'
const content = readFileSync(path, 'utf8')
const { name, version } = JSON.parse(content)
const hash = storage.put(path.split('/').at(-1)!, content)
const { selector } = await contracts()
console.log(`${name} v${version}\n${hash}`)
if ((await selector.modelOf(hash)).registeredAt === 0n) await call(`Реєстрація моделі v${version}`, roles.admin, selector, 'registerModel', [hash, cidOf(hash)])
if (await selector.activeModel() !== hash) await call(`Активація моделі v${version}`, roles.admin, selector, 'activateModel', [hash])
console.log('Модель чинна')
