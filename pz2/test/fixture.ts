import { network } from 'hardhat'

export const connection = await network.create()
export const { ethers, networkHelpers } = connection
export const { time, loadFixture } = networkHelpers

export const DAY = 86_400
export const FEE = 100n
export const AMOUNT = ethers.parseEther('100')
export const State = { None: 0n, Created: 1n, Accepted: 2n, Submitted: 3n, Disputed: 4n, Completed: 5n, Resolved: 6n, Refunded: 7n, Cancelled: 8n }

export async function deploy() {
  const [admin, treasury, customer, contractor, arbiter, pauser, stranger] = await ethers.getSigners()
  const token = await ethers.deployContract('PaymentToken', [admin.address])
  const registry = await ethers.deployContract('UserRegistry', [admin.address])
  const escrow = await ethers.deployContract('Escrow', [admin.address, token, registry, treasury.address, FEE])
  await registry.grantRole(await registry.ESCROW_ROLE(), escrow)
  await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter)
  await escrow.grantRole(await escrow.PAUSER_ROLE(), pauser)
  for (const [user, name] of [[customer, 'Замовник'], [contractor, 'Виконавець']] as const) {
    await registry.connect(user).register(name)
    await token.mint(user, AMOUNT * 10n)
    await token.connect(user).approve(escrow, ethers.MaxUint256)
  }
  const deadline = (await time.latest()) + 7 * DAY
  return { admin, treasury, customer, contractor, arbiter, pauser, stranger, token, registry, escrow, deadline }
}

export async function created() {
  const f = await deploy()
  await f.escrow.connect(f.customer).createDeal(f.contractor, AMOUNT, f.deadline, 'Макет сайту')
  return f
}

export async function accepted() {
  const f = await created()
  await f.escrow.connect(f.contractor).acceptDeal(1)
  return f
}

export async function submitted() {
  const f = await accepted()
  await f.escrow.connect(f.contractor).submitWork(1, 'https://example.com/work')
  const { timer } = await f.escrow.getDeal(1)
  return { ...f, reviewEndsAt: Number(timer) }
}

export async function disputed() {
  const f = await submitted()
  await f.escrow.connect(f.customer).openDispute(1, 'Немає мобільної версії')
  const { timer } = await f.escrow.getDeal(1)
  return { ...f, arbitrationEndsAt: Number(timer) }
}
