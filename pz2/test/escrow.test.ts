import { expect } from 'chai'
import { AMOUNT, DAY, State, accepted, created, deploy, disputed, ethers, loadFixture, networkHelpers, submitted, time } from './fixture.ts'

const FEE_AMOUNT = AMOUNT / 100n
const PAYOUT = AMOUNT - FEE_AMOUNT
const stateOf = async (escrow: any, id = 1) => (await escrow.getDeal(id)).state

describe('Escrow: створення угоди', () => {
  it('переводить депозит на контракт і зберігає угоду', async () => {
    const { escrow, token, customer, contractor, deadline } = await loadFixture(deploy)
    await expect(escrow.connect(customer).createDeal(contractor, AMOUNT, deadline, 'Макет'))
      .to.emit(escrow, 'DealCreated').withArgs(1, customer.address, contractor.address, AMOUNT, deadline, 'Макет')
    expect(await token.balanceOf(escrow)).to.equal(AMOUNT)
    const deal = await escrow.getDeal(1)
    expect([deal.customer, deal.contractor, deal.amount, deal.deadline, deal.state])
      .to.deep.equal([customer.address, contractor.address, AMOUNT, BigInt(deadline), State.Created])
  })

  it('відхиляє нульову та завелику суму', async () => {
    const { escrow, customer, contractor, deadline } = await loadFixture(deploy)
    for (const amount of [0n, 2n ** 96n]) {
      await expect(escrow.connect(customer).createDeal(contractor, amount, deadline, 'x'))
        .to.be.revertedWithCustomError(escrow, 'InvalidAmount').withArgs(amount)
    }
  })

  it('приймає строк від наступної секунди до року, інші відхиляє', async () => {
    const { escrow, customer, contractor } = await loadFixture(deploy)
    const now = (await time.latest()) + 100
    for (const [deadline, ok] of [[now, false], [now + 1, true], [now + 365 * DAY, true], [now + 365 * DAY + 1, false]] as const) {
      const snapshot = await networkHelpers.takeSnapshot()
      await time.setNextBlockTimestamp(now)
      const call = escrow.connect(customer).createDeal(contractor, 1, deadline, 'x', { gasLimit: 500_000 })
      if (ok) await expect(call).to.emit(escrow, 'DealCreated')
      else await expect(call).to.be.revertedWithCustomError(escrow, 'InvalidDeadline').withArgs(deadline)
      await snapshot.restore()
    }
  })

  it('відхиляє угоду із собою', async () => {
    const { escrow, customer, deadline } = await loadFixture(deploy)
    await expect(escrow.connect(customer).createDeal(customer, 1, deadline, 'x')).to.be.revertedWithCustomError(escrow, 'SelfDeal')
  })

  it('відхиляє порожній і задовгий текст', async () => {
    const { escrow, customer, contractor, deadline } = await loadFixture(deploy)
    for (const text of ['', 'x'.repeat(513)]) {
      await expect(escrow.connect(customer).createDeal(contractor, 1, deadline, text)).to.be.revertedWithCustomError(escrow, 'InvalidText')
    }
    await escrow.connect(customer).createDeal(contractor, 1, deadline, 'x'.repeat(512))
  })

  it('вимагає реєстрації обох сторін', async () => {
    const { escrow, customer, contractor, stranger, deadline } = await loadFixture(deploy)
    for (const [from, to] of [[customer, stranger], [stranger, contractor]]) {
      await expect(escrow.connect(from).createDeal(to, 1, deadline, 'x'))
        .to.be.revertedWithCustomError(escrow, 'UserNotRegistered').withArgs(stranger.address)
    }
  })

  it('не створює угоду без дозволу на списання токенів', async () => {
    const { escrow, token, customer, contractor, deadline } = await loadFixture(deploy)
    await token.connect(customer).approve(escrow, 0)
    await expect(escrow.connect(customer).createDeal(contractor, 1, deadline, 'x')).to.be.revertedWithCustomError(token, 'ERC20InsufficientAllowance')
    expect(await escrow.dealCount()).to.equal(0)
  })
})

describe('Escrow: виконання', () => {
  it('виконавець приймає угоду', async () => {
    const { escrow, contractor } = await loadFixture(created)
    await expect(escrow.connect(contractor).acceptDeal(1)).to.emit(escrow, 'DealAccepted').withArgs(1)
    expect(await stateOf(escrow)).to.equal(State.Accepted)
  })

  it('прийняти угоду можна в момент дедлайну, але не після', async () => {
    const { escrow, contractor, deadline } = await loadFixture(created)
    const snapshot = await networkHelpers.takeSnapshot()
    await time.setNextBlockTimestamp(deadline + 1)
    await expect(escrow.connect(contractor).acceptDeal(1)).to.be.revertedWithCustomError(escrow, 'TooLate').withArgs(deadline)
    await snapshot.restore()
    await time.setNextBlockTimestamp(deadline)
    await escrow.connect(contractor).acceptDeal(1)
  })

  it('замовник скасовує неприйняту угоду і забирає депозит', async () => {
    const { escrow, token, customer } = await loadFixture(created)
    await expect(escrow.connect(customer).cancelDeal(1)).to.emit(escrow, 'DealCancelled').withArgs(1)
    await expect(escrow.connect(customer).withdraw()).to.changeTokenBalance(ethers, token, customer, AMOUNT)
  })

  it('прийняту угоду скасувати не можна', async () => {
    const { escrow, customer } = await loadFixture(accepted)
    await expect(escrow.connect(customer).cancelDeal(1)).to.be.revertedWithCustomError(escrow, 'WrongState').withArgs(1, State.Accepted)
  })

  it('роботу можна передати в момент дедлайну, але не після', async () => {
    const { escrow, contractor, deadline } = await loadFixture(accepted)
    const snapshot = await networkHelpers.takeSnapshot()
    await time.setNextBlockTimestamp(deadline + 1)
    await expect(escrow.connect(contractor).submitWork(1, 'x')).to.be.revertedWithCustomError(escrow, 'TooLate').withArgs(deadline)
    await snapshot.restore()
    await time.setNextBlockTimestamp(deadline)
    await expect(escrow.connect(contractor).submitWork(1, 'x')).to.emit(escrow, 'WorkSubmitted').withArgs(1, 'x', deadline + 3 * DAY)
  })

  it('порожній результат відхиляється', async () => {
    const { escrow, contractor } = await loadFixture(accepted)
    await expect(escrow.connect(contractor).submitWork(1, '')).to.be.revertedWithCustomError(escrow, 'InvalidText')
  })

  it('після прийняття роботи кошти і комісія розподіляються, репутація зростає', async () => {
    const { escrow, registry, customer, contractor, treasury } = await loadFixture(submitted)
    await expect(escrow.connect(customer).approveWork(1)).to.emit(escrow, 'DealCompleted').withArgs(1, PAYOUT, FEE_AMOUNT)
    expect(await escrow.withdrawable(contractor)).to.equal(PAYOUT)
    expect(await escrow.withdrawable(treasury)).to.equal(FEE_AMOUNT)
    for (const user of [customer, contractor]) expect((await registry.profileOf(user)).reputation).to.equal(110)
  })

  it('без комісії вся сума йде виконавцю', async () => {
    const { escrow, customer, contractor, treasury, deadline } = await loadFixture(deploy)
    await escrow.setFee(0)
    await escrow.connect(customer).createDeal(contractor, AMOUNT, deadline, 'x')
    await escrow.connect(contractor).acceptDeal(1)
    await escrow.connect(contractor).submitWork(1, 'x')
    await escrow.connect(customer).approveWork(1)
    expect(await escrow.withdrawable(contractor)).to.equal(AMOUNT)
    expect(await escrow.withdrawable(treasury)).to.equal(0)
  })

  it('зміна комісії не впливає на вже створені угоди', async () => {
    const { escrow, customer, contractor } = await loadFixture(submitted)
    await escrow.setFee(500)
    await escrow.connect(customer).approveWork(1)
    expect(await escrow.withdrawable(contractor)).to.equal(PAYOUT)
  })

  it('виконавець отримує оплату без відповіді лише після періоду перевірки', async () => {
    const { escrow, contractor, reviewEndsAt } = await loadFixture(submitted)
    await time.setNextBlockTimestamp(reviewEndsAt)
    await expect(escrow.connect(contractor).claimAfterReview(1)).to.be.revertedWithCustomError(escrow, 'TooEarly').withArgs(reviewEndsAt + 1)
    await time.setNextBlockTimestamp(reviewEndsAt + 1)
    await escrow.connect(contractor).claimAfterReview(1)
    expect(await escrow.withdrawable(contractor)).to.equal(PAYOUT)
  })

  it('замовник повертає депозит лише після дедлайну, репутація виконавця падає', async () => {
    const { escrow, registry, customer, contractor, deadline } = await loadFixture(accepted)
    await time.setNextBlockTimestamp(deadline)
    await expect(escrow.connect(customer).refundExpired(1)).to.be.revertedWithCustomError(escrow, 'TooEarly').withArgs(deadline + 1)
    await time.setNextBlockTimestamp(deadline + 1)
    await expect(escrow.connect(customer).refundExpired(1)).to.emit(escrow, 'DealRefunded').withArgs(1)
    expect(await escrow.withdrawable(customer)).to.equal(AMOUNT)
    expect((await registry.profileOf(contractor)).reputation).to.equal(70)
  })
})

describe('Escrow: спори', () => {
  it('спір відкривається до кінця перевірки, але не пізніше', async () => {
    const { escrow, customer, reviewEndsAt } = await loadFixture(submitted)
    const snapshot = await networkHelpers.takeSnapshot()
    await time.setNextBlockTimestamp(reviewEndsAt + 1)
    await expect(escrow.connect(customer).openDispute(1, 'x')).to.be.revertedWithCustomError(escrow, 'TooLate').withArgs(reviewEndsAt)
    await snapshot.restore()
    await time.setNextBlockTimestamp(reviewEndsAt)
    await expect(escrow.connect(customer).openDispute(1, 'x')).to.emit(escrow, 'DisputeOpened').withArgs(1, 'x', reviewEndsAt + 14 * DAY)
  })

  for (const [bps, contractorReputation, customerReputation] of [[7_000n, 110n, 70n], [5_000n, 100n, 100n], [2_000n, 70n, 110n]]) {
    it(`рішення ${bps / 100n} % виконавцю ділить депозит і змінює репутацію`, async () => {
      const { escrow, registry, arbiter, customer, contractor } = await loadFixture(disputed)
      const share = (AMOUNT * bps) / 10_000n
      await expect(escrow.connect(arbiter).resolveDispute(1, bps)).to.emit(escrow, 'DisputeResolved').withArgs(1, arbiter.address, share, AMOUNT - share)
      expect(await escrow.withdrawable(contractor)).to.equal(share)
      expect(await escrow.withdrawable(customer)).to.equal(AMOUNT - share)
      expect((await registry.profileOf(contractor)).reputation).to.equal(contractorReputation)
      expect((await registry.profileOf(customer)).reputation).to.equal(customerReputation)
    })
  }

  it('частка понад 100 % відхиляється', async () => {
    const { escrow, arbiter } = await loadFixture(disputed)
    await expect(escrow.connect(arbiter).resolveDispute(1, 10_001)).to.be.revertedWithCustomError(escrow, 'InvalidShare').withArgs(10_001)
  })

  it('арбітр не вирішує власний спір', async () => {
    const { escrow, customer, contractor } = await loadFixture(disputed)
    for (const party of [customer, contractor]) {
      await escrow.grantRole(await escrow.ARBITER_ROLE(), party)
      await expect(escrow.connect(party).resolveDispute(1, 0)).to.be.revertedWithCustomError(escrow, 'ArbiterIsParty')
    }
  })

  it('без рішення арбітра депозит ділиться навпіл після строку', async () => {
    for (const side of ['customer', 'contractor'] as const) {
      const f = await loadFixture(disputed)
      await time.setNextBlockTimestamp(f.arbitrationEndsAt)
      await expect(f.escrow.connect(f[side]).settleStaleDispute(1)).to.be.revertedWithCustomError(f.escrow, 'TooEarly').withArgs(f.arbitrationEndsAt + 1)
      await time.setNextBlockTimestamp(f.arbitrationEndsAt + 1)
      await f.escrow.connect(f[side]).settleStaleDispute(1)
      expect(await f.escrow.withdrawable(f.customer)).to.equal(AMOUNT / 2n)
      expect(await f.escrow.withdrawable(f.contractor)).to.equal(AMOUNT / 2n)
    }
  })
})

describe('Escrow: підпис EIP-712', () => {
  async function sign(f: any, signer: any, validUntil: number, dealId = 1) {
    const domain = { name: 'Escrow', version: '1', chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await f.escrow.getAddress() }
    const types = { Approval: [{ name: 'dealId', type: 'uint256' }, { name: 'validUntil', type: 'uint256' }] }
    return signer.signTypedData(domain, types, { dealId, validUntil })
  }

  it('стороння особа платить газ за замовника', async () => {
    const f = await loadFixture(submitted)
    const validUntil = f.reviewEndsAt
    await f.escrow.connect(f.stranger).approveWorkBySig(1, validUntil, await sign(f, f.customer, validUntil))
    expect(await stateOf(f.escrow)).to.equal(State.Completed)
  })

  it('відхиляє чужий підпис і підпис іншої угоди', async () => {
    const f = await loadFixture(submitted)
    for (const signature of [await sign(f, f.contractor, f.reviewEndsAt), await sign(f, f.customer, f.reviewEndsAt, 2)]) {
      await expect(f.escrow.approveWorkBySig(1, f.reviewEndsAt, signature)).to.be.revertedWithCustomError(f.escrow, 'InvalidSignature')
    }
  })

  it('відхиляє прострочений і повторно використаний підпис', async () => {
    const f = await loadFixture(submitted)
    const validUntil = (await time.latest()) + 100
    const signature = await sign(f, f.customer, validUntil)
    const snapshot = await networkHelpers.takeSnapshot()
    await time.setNextBlockTimestamp(validUntil + 1)
    await expect(f.escrow.approveWorkBySig(1, validUntil, signature)).to.be.revertedWithCustomError(f.escrow, 'TooLate').withArgs(validUntil)
    await snapshot.restore()
    await f.escrow.approveWorkBySig(1, validUntil, signature)
    await expect(f.escrow.approveWorkBySig(1, validUntil, signature)).to.be.revertedWithCustomError(f.escrow, 'WrongState').withArgs(1, State.Completed)
  })
})

describe('Escrow: ролі та стани', () => {
  it('кожну дію виконує лише потрібна сторона', async () => {
    const cases: [() => Promise<any>, string, any[], string][] = [
      [created, 'acceptDeal', [1], 'customer'], [created, 'cancelDeal', [1], 'contractor'],
      [accepted, 'submitWork', [1, 'x'], 'customer'], [accepted, 'refundExpired', [1], 'contractor'],
      [submitted, 'approveWork', [1], 'contractor'], [submitted, 'claimAfterReview', [1], 'customer'],
      [submitted, 'openDispute', [1, 'x'], 'contractor'], [disputed, 'settleStaleDispute', [1], 'stranger'],
    ]
    for (const [fixture, method, args, caller] of cases) {
      const f = await loadFixture(fixture)
      await expect(f.escrow.connect(f[caller])[method](...args), method).to.be.revertedWithCustomError(f.escrow, 'NotParty').withArgs(f[caller].address)
    }
  })

  it('дії в неправильному стані відхиляються', async () => {
    const { escrow, arbiter } = await loadFixture(created)
    const calls: [string, any[]][] = [['submitWork', [1, 'x']], ['refundExpired', [1]], ['approveWork', [1]], ['claimAfterReview', [1]],
      ['openDispute', [1, 'x']], ['settleStaleDispute', [1]], ['resolveDispute', [1, 0]], ['approveWorkBySig', [1, ethers.MaxUint256, '0x']]]
    for (const [method, args] of calls) {
      await expect((escrow.connect(arbiter) as any)[method](...args), method).to.be.revertedWithCustomError(escrow, 'WrongState').withArgs(1, State.Created)
    }
    for (const method of ['acceptDeal', 'cancelDeal', 'getDeal']) {
      await expect((escrow as any)[method](99), method).to.be.revertedWithCustomError(escrow, 'WrongState').withArgs(99, State.None)
    }
  })

  it('адміністративні функції захищено ролями', async () => {
    const { escrow, stranger, pauser } = await loadFixture(disputed)
    const outsider = escrow.connect(stranger)
    for (const call of [() => outsider.resolveDispute(1, 0), () => outsider.pause(), () => outsider.setFee(1), () => outsider.setTreasury(stranger), () => escrow.connect(pauser).unpause()]) {
      await expect(call()).to.be.revertedWithCustomError(escrow, 'AccessControlUnauthorizedAccount')
    }
  })

  it('комісія не перевищує 5 %, скарбниця не нульова', async () => {
    const { escrow, stranger } = await loadFixture(deploy)
    await expect(escrow.setFee(500)).to.emit(escrow, 'FeeChanged').withArgs(500)
    await expect(escrow.setFee(501)).to.be.revertedWithCustomError(escrow, 'InvalidShare').withArgs(501)
    await expect(escrow.setTreasury(stranger)).to.emit(escrow, 'TreasuryChanged').withArgs(stranger.address)
    await expect(escrow.setTreasury(ethers.ZeroAddress)).to.be.revertedWithCustomError(escrow, 'ZeroAddress')
  })

  it('конструктор відхиляє нульові адреси', async () => {
    const { admin, token, registry, treasury, escrow } = await loadFixture(deploy)
    const args = [admin.address, await token.getAddress(), await registry.getAddress(), treasury.address]
    for (let i = 0; i < args.length; i++) {
      const bad = args.map((value, j) => (i === j ? ethers.ZeroAddress : value))
      await expect(ethers.deployContract('Escrow', [...bad, 0] as any)).to.be.revertedWithCustomError(escrow, 'ZeroAddress')
    }
  })
})

describe('Escrow: зупинка, виплати, читання', () => {
  it('зупинка блокує нові угоди й рішення, але не завершення та виплату', async () => {
    const { escrow, token, customer, contractor, arbiter, pauser, deadline } = await loadFixture(submitted)
    await escrow.connect(customer).createDeal(contractor, AMOUNT, deadline, 'x')
    await escrow.connect(pauser).pause()
    for (const call of [() => escrow.connect(customer).createDeal(contractor, 1, deadline, 'x'), () => escrow.connect(contractor).acceptDeal(2), () => escrow.connect(arbiter).resolveDispute(1, 0)]) {
      await expect(call()).to.be.revertedWithCustomError(escrow, 'EnforcedPause')
    }
    await escrow.connect(customer).approveWork(1)
    await expect(escrow.connect(contractor).withdraw()).to.changeTokenBalance(ethers, token, contractor, PAYOUT)
    await escrow.unpause()
    await escrow.connect(contractor).acceptDeal(2)
  })

  it('кошти можна забрати лише один раз', async () => {
    const { escrow, contractor, customer } = await loadFixture(submitted)
    await escrow.connect(customer).approveWork(1)
    await expect(escrow.connect(contractor).withdraw()).to.emit(escrow, 'Withdrawn').withArgs(contractor.address, PAYOUT)
    await expect(escrow.connect(contractor).withdraw()).to.be.revertedWithCustomError(escrow, 'NothingToWithdraw')
  })

  it('угоди читаються сторінками', async () => {
    const { escrow, customer, contractor, deadline } = await loadFixture(deploy)
    for (let i = 1; i <= 5; i++) await escrow.connect(customer).createDeal(contractor, i, deadline, 'x')
    const amounts = async (offset: number, limit: number) => (await escrow.getDeals(offset, limit)).map((deal: any) => deal.amount)
    expect(await amounts(0, 2)).to.deep.equal([1n, 2n])
    expect(await amounts(4, 50)).to.deep.equal([5n])
    expect(await amounts(5, 1)).to.deep.equal([])
    for (const size of [0, 51]) await expect(escrow.getDeals(0, size)).to.be.revertedWithCustomError(escrow, 'InvalidPageSize').withArgs(size)
  })

  it('після випадкових угод баланс контракту дорівнює боргам і відкритим депозитам', async () => {
    const f = await loadFixture(deploy)
    const { escrow, token, customer, contractor, arbiter, treasury, deadline } = f
    let seed = 12345
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
    const asCustomer = escrow.connect(customer)
    const asContractor = escrow.connect(contractor)
    for (let id = 1; id <= 40; id++) {
      await asCustomer.createDeal(contractor, random(10_000) + 1, deadline, 'x')
      const path = random(6)
      if (path === 1) await asCustomer.cancelDeal(id)
      if (path >= 2) await asContractor.acceptDeal(id)
      if (path >= 3) await asContractor.submitWork(id, 'x')
      if (path === 4) await asCustomer.approveWork(id)
      if (path === 5) {
        await asCustomer.openDispute(id, 'x')
        await escrow.connect(arbiter).resolveDispute(id, random(10_001))
      }
      if (random(5) === 0 && (await escrow.withdrawable(contractor)) > 0n) await asContractor.withdraw()
      let owed = 0n
      for (const user of [customer, contractor, treasury]) owed += await escrow.withdrawable(user)
      for (const deal of await escrow.getDeals(0, 50)) if (deal.state <= State.Disputed) owed += deal.amount
      expect(await token.balanceOf(escrow)).to.equal(owed)
    }
  })
})

