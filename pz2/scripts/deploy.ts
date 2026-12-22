import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { artifacts, network } from 'hardhat'

const { ethers, networkName } = await network.create()
const signers = await ethers.getSigners()
const [admin] = signers
if (!admin) throw new Error('Немає акаунта для розгортання: задайте SEPOLIA_PRIVATE_KEY')
const local = networkName === 'localhost'
const resume = !local || process.env.RESUME === '1'
const confirmations = local ? 1 : 2
const role = (name: string, index: number) => ethers.getAddress(process.env[name] || (local ? signers[index].address : admin.address))
const treasury = role('TREASURY', 3)
const arbiter = role('ARBITER', 4)
const pauser = role('PAUSER', 5)
const feeBps = Number(process.env.FEE_BPS || 100)

const MATCHES_IN_ROW = 4

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0, matches = 0; attempt < 90; attempt++) {
    matches = (await check().catch(() => false)) ? matches + 1 : 0
    if (matches === MATCHES_IN_ROW) return
    if (!local) await sleep(1000)
  }
  throw new Error(`Мережа не підтвердила: ${what}. Запустіть команду ще раз, вона продовжить з цього місця`)
}

const created: { address: string; code: string }[] = []
if (resume) {
  const nonce = await admin.getNonce()
  for (let i = Math.max(0, nonce - 50); i < nonce; i++) {
    const address = ethers.getCreateAddress({ from: admin.address, nonce: i })
    const code = await ethers.provider.getCode(address)
    if (code !== '0x') created.push({ address, code })
  }
}

async function deploy(name: 'PaymentToken' | 'UserRegistry' | 'Escrow', args: unknown[], fits = async (_: any) => true): Promise<any> {
  const { deployedBytecode } = await artifacts.readArtifact(name)
  for (const { address, code } of [...created].reverse()) {
    if (code.length !== deployedBytecode.length) continue
    const contract = await ethers.getContractAt(name, address)
    if (!(await fits(contract))) continue
    console.log(`${name}: знайдено раніше створений`)
    return contract
  }
  const contract = await ethers.deployContract(name, args as any)
  await contract.deploymentTransaction()!.wait(confirmations)
  const address = await contract.getAddress()
  await until(name, async () => (await ethers.provider.getCode(address)) !== '0x')
  console.log(`${name}: створено`)
  return contract
}

async function grant(contract: any, name: string, account: string): Promise<void> {
  const id = ethers.id(name)
  if (await contract.hasRole(id, account)) return
  await (await contract.grantRole(id, account)).wait(confirmations)
  await until(name, () => contract.hasRole(id, account))
}

async function firstBlock(address: string): Promise<number> {
  const latest = await ethers.provider.getBlockNumber()
  for (let to = latest, step = 0; to >= 0 && step < 30; to -= 2000, step++) {
    const logs = await ethers.provider.getLogs({ address, fromBlock: Math.max(0, to - 1999), toBlock: to, topics: [ethers.id('RoleGranted(bytes32,address,address)')] })
    if (logs.length) return logs[0].blockNumber
  }
  throw new Error('Не знайдено блок розгортання')
}

const token = await deploy('PaymentToken', [admin.address])
const registry = await deploy('UserRegistry', [admin.address])
const tokenAddress: string = await token.getAddress()
const registryAddress: string = await registry.getAddress()
const escrowArgs = [admin.address, tokenAddress, registryAddress, treasury, feeBps]
const escrow = await deploy('Escrow', escrowArgs, async (contract) =>
  (await contract.token()) === tokenAddress && (await contract.registry()) === registryAddress
  && (await contract.treasury()) === treasury && Number(await contract.feeBps()) === feeBps)

await grant(registry, 'ESCROW_ROLE', await escrow.getAddress())
await grant(escrow, 'ARBITER_ROLE', arbiter)
await grant(escrow, 'PAUSER_ROLE', pauser)

const { chainId } = await ethers.provider.getNetwork()
const deployment = {
  network: networkName,
  chainId: Number(chainId),
  block: await firstBlock(tokenAddress),
  roles: { admin: admin.address, treasury, arbiter, pauser },
  contracts: {
    PaymentToken: { address: tokenAddress, args: [admin.address] },
    UserRegistry: { address: registryAddress, args: [admin.address] },
    Escrow: { address: await escrow.getAddress(), args: escrowArgs },
  },
}
mkdirSync('deployments', { recursive: true })
writeFileSync(`deployments/${networkName}.json`, JSON.stringify(deployment, null, 2) + '\n')
console.log()
for (const [name, { address }] of Object.entries(deployment.contracts)) console.log(`${name.padEnd(14)} ${address}`)
console.log(`Мережа ${networkName}, chainId ${chainId}, комісія ${feeBps / 100} %`)
