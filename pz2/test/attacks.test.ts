import { expect } from 'chai'
import { DAY, ethers, loadFixture, time } from './fixture.ts'

const VICTIM = 1000n
const STAKE = 100n

function scene(contract: 'Escrow' | 'VulnerableEscrow', tokenName: 'HookToken' | 'PaymentToken') {
  return async function fixture() {
    const [admin, victim, contractor, thief] = await ethers.getSigners()
    const token: any = tokenName === 'HookToken' ? await ethers.deployContract('HookToken') : await ethers.deployContract('PaymentToken', [admin.address])
    const registry = await ethers.deployContract('UserRegistry', [admin.address])
    const escrow: any = await ethers.deployContract(contract, [admin.address, token, registry, admin.address, 0])
    await registry.grantRole(await registry.ESCROW_ROLE(), escrow)
    await registry.connect(victim).register('Victim')
    await registry.connect(contractor).register('Contractor')
    await token.mint(victim, VICTIM)
    await token.connect(victim).approve(escrow, VICTIM)
    return { victim, contractor, thief, token, registry, escrow, deadline: (await time.latest()) + 7 * DAY }
  }
}

const vulnerableHook = scene('VulnerableEscrow', 'HookToken')
const safeHook = scene('Escrow', 'HookToken')
const vulnerableRole = scene('VulnerableEscrow', 'PaymentToken')
const safeRole = scene('Escrow', 'PaymentToken')

async function reenter(fixture: () => Promise<any>) {
  const { escrow, token, registry, victim, contractor, thief, deadline } = await loadFixture(fixture)
  await escrow.connect(victim).createDeal(contractor, VICTIM, deadline, 'x')
  const attacker = await ethers.deployContract('ReentrancyAttacker', [escrow, registry])
  await token.mint(attacker, STAKE)
  await attacker.connect(thief).attack(contractor, STAKE)
  return { attacker, stolen: (await token.balanceOf(attacker)) - STAKE, left: await token.balanceOf(escrow) }
}

async function fakeDispute(fixture: () => Promise<any>) {
  const f = await loadFixture(fixture)
  const attacker = await ethers.deployContract('FakeArbiter', [f.escrow, f.registry])
  await f.escrow.connect(f.victim).createDeal(attacker, VICTIM, f.deadline, 'x')
  await attacker.connect(f.thief).work(1)
  await f.escrow.connect(f.victim).openDispute(1, 'x')
  return { ...f, attacker }
}

describe('Атаки', () => {
  it('повторний вхід спустошує вразливий контракт', async () => {
    const { attacker, stolen, left } = await reenter(vulnerableHook)
    expect([stolen, left, await attacker.reentered()]).to.deep.equal([VICTIM, 0n, 10n])
  })

  it('повторний вхід проти правильного контракту повертає лише власний внесок', async () => {
    const { attacker, stolen, left } = await reenter(safeHook)
    expect([stolen, left, await attacker.reentered()]).to.deep.equal([0n, VICTIM, 0n])
  })

  it('без перевірки ролі виконавець сам присуджує собі депозит', async () => {
    const { attacker, token, thief } = await fakeDispute(vulnerableRole)
    await attacker.connect(thief).steal(1)
    expect(await token.balanceOf(attacker)).to.equal(VICTIM)
  })

  it('правильний контракт відхиляє рішення без ролі арбітра', async () => {
    const { attacker, escrow, token, thief } = await fakeDispute(safeRole)
    await expect(attacker.connect(thief).steal(1)).to.be.revertedWithCustomError(escrow, 'AccessControlUnauthorizedAccount')
    expect(await token.balanceOf(escrow)).to.equal(VICTIM)
  })
})
