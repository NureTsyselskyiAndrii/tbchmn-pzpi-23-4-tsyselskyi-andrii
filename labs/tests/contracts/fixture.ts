import { network } from 'hardhat'

export const connection = await network.create()
export const { ethers, networkHelpers } = connection
export const { time, loadFixture, mine } = networkHelpers

export const EPOCH = 384
export const ROUND = 20
export const DAY = 86_400
export const DELAY = 7 * DAY
export const APPEAL = DAY
export const RULING = 3 * DAY
export const EVIDENCE = 1350
export const GWEI = 10n ** 9n
export const MIN = ethers.parseEther('32')
export const Status = { None: 0n, Active: 1n, Exiting: 2n, Frozen: 3n, Slashed: 4n, Withdrawn: 5n }
export const Case = { None: 0n, Opened: 1n, Appealed: 2n, Penalized: 3n, Dismissed: 4n }
export const MODEL = ethers.sha256(ethers.toUtf8Bytes('model-1'))
export const INPUT = ethers.sha256(ethers.toUtf8Bytes('input-1'))

const HEADER = { Header: [{ name: 'epoch', type: 'uint64' }, { name: 'slot', type: 'uint8' }, { name: 'blockHash', type: 'bytes32' }] }
const REGISTRATION = { Registration: [{ name: 'owner', type: 'address' }] }
const { chainId } = await ethers.provider.getNetwork()
const domain = async (contract: any) => ({ name: 'ValidatorReputation', version: '1', chainId, verifyingContract: await contract.getAddress() })

export const key = (n: number) => new ethers.Wallet(ethers.id(`signer-${n}`))
export const prove = async (stakes: any, signer: any, owner: string) => signer.signTypedData(await domain(stakes), REGISTRATION, { owner })
export const header = (epoch: number | bigint, slot: number, text: string) => ({ epoch, slot, blockHash: ethers.id(text) })
export const sign = async (court: any, signer: any, h: any) => signer.signTypedData(await domain(court), HEADER, h)

export async function evidence(court: any, signer: any, epoch: number | bigint, slot = 3) {
  const first = header(epoch, slot, 'a')
  const second = header(epoch, slot, 'b')
  return [first, await sign(court, signer, first), second, await sign(court, signer, second)] as const
}

export async function deployWith(selectorName: 'ProposerSelector' | 'LinearSelector' | 'OneByOneSelector', count: number) {
  const [admin, oracle, treasury, arbiter, pauser, reporter, stranger, ...owners] = await ethers.getSigners()
  const selector: any = await ethers.deployContract(selectorName, [admin, oracle, EPOCH, ROUND])
  const stakes: any = await ethers.deployContract('StakeManager', [admin, selector, treasury, MIN / GWEI, DELAY])
  const court: any = await ethers.deployContract('SlashingCourt', [admin, stakes, selector, APPEAL, RULING, EVIDENCE])
  await selector.grantRole(await selector.STAKE_ROLE(), stakes)
  await selector.grantRole(await selector.MODEL_ADMIN_ROLE(), admin)
  await selector.grantRole(await selector.PAUSER_ROLE(), pauser)
  await stakes.grantRole(await stakes.COURT_ROLE(), court)
  await stakes.grantRole(await stakes.PAUSER_ROLE(), pauser)
  await court.grantRole(await court.ARBITER_ROLE(), arbiter)
  await selector.registerModel(MODEL, 'bafkmodel')
  await selector.activateModel(MODEL)
  for (let i = 1; i <= count; i++) {
    const owner = owners[(i - 1) % owners.length]
    await stakes.connect(owner).register(key(i).address, await prove(stakes, key(i), owner.address), { value: MIN })
  }
  return { admin, oracle, treasury, arbiter, pauser, reporter, stranger, owners, selector, stakes, court }
}

export const deploy = () => deployWith('ProposerSelector', 3)

export async function skipEpochs(count: number) {
  await time.increase(count * EPOCH)
}

export async function submit(f: any, ids: number[], targets: number[], overrides: any = {}) {
  const round = overrides.round ?? (await f.selector.lastRound()) + 1n
  const epoch = overrides.epoch ?? await f.selector.currentEpoch()
  return f.selector.connect(overrides.from ?? f.oracle).submitReputations(round, epoch, overrides.model ?? MODEL, overrides.input ?? INPUT, ids, targets)
}

export async function opened() {
  const f = await deploy()
  await skipEpochs(30)
  const epoch = await f.selector.currentEpoch()
  const proof = await evidence(f.court, key(1), epoch)
  await f.court.connect(f.reporter).reportDoubleSign(1, ...proof)
  return { ...f, epoch, proof }
}

export async function appealed() {
  const f = await opened()
  await f.court.connect(f.owners[0]).appeal(1, ethers.id('пояснення'))
  return f
}
