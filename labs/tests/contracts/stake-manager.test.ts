import { expect } from 'chai'
import { anyValue } from '@nomicfoundation/hardhat-ethers-chai-matchers/withArgs'
import { DELAY, GWEI, MIN, Status, deploy, ethers, key, loadFixture, opened, prove, time } from './fixture.ts'

const statusOf = async (stakes: any, id = 1) => (await stakes.validatorOf(id)).status

describe('StakeManager: реєстрація і стейк', () => {
  it('зберігає валідатора, вагу та події', async () => {
    const { stakes, selector, owners } = await loadFixture(deploy)
    const owner = owners[5]
    await expect(stakes.connect(owner).register(key(9).address, await prove(stakes, key(9), owner.address), { value: MIN * 2n }))
      .to.emit(stakes, 'ValidatorRegistered').withArgs(4, owner.address, key(9).address, MIN * 2n / GWEI)
      .to.emit(stakes, 'StatusChanged').withArgs(4, Status.None, Status.Active)
    const v = await stakes.validatorOf(4)
    expect([v.owner, v.signer, v.stakeGwei, v.status, v.withdrawableAt]).to.deep.equal([owner.address, key(9).address, MIN * 2n / GWEI, Status.Active, 0n])
    expect(await selector.weightOf(4)).to.equal(MIN * 2n / GWEI * 5000n)
    expect(await stakes.validatorCount()).to.equal(4)
  })

  it('приймає рівно мінімальний стейк і відхиляє менший', async () => {
    const { stakes, owners } = await loadFixture(deploy)
    const proof = await prove(stakes, key(9), owners[0].address)
    await expect(stakes.connect(owners[0]).register(key(9).address, proof, { value: MIN - GWEI }))
      .to.be.revertedWithCustomError(stakes, 'StakeTooSmall').withArgs(MIN - GWEI, MIN)
    await stakes.connect(owners[0]).register(key(9).address, proof, { value: MIN })
  })

  it('відхиляє дробові gwei', async () => {
    const { stakes, owners } = await loadFixture(deploy)
    await expect(stakes.connect(owners[0]).register(key(9).address, await prove(stakes, key(9), owners[0].address), { value: MIN + 1n }))
      .to.be.revertedWithCustomError(stakes, 'StakeNotWholeGwei').withArgs(MIN + 1n)
    await expect(stakes.connect(owners[0]).addStake(1, { value: 1n })).to.be.revertedWithCustomError(stakes, 'StakeNotWholeGwei')
  })

  it('відхиляє нульовий і вже використаний ключ', async () => {
    const { stakes, owners } = await loadFixture(deploy)
    await expect(stakes.register(ethers.ZeroAddress, '0x', { value: MIN })).to.be.revertedWithCustomError(stakes, 'ZeroAddress')
    await expect(stakes.connect(owners[0]).register(key(1).address, await prove(stakes, key(1), owners[0].address), { value: MIN }))
      .to.be.revertedWithCustomError(stakes, 'SignerAlreadyUsed').withArgs(key(1).address)
  })

  it('не дає перехопити чужий ключ: підпис прив\'язано до власника', async () => {
    const { stakes, owners, stranger } = await loadFixture(deploy)
    const proof = await prove(stakes, key(9), owners[0].address)
    for (const bad of [proof, '0x', '0x1234']) {
      await expect(stakes.connect(stranger).register(key(9).address, bad, { value: MIN }))
        .to.be.revertedWithCustomError(stakes, 'InvalidSignerProof').withArgs(key(9).address)
    }
  })

  it('збільшує стейк і вагу', async () => {
    const { stakes, selector, owners } = await loadFixture(deploy)
    await expect(stakes.connect(owners[0]).addStake(1, { value: GWEI * 7n })).to.emit(stakes, 'StakeIncreased').withArgs(1, 7, MIN / GWEI + 7n)
    expect(await selector.weightOf(1)).to.equal((MIN / GWEI + 7n) * 5000n)
  })

  it('відхиляє чужий, порожній і невчасний внесок', async () => {
    const { stakes, owners, stranger } = await loadFixture(deploy)
    await expect(stakes.connect(stranger).addStake(1, { value: GWEI })).to.be.revertedWithCustomError(stakes, 'NotValidatorOwner').withArgs(1, stranger.address)
    await expect(stakes.connect(owners[0]).addStake(1)).to.be.revertedWithCustomError(stakes, 'StakeTooSmall')
    await stakes.connect(owners[0]).requestExit(1)
    await expect(stakes.connect(owners[0]).addStake(1, { value: GWEI })).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(1, Status.Exiting)
  })
})

describe('StakeManager: вихід', () => {
  it('прибирає вагу одразу, а стейк віддає після затримки', async () => {
    const { stakes, selector, owners } = await loadFixture(deploy)
    await expect(stakes.connect(owners[0]).requestExit(1)).to.emit(stakes, 'ExitRequested').withArgs(1, anyValue)
      .to.emit(stakes, 'StatusChanged').withArgs(1, Status.Active, Status.Exiting)
    expect(await selector.weightOf(1)).to.equal(0)
    const { withdrawableAt } = await stakes.validatorOf(1)
    expect(withdrawableAt).to.equal(BigInt(await time.latest() + DELAY))
    await time.setNextBlockTimestamp(withdrawableAt - 1n)
    await expect(stakes.connect(owners[0]).withdraw(1, { gasLimit: 200_000 })).to.be.revertedWithCustomError(stakes, 'StakeStillLocked').withArgs(1, withdrawableAt)
    await time.setNextBlockTimestamp(withdrawableAt)
    const call = stakes.connect(owners[0]).withdraw(1, { gasLimit: 200_000 })
    await expect(call).to.emit(stakes, 'Withdrawn').withArgs(1, owners[0].address, MIN)
    await expect(call).to.changeEtherBalances(ethers, [owners[0], stakes], [MIN, -MIN])
    expect(await statusOf(stakes)).to.equal(Status.Withdrawn)
  })

  it('відхиляє чужий і повторний виклик', async () => {
    const { stakes, owners, stranger } = await loadFixture(deploy)
    await expect(stakes.connect(stranger).requestExit(1)).to.be.revertedWithCustomError(stakes, 'NotValidatorOwner')
    await expect(stakes.connect(owners[0]).withdraw(1)).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(1, Status.Active)
    await stakes.connect(owners[0]).requestExit(1)
    await expect(stakes.connect(owners[0]).requestExit(1)).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(1, Status.Exiting)
    await time.increase(DELAY)
    await stakes.connect(owners[0]).withdraw(1)
    await expect(stakes.connect(owners[0]).withdraw(1)).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(1, Status.Withdrawn)
    await expect(stakes.connect(stranger).withdraw(1)).to.be.revertedWithCustomError(stakes, 'NotValidatorOwner')
  })
})

describe('StakeManager: автомат станів', () => {
  const paths: Record<string, (stakes: any, owner: any, court: any) => Promise<void>> = {
    None: async () => {},
    Active: async () => {},
    Exiting: async (s, o) => { await s.connect(o).requestExit(1) },
    Frozen: async (s, _, c) => { await s.connect(c).freeze(1) },
    Slashed: async (s, _, c) => { await s.connect(c).freeze(1); await s.connect(c).slash(1, 2000, c.address) },
    Withdrawn: async (s, o) => { await s.connect(o).requestExit(1); await time.increase(DELAY); await s.connect(o).withdraw(1) },
  }
  const allowed: Record<string, string[]> = {
    None: [], Active: ['requestExit', 'freeze'], Exiting: ['withdraw', 'freeze'], Frozen: ['unfreeze', 'slash'], Slashed: ['withdraw'], Withdrawn: [],
  }
  for (const [state, enter] of Object.entries(paths)) {
    it(`${state}: дозволено ${allowed[state].join(', ') || 'нічого'}`, async () => {
      const f = await loadFixture(deploy)
      const { stakes, owners, stranger: court } = f
      await stakes.grantRole(await stakes.COURT_ROLE(), court)
      const id = state === 'None' ? 99 : 1
      await enter(stakes, owners[0], court)
      await time.increase(DELAY)
      const calls: Record<string, () => Promise<any>> = {
        requestExit: () => stakes.connect(owners[0]).requestExit.staticCall(id),
        withdraw: () => stakes.connect(owners[0]).withdraw.staticCall(id),
        freeze: () => stakes.connect(court).freeze.staticCall(id),
        unfreeze: () => stakes.connect(court).unfreeze.staticCall(id),
        slash: () => stakes.connect(court).slash.staticCall(id, 2000, court.address),
      }
      for (const [name, call] of Object.entries(calls)) {
        if (allowed[state].includes(name)) await call()
        else if (id === 99 && (name === 'requestExit' || name === 'withdraw')) await expect(call()).to.be.revertedWithCustomError(stakes, 'NotValidatorOwner')
        else await expect(call(), name).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(id, Status[state as keyof typeof Status])
      }
    })
  }

  it('після скасування справи повертає в той стан, що був', async () => {
    const { stakes, selector, owners, stranger: court } = await loadFixture(deploy)
    await stakes.grantRole(await stakes.COURT_ROLE(), court)
    const weight = await selector.weightOf(1)
    await stakes.connect(court).freeze(1)
    expect(await selector.weightOf(1)).to.equal(0)
    await stakes.connect(court).unfreeze(1)
    expect([await statusOf(stakes), await selector.weightOf(1)]).to.deep.equal([Status.Active, weight])
    await stakes.connect(owners[0]).requestExit(1)
    await stakes.connect(court).freeze(1)
    await stakes.connect(court).unfreeze(1)
    expect([await statusOf(stakes), await selector.weightOf(1)]).to.deep.equal([Status.Exiting, 0n])
  })
})

describe('StakeManager: штраф, виплати й доступ', () => {
  it('ділить штраф між повідомником і резервом до останнього wei', async () => {
    const { stakes, owners, stranger: court, reporter, treasury } = await loadFixture(deploy)
    await stakes.grantRole(await stakes.COURT_ROLE(), court)
    await stakes.connect(owners[0]).addStake(1, { value: GWEI * 13n })
    await stakes.connect(court).freeze(1)
    const stake = MIN / GWEI + 13n
    const penalty = stake * 1999n / 10000n * GWEI
    const reward = penalty * 500n / 10000n
    await expect(stakes.connect(court).slash(1, 1999, reporter)).to.emit(stakes, 'ValidatorSlashed').withArgs(1, penalty, reporter.address, reward)
    expect(await stakes.credits(reporter)).to.equal(reward)
    expect(await stakes.credits(treasury)).to.equal(penalty - reward)
    expect((await stakes.validatorOf(1)).stakeGwei * GWEI + penalty).to.equal(stake * GWEI)
    await expect(stakes.connect(reporter).claim()).to.changeEtherBalance(ethers, reporter, reward)
    await expect(stakes.connect(reporter).claim()).to.be.revertedWithCustomError(stakes, 'NothingToClaim').withArgs(reporter.address)
    await expect(stakes.connect(treasury).claim()).to.emit(stakes, 'CreditClaimed').withArgs(treasury.address, penalty - reward)
  })

  it('функції суду, пауза й зняття паузи доступні лише своїм ролям', async () => {
    const { stakes, admin, stranger, pauser } = await loadFixture(deploy)
    for (const from of [stranger, admin]) {
      const as = stakes.connect(from)
      for (const call of [() => as.freeze(1), () => as.unfreeze(1), () => as.slash(1, 1, from.address), () => as.pause()]) {
        await expect(call()).to.be.revertedWithCustomError(stakes, 'AccessControlUnauthorizedAccount')
      }
    }
    await stakes.connect(pauser).pause()
    await expect(stakes.connect(pauser).unpause()).to.be.revertedWithCustomError(stakes, 'AccessControlUnauthorizedAccount')
    await stakes.connect(admin).unpause()
  })

  it('на паузі не приймає стейк, але дозволяє вийти', async () => {
    const { stakes, owners, pauser } = await loadFixture(deploy)
    await stakes.connect(pauser).pause()
    await expect(stakes.connect(owners[0]).addStake(1, { value: GWEI })).to.be.revertedWithCustomError(stakes, 'EnforcedPause')
    await expect(stakes.connect(owners[0]).register(key(9).address, await prove(stakes, key(9), owners[0].address), { value: MIN })).to.be.revertedWithCustomError(stakes, 'EnforcedPause')
    await stakes.connect(owners[0]).requestExit(1)
    await time.increase(DELAY)
    await stakes.connect(owners[0]).withdraw(1)
  })

  it('конструктор відхиляє нульові адреси й нульовий мінімум', async () => {
    const { stakes, admin, selector } = await loadFixture(deploy)
    const zero = ethers.ZeroAddress
    for (const args of [[zero, selector, admin], [admin, zero, admin], [admin, selector, zero]]) {
      await expect(ethers.deployContract('StakeManager', [...args, 1, 1])).to.be.revertedWithCustomError(stakes, 'ZeroAddress')
    }
    await expect(ethers.deployContract('StakeManager', [admin, selector, admin, 0, 1])).to.be.revertedWithCustomError(stakes, 'StakeTooSmall')
  })

  it('баланс контракту дорівнює стейкам і нарахуванням після справи', async () => {
    const { stakes, court, reporter, treasury } = await loadFixture(opened)
    await time.increase(86_401)
    await court.finalize(1)
    let owed = (await stakes.credits(reporter)) + (await stakes.credits(treasury))
    for (const id of [1, 2, 3]) owed += (await stakes.validatorOf(id)).stakeGwei * GWEI
    expect(await ethers.provider.getBalance(stakes)).to.equal(owed)
  })
})
