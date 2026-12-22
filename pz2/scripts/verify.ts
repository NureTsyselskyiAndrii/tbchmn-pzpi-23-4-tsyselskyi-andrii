import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import hre from 'hardhat'
import { verifyContract } from '@nomicfoundation/hardhat-verify/verify'

const MINUTE = 60_000
const services = [
  { provider: 'blockscout', limit: 2 * MINUTE, url: (address: string) => `https://eth-sepolia.blockscout.com/address/${address}?tab=contract` },
  { provider: 'etherscan', limit: 3 * MINUTE, url: (address: string) => `https://sepolia.etherscan.io/address/${address}#code` },
] as const

const network = hre.globalOptions.network ?? 'sepolia'
const { contracts } = JSON.parse(readFileSync(`deployments/${network}.json`, 'utf8'))
const only = process.env.VERIFY_ONLY
let failed = false

for (const { provider, limit, url } of services.filter((service) => !only || service.provider === only)) {
  console.log(`\n${provider}`)
  const jobs = Object.entries<any>(contracts).map(async ([name, { address, args }], i) => {
    await sleep(i * 1500)
    const verification = verifyContract({ address, constructorArgs: args, contract: `contracts/${name}.sol:${name}`, provider }, hre)
      .then(() => 'перевірено', (error) => (/already.*verified/i.test(error.message) ? 'перевірено' : `помилка: ${error.message}`))
    const result = await Promise.race([verification, sleep(limit, 'досі в черзі сервісу, повторіть пізніше')])
    failed ||= result !== 'перевірено'
    console.log(`  ${name}: ${result}\n    ${url(address)}`)
  })
  await Promise.all(jobs)
}
process.exit(failed ? 1 : 0)
