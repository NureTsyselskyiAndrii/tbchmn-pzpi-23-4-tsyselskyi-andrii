import { writeFileSync } from 'node:fs'
import { networkName, roles } from './lib/chain.ts'

const path = process.env.KEY_FILE ?? `.env.${networkName}`
writeFileSync(path, `NETWORK=${networkName}\nORACLE_PRIVATE_KEY=${roles.oracle.privateKey}\n`, { mode: 0o600 })
console.log(`Ключ оракула ${roles.oracle.address} записано у ${path}`)
