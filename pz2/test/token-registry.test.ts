import { expect } from 'chai'
import { DAY, deploy, ethers, loadFixture, time } from './fixture.ts'

describe('PaymentToken', () => {
  it('випускає токени лише власник ролі', async () => {
    const { token, stranger } = await loadFixture(deploy)
    await token.mint(stranger, 5)
    expect(await token.balanceOf(stranger)).to.equal(5)
    await expect(token.connect(stranger).mint(stranger, 1)).to.be.revertedWithCustomError(token, 'AccessControlUnauthorizedAccount')
  })

  it('роздача доступна раз на добу', async () => {
    const { token, stranger } = await loadFixture(deploy)
    const at = (await time.latest()) + 10
    await time.setNextBlockTimestamp(at)
    await expect(token.connect(stranger).faucet()).to.emit(token, 'FaucetUsed').withArgs(stranger.address, ethers.parseEther('1000'), at + DAY)
    await time.setNextBlockTimestamp(at + DAY - 1)
    await expect(token.connect(stranger).faucet()).to.be.revertedWithCustomError(token, 'FaucetNotReady').withArgs(at + DAY)
    await time.setNextBlockTimestamp(at + DAY)
    await token.connect(stranger).faucet()
    expect(await token.balanceOf(stranger)).to.equal(ethers.parseEther('2000'))
  })
})

describe('UserRegistry', () => {
  it('реєструє користувача з початковою репутацією', async () => {
    const { registry, stranger } = await loadFixture(deploy)
    await expect(registry.connect(stranger).register('Олена')).to.emit(registry, 'UserRegistered').withArgs(stranger.address, 'Олена')
    const profile = await registry.profileOf(stranger)
    expect([profile.name, profile.reputation]).to.deep.equal(['Олена', 100n])
  })

  it('відхиляє повторну реєстрацію та некоректні імена', async () => {
    const { registry, customer, stranger } = await loadFixture(deploy)
    await expect(registry.connect(customer).register('x')).to.be.revertedWithCustomError(registry, 'AlreadyRegistered').withArgs(customer.address)
    for (const name of ['', 'x'.repeat(65)]) await expect(registry.connect(stranger).register(name)).to.be.revertedWithCustomError(registry, 'InvalidName')
  })

  it('репутацію змінює лише контракт угод', async () => {
    const { registry, customer } = await loadFixture(deploy)
    await expect(registry.recordOutcome(customer, 0)).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount')
  })

  it('репутація залишається в межах від 0 до 1000', async () => {
    const { registry, admin, customer, stranger } = await loadFixture(deploy)
    await registry.grantRole(await registry.ESCROW_ROLE(), admin)
    for (let i = 0; i < 4; i++) await registry.recordOutcome(customer, 1)
    expect((await registry.profileOf(customer)).reputation).to.equal(0)
    for (let i = 0; i < 101; i++) await registry.recordOutcome(customer, 0)
    const profile = await registry.profileOf(customer)
    expect([profile.reputation, profile.succeeded, profile.failed]).to.deep.equal([1000n, 101n, 4n])
    await expect(registry.recordOutcome(stranger, 0)).to.be.revertedWithCustomError(registry, 'NotRegistered').withArgs(stranger.address)
  })

  it('повертає користувачів сторінками', async () => {
    const { registry, customer, contractor, stranger } = await loadFixture(deploy)
    expect(await registry.userCount()).to.equal(2)
    expect((await registry.getUsers(0, 1)).users).to.deep.equal([customer.address])
    expect((await registry.getUsers(1, 50)).users).to.deep.equal([contractor.address])
    expect((await registry.getUsers(2, 1)).users).to.deep.equal([])
    for (const size of [0, 51]) await expect(registry.getUsers(0, size)).to.be.revertedWithCustomError(registry, 'InvalidPageSize').withArgs(size)
    await expect(registry.profileOf(stranger)).to.be.revertedWithCustomError(registry, 'NotRegistered').withArgs(stranger.address)
  })
})
