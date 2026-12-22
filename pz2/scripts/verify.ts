import { readFileSync } from 'node:fs'
import hre from 'hardhat'
import { verifyContract } from '@nomicfoundation/hardhat-verify/verify'

const name = hre.globalOptions.network ?? 'sepolia'
const { contracts } = JSON.parse(readFileSync(`deployments/${name}.json`, 'utf8'))
for (const [contract, { address, args }] of Object.entries<any>(contracts)) {
  await verifyContract({ address, constructorArgs: args, contract: `contracts/${contract}.sol:${contract}`, provider: 'etherscan' }, hre)
  console.log(`${contract}: https://sepolia.etherscan.io/address/${address}#code`)
}
