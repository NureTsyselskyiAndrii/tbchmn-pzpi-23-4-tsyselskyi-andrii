import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { artifacts, network } from 'hardhat'

export const { ethers, networkName } = await network.create()
export const local = networkName === 'localhost'
export const GWEI = 10n ** 9n

export const params = local && !process.env.DEMO
  ? { epoch: 384, roundEpochs: 20, minStakeGwei: 32n * GWEI, withdrawalDelay: 7 * 86_400, appealWindow: 86_400, rulingWindow: 3 * 86_400, evidenceEpochs: 1350, gasMoney: ethers.parseEther('1') }
  : { epoch: local ? 12 : 24, roundEpochs: 5, minStakeGwei: 1_000_000n, withdrawalDelay: 600, appealWindow: 3600, rulingWindow: 3600, evidenceEpochs: 20, gasMoney: ethers.parseEther(local ? '1' : '0.002') }

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')

function demoSeed(): string {
  if (local) return ethers.id('localhost')
  const path = '.demo-keys.json'
  if (!existsSync(path)) write(path, { seed: `0x${randomBytes(32).toString('hex')}` })
  return read(path).seed
}

const [admin] = await ethers.getSigners()
if (!admin) throw new Error('Немає акаунта: задайте SEPOLIA_PRIVATE_KEY')
const seed = demoSeed()
export const demoWallet = (name: string) => new ethers.Wallet(ethers.solidityPackedKeccak256(['bytes32', 'string'], [seed, name]), ethers.provider)
export const roles = { admin, oracle: demoWallet('oracle'), arbiter: demoWallet('arbiter'), reporter: demoWallet('reporter'), owner: demoWallet('owner') }
export const signerKey = (id: number) => demoWallet(`signer-${id}`)

type Entry = { step: string; hash: string; from: string; nonce: number; block?: number; gas?: number; status?: number }
const deploymentPath = `deployments/${networkName}.json`
const journalPath = `deployments/${networkName}-journal.json`
mkdirSync('deployments', { recursive: true })
const journal: Entry[] = existsSync(journalPath) ? read(journalPath) : []
const nonces = new Map<string, number>()

export function resetJournal(): void {
  journal.length = 0
  write(journalPath, journal)
}

export const isDone = (step: string) => journal.some((entry) => entry.step === step)
export const saveDeployment = (data: unknown) => write(deploymentPath, data)
export const loadDeployment = () => {
  if (!existsSync(deploymentPath)) throw new Error(`Немає ${deploymentPath}: спершу розгорніть контракти`)
  return read(deploymentPath)
}

async function patient<T>(what: string, action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action()
    } catch (error: any) {
      if (local || attempt === 20) throw new Error(`${what}: ${error.shortMessage ?? error.message}`)
      await sleep(3000)
    }
  }
}

async function nextNonce(address: string): Promise<number> {
  const used = journal.filter((entry) => entry.from === address).map((entry) => entry.nonce + 1)
  const nonce = Math.max(nonces.get(address) ?? await ethers.provider.getTransactionCount(address, 'pending'), ...used)
  nonces.set(address, nonce + 1)
  return nonce
}

export async function send(step: string, signer: any, build: () => Promise<{ to?: any; data?: any; value?: any }>): Promise<any> {
  let entry = journal.find((item) => item.step === step)
  if (!entry) {
    const { to, data, value } = await build()
    const request = { to, data, value, from: signer.address }
    const gas = await patient(step, () => ethers.provider.estimateGas(request))
    const fees = await patient(step, () => ethers.provider.getFeeData())
    const nonce = await nextNonce(signer.address)
    const sent = await signer.sendTransaction({
      ...request, nonce, gasLimit: gas * 13n / 10n,
      maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    })
    entry = { step, hash: sent.hash, from: signer.address, nonce }
    journal.push(entry)
    write(journalPath, journal)
  }
  const { hash } = entry
  const receipt = await patient(`${step} ${hash}`, async () => {
    const found = await ethers.provider.getTransactionReceipt(hash)
    if (!found) throw new Error('мережа ще не підтвердила транзакцію')
    return found
  })
  if (entry.block === undefined) {
    Object.assign(entry, { block: receipt.blockNumber, gas: Number(receipt.gasUsed), status: receipt.status })
    write(journalPath, journal)
    if (!local) await patient(step, async () => {
      if (await ethers.provider.getBlockNumber() <= receipt.blockNumber) throw new Error('очікуємо наступний блок')
    })
  }
  if (receipt.status !== 1) throw new Error(`${step}: транзакцію відхилено, ${hash}`)
  console.log(`  ${step.padEnd(34)} ${String(receipt.gasUsed).padStart(9)} газу  ${hash}`)
  return receipt
}

export const call = (step: string, signer: any, contract: any, method: string, args: any[] = [], value = 0n) =>
  send(step, signer, async () => ({ to: await contract.getAddress(), data: contract.interface.encodeFunctionData(method, args), value }))

export async function create(name: string, args: any[]): Promise<{ contract: any; block: number }> {
  const receipt = await send(`Розгортання ${name}`, admin, async () => {
    const { abi, bytecode } = await artifacts.readArtifact(name)
    return { data: (await new ethers.ContractFactory(abi, bytecode).getDeployTransaction(...args)).data }
  })
  return { contract: await ethers.getContractAt(name, receipt.contractAddress), block: receipt.blockNumber }
}

export async function contracts(): Promise<{ selector: any; stakes: any; court: any; deployment: any }> {
  const deployment = loadDeployment()
  const at = (name: string) => ethers.getContractAt(name, deployment.contracts[name].address)
  return { selector: await at('ProposerSelector'), stakes: await at('StakeManager'), court: await at('SlashingCourt'), deployment }
}

export async function waitUntil(timestamp: bigint | number, what: string): Promise<void> {
  const target = Number(timestamp)
  const now = async () => (await ethers.provider.getBlock('latest'))!.timestamp
  const left = target - await now()
  if (left <= 0) return
  console.log(`  чекаємо ${local ? 'перемотуванням часу' : `близько ${left} с`}: ${what}`)
  if (local) {
    await ethers.provider.send('evm_setNextBlockTimestamp', [target])
    await ethers.provider.send('evm_mine', [])
    return
  }
  while (await now().catch(() => 0) < target) await sleep(4000)
}

export async function waitBlock(block: bigint | number): Promise<void> {
  if (local) await ethers.provider.send('evm_mine', [])
  while (await ethers.provider.getBlockNumber().catch(() => 0) < Number(block)) await sleep(3000)
}

export async function view<T>(what: string, action: () => Promise<T>, fits: (value: T) => boolean = () => true): Promise<T> {
  return patient(what, async () => {
    const value = await action()
    if (!fits(value)) throw new Error('вузол ще не бачить останнього блоку')
    return value
  })
}

const domain = async (contract: any) => ({ name: 'ValidatorReputation', version: '1', chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await contract.getAddress() })
const REGISTRATION = { Registration: [{ name: 'owner', type: 'address' }] }
const HEADER = { Header: [{ name: 'epoch', type: 'uint64' }, { name: 'slot', type: 'uint8' }, { name: 'blockHash', type: 'bytes32' }] }
export const signRegistration = async (stakes: any, key: any, owner: string) => key.signTypedData(await domain(stakes), REGISTRATION, { owner })
export const signHeader = async (court: any, key: any, header: any) => key.signTypedData(await domain(court), HEADER, header)
