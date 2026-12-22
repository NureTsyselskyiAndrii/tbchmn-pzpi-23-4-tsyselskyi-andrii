import { mkdirSync, writeFileSync } from 'node:fs'
import { network } from 'hardhat'

const { ethers, networkName } = await network.create()
const signers = await ethers.getSigners()
const [admin] = signers
if (!admin) throw new Error('Немає акаунта для розгортання: задайте SEPOLIA_PRIVATE_KEY')
const local = networkName === 'localhost'
const role = (name: string, index: number) => ethers.getAddress(process.env[name] || (local ? signers[index].address : admin.address))
const treasury = role('TREASURY', 3)
const arbiter = role('ARBITER', 4)
const pauser = role('PAUSER', 5)
const feeBps = Number(process.env.FEE_BPS || 100)

const token = await ethers.deployContract('PaymentToken', [admin.address])
await token.waitForDeployment()
const registry = await ethers.deployContract('UserRegistry', [admin.address])
await registry.waitForDeployment()
const escrowArgs = [admin.address, await token.getAddress(), await registry.getAddress(), treasury, feeBps] as const
const escrow = await ethers.deployContract('Escrow', [...escrowArgs])
await escrow.waitForDeployment()

for (const grant of [
  await registry.grantRole(await registry.ESCROW_ROLE(), escrow),
  await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter),
  await escrow.grantRole(await escrow.PAUSER_ROLE(), pauser),
]) await grant.wait()

const { chainId } = await ethers.provider.getNetwork()
const receipt = await token.deploymentTransaction()!.wait()
const deployment = {
  network: networkName,
  chainId: Number(chainId),
  block: receipt!.blockNumber,
  roles: { admin: admin.address, treasury, arbiter, pauser },
  contracts: {
    PaymentToken: { address: await token.getAddress(), args: [admin.address] },
    UserRegistry: { address: await registry.getAddress(), args: [admin.address] },
    Escrow: { address: await escrow.getAddress(), args: escrowArgs },
  },
}
mkdirSync('deployments', { recursive: true })
writeFileSync(`deployments/${networkName}.json`, JSON.stringify(deployment, null, 2) + '\n')
for (const [name, { address }] of Object.entries(deployment.contracts)) console.log(`${name.padEnd(14)} ${address}`)
console.log(`Мережа ${networkName}, chainId ${chainId}, комісія ${feeBps / 100} %`)
