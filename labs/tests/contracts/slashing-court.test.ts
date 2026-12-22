import { expect } from 'chai'
import { APPEAL, Case, DELAY, EVIDENCE, GWEI, MIN, RULING, Status, appealed, deploy, ethers, evidence, header, key, loadFixture, opened, sign, skipEpochs, time } from './fixture.ts'

const REASON = ethers.id('пояснення')

describe('SlashingCourt: докази', () => {
  it('відкриває справу, заморожує стейк і прибирає вагу', async () => {
    const f = await loadFixture(deploy)
    await skipEpochs(5)
    const proof = await evidence(f.court, key(1), 5)
    await expect(f.court.connect(f.reporter).reportDoubleSign(1, ...proof)).to.emit(f.court, 'CaseOpened').withArgs(1, 1, f.reporter.address, (value: string) => value !== ethers.ZeroHash)
      .to.emit(f.stakes, 'StatusChanged').withArgs(1, Status.Active, Status.Frozen)
    const item = await f.court.caseOf(1)
    expect([item.validatorId, item.status, item.reporter, item.deadline]).to.deep.equal([1n, Case.Opened, f.reporter.address, BigInt(await time.latest() + APPEAL)])
    expect(await f.selector.weightOf(1)).to.equal(0)
  })

  it('відхиляє той самий блок і різні слоти', async () => {
    const { court } = await loadFixture(deploy)
    const a = header(0, 1, 'a')
    const signature = await sign(court, key(1), a)
    await expect(court.reportDoubleSign(1, a, signature, a, signature)).to.be.revertedWithCustomError(court, 'SameBlock')
    for (const b of [header(0, 2, 'b'), header(1, 1, 'b')]) {
      await expect(court.reportDoubleSign(1, a, signature, b, await sign(court, key(1), b))).to.be.revertedWithCustomError(court, 'DifferentSlots')
    }
  })

  it('відхиляє чужі, зіпсовані підписи та невідомого валідатора', async () => {
    const { court } = await loadFixture(deploy)
    const [a, sa, b, sb] = await evidence(court, key(1), 0)
    const foreign = await sign(court, key(2), b)
    for (const [id, x, y] of [[1, sa, foreign], [1, foreign, sb], [1, '0x', sb], [2, sa, sb], [77, sa, sb]] as const) {
      await expect(court.reportDoubleSign(id, a, x, b, y)).to.be.revertedWithCustomError(court, 'InvalidSignature').withArgs(id)
    }
  })

  it('підпис для іншого контракту не підходить', async () => {
    const f = await loadFixture(deploy)
    const other = await ethers.deployContract('SlashingCourt', [f.admin, f.stakes, f.selector, APPEAL, RULING, EVIDENCE])
    await expect(f.court.reportDoubleSign(1, ...await evidence(other, key(1), 0))).to.be.revertedWithCustomError(f.court, 'InvalidSignature')
  })

  it('приймає доказ до кінця строку, пізніше й наперед відхиляє', async () => {
    const f = await loadFixture(deploy)
    const old = await evidence(f.court, key(1), 0)
    await expect(f.court.reportDoubleSign(1, ...await evidence(f.court, key(1), 1))).to.be.revertedWithCustomError(f.court, 'EvidenceFromFuture').withArgs(1, 0)
    await skipEpochs(EVIDENCE)
    await f.court.reportDoubleSign.staticCall(1, ...old)
    await skipEpochs(1)
    await expect(f.court.reportDoubleSign(1, ...old)).to.be.revertedWithCustomError(f.court, 'EvidenceTooOld').withArgs(0, 1)
  })

  it('доказ не можна використати вдруге, навіть переставивши блоки', async () => {
    const { court, proof } = await loadFixture(opened)
    const [a, sa, b, sb] = proof
    await expect(court.reportDoubleSign(1, a, sa, b, sb)).to.be.revertedWithCustomError(court, 'EvidenceAlreadyUsed')
    await expect(court.reportDoubleSign(1, b, sb, a, sa)).to.be.revertedWithCustomError(court, 'EvidenceAlreadyUsed')
  })

  it('другу справу проти замороженого валідатора не відкриває', async () => {
    const { court, stakes, epoch } = await loadFixture(opened)
    await expect(court.reportDoubleSign(1, ...await evidence(court, key(1), epoch, 4))).to.be.revertedWithCustomError(stakes, 'WrongStatus').withArgs(1, Status.Frozen)
  })

  it('ловить порушника, який уже почав вихід', async () => {
    const f = await loadFixture(deploy)
    await f.stakes.connect(f.owners[0]).requestExit(1)
    await f.court.connect(f.reporter).reportDoubleSign(1, ...await evidence(f.court, key(1), 0))
    await time.increase(DELAY)
    await expect(f.stakes.connect(f.owners[0]).withdraw(1)).to.be.revertedWithCustomError(f.stakes, 'WrongStatus').withArgs(1, Status.Frozen)
    await f.court.finalize(1)
    expect((await f.stakes.validatorOf(1)).status).to.equal(Status.Slashed)
  })
})

describe('SlashingCourt: апеляції та рішення', () => {
  it('власник подає апеляцію у строк', async () => {
    const { court, owners } = await loadFixture(opened)
    const deadline = (await court.caseOf(1)).deadline
    await time.setNextBlockTimestamp(deadline)
    await expect(court.connect(owners[0]).appeal(1, REASON, { gasLimit: 300_000 })).to.emit(court, 'CaseAppealed').withArgs(1, REASON, deadline + BigInt(RULING))
    const item = await court.caseOf(1)
    expect([item.status, item.appealHash]).to.deep.equal([Case.Appealed, REASON])
  })

  it('відхиляє чужу, порожню, запізнілу й повторну апеляцію', async () => {
    const { court, owners, stranger } = await loadFixture(opened)
    const as = court.connect(owners[0])
    await expect(court.connect(stranger).appeal(1, REASON)).to.be.revertedWithCustomError(court, 'NotValidatorOwner').withArgs(1, stranger.address)
    await expect(as.appeal(1, ethers.ZeroHash)).to.be.revertedWithCustomError(court, 'InvalidAppealHash')
    await expect(as.appeal(9, REASON)).to.be.revertedWithCustomError(court, 'WrongCaseStatus').withArgs(9, Case.None)
    await as.appeal(1, REASON)
    await expect(as.appeal(1, REASON)).to.be.revertedWithCustomError(court, 'WrongCaseStatus').withArgs(1, Case.Appealed)
  })

  it('після строку апеляцію не приймає', async () => {
    const { court, owners } = await loadFixture(opened)
    await time.increase(APPEAL + 1)
    await expect(court.connect(owners[0]).appeal(1, REASON)).to.be.revertedWithCustomError(court, 'DeadlinePassed')
  })

  it('арбітр виправдовує, і валідатор повертається до роботи', async () => {
    const f = await loadFixture(appealed)
    await expect(f.court.connect(f.arbiter).resolveAppeal(1, 0)).to.emit(f.court, 'CaseResolved').withArgs(1, Case.Dismissed, 0, f.arbiter.address)
    const v = await f.stakes.validatorOf(1)
    expect([v.status, v.stakeGwei]).to.deep.equal([Status.Active, MIN / GWEI])
    expect(await f.selector.weightOf(1)).to.be.above(0)
    await expect(f.court.reportDoubleSign(1, ...f.proof)).to.be.revertedWithCustomError(f.court, 'EvidenceAlreadyUsed')
  })

  it('арбітр зменшує штраф', async () => {
    const f = await loadFixture(appealed)
    await expect(f.court.connect(f.arbiter).resolveAppeal(1, 500)).to.emit(f.stakes, 'ValidatorSlashed').withArgs(1, MIN / 20n, f.reporter.address, MIN / 400n)
    expect((await f.court.caseOf(1)).status).to.equal(Case.Penalized)
  })

  it('відхиляє рішення без ролі, із завеликим штрафом і після строку', async () => {
    const f = await loadFixture(appealed)
    await expect(f.court.connect(f.stranger).resolveAppeal(1, 0)).to.be.revertedWithCustomError(f.court, 'AccessControlUnauthorizedAccount')
    const as = f.court.connect(f.arbiter)
    await expect(as.resolveAppeal(1, 2001)).to.be.revertedWithCustomError(f.court, 'PenaltyTooHigh').withArgs(2001, 2000)
    await expect(as.resolveAppeal(2, 0)).to.be.revertedWithCustomError(f.court, 'WrongCaseStatus').withArgs(2, Case.None)
    await time.increase(RULING + 1)
    await expect(as.resolveAppeal(1, 0)).to.be.revertedWithCustomError(f.court, 'DeadlinePassed')
  })

  it('арбітр не розглядає власну справу', async () => {
    const f = await loadFixture(appealed)
    for (const party of [f.owners[0], f.reporter]) {
      await f.court.grantRole(await f.court.ARBITER_ROLE(), party)
      await expect(f.court.connect(party).resolveAppeal(1, 0)).to.be.revertedWithCustomError(f.court, 'ArbiterIsParty').withArgs(1)
    }
  })

  it('без апеляції справу завершує будь-хто, але не раніше строку', async () => {
    const f = await loadFixture(opened)
    const { deadline } = await f.court.caseOf(1)
    await time.setNextBlockTimestamp(deadline)
    await expect(f.court.connect(f.stranger).finalize(1, { gasLimit: 300_000 })).to.be.revertedWithCustomError(f.court, 'DeadlineNotPassed').withArgs(1, deadline)
    await expect(f.court.connect(f.stranger).finalize(1)).to.emit(f.court, 'CaseResolved').withArgs(1, Case.Penalized, 2000, f.stranger.address)
    expect((await f.stakes.validatorOf(1)).stakeGwei).to.equal(MIN / GWEI * 8n / 10n)
    await expect(f.court.finalize(1)).to.be.revertedWithCustomError(f.court, 'WrongCaseStatus').withArgs(1, Case.Penalized)
  })

  it('якщо арбітр мовчить, діє базовий штраф', async () => {
    const f = await loadFixture(appealed)
    await expect(f.court.finalize(1)).to.be.revertedWithCustomError(f.court, 'DeadlineNotPassed')
    await time.increase(RULING + 1)
    await f.court.finalize(1)
    expect((await f.stakes.validatorOf(1)).status).to.equal(Status.Slashed)
  })

  it('конструктор вимагає, щоб затримка виведення покривала строк доказів', async () => {
    const { court, admin, stakes, selector } = await loadFixture(deploy)
    const make = (...args: any[]) => ethers.deployContract('SlashingCourt', args as any)
    await expect(make(admin, stakes, selector, 1, 1, 1575)).to.be.revertedWithCustomError(court, 'InvalidPeriod')
    await make(admin, stakes, selector, 1, 1, 1574)
    for (const bad of [[0, 1, 1], [1, 0, 1], [1, 1, 0]]) await expect(make(admin, stakes, selector, ...bad)).to.be.revertedWithCustomError(court, 'InvalidPeriod')
    const zero = ethers.ZeroAddress
    for (const bad of [[zero, stakes, selector], [admin, zero, selector], [admin, stakes, zero]]) await expect(make(...bad, 1, 1, 1)).to.be.revertedWithCustomError(court, 'ZeroAddress')
  })
})
