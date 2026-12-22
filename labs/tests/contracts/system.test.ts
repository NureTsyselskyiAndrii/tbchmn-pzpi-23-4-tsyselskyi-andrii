import { expect } from 'chai'
import { APPEAL, DELAY, GWEI, INPUT, MIN, MODEL, ROUND, Status, deploy, ethers, evidence, key, loadFixture, mine, prove, skipEpochs, submit, time } from './fixture.ts'

describe('Система: сценарії та атаки', () => {
  it('головний сценарій: репутація падає, порушника карають, залишок повертають', async () => {
    const f = await loadFixture(deploy)
    for (let i = 0; i < 4; i++) { await skipEpochs(ROUND); await submit(f, [1, 2, 3], [9900, 500, 9800]) }
    expect(await f.selector.reputationOf(2)).to.equal(1000)
    expect(await f.selector.weightOf(1)).to.equal(6n * (await f.selector.weightOf(2)))
    await f.court.connect(f.reporter).reportDoubleSign(3, ...await evidence(f.court, key(3), await f.selector.currentEpoch()))
    await time.increase(APPEAL + 1)
    await f.court.finalize(1)
    await f.stakes.connect(f.reporter).claim()
    await time.increase(DELAY)
    await expect(f.stakes.connect(f.owners[2]).withdraw(3)).to.changeEtherBalance(ethers, f.owners[2], MIN * 8n / 10n)
    await f.selector.startEpoch()
    await mine(1)
    for (let slot = 0; slot < 32; slot++) await f.selector.selectProposer(slot)
    for (let slot = 0; slot < 32; slot++) expect(await f.selector.proposerOf(await f.selector.startedEpoch(), slot)).not.to.equal(3)
  })

  it('зламаний оракул не торкається коштів і за раунд забирає не більше 1000 пунктів', async () => {
    const f = await loadFixture(deploy)
    await skipEpochs(ROUND)
    await submit(f, [1, 2, 3], [0, 0, 0])
    await expect(submit(f, [1, 2, 3], [0, 0, 0])).to.be.revertedWithCustomError(f.selector, 'RoundTooEarly')
    for (const id of [1, 2, 3]) expect(await f.selector.reputationOf(id)).to.equal(4000)
    for (const call of [() => f.stakes.connect(f.oracle).slash(1, 2000, f.oracle), () => f.court.connect(f.oracle).resolveAppeal(1, 0)]) await expect(call()).to.be.revertedWithCustomError(f.stakes, 'AccessControlUnauthorizedAccount')
    await f.selector.connect(f.pauser).pause()
    await f.selector.replaceOracle(f.stranger)
    await f.selector.unpause()
    await skipEpochs(ROUND)
    await submit(f, [1, 2, 3], [10_000, 10_000, 10_000], { from: f.stranger })
    expect(await f.selector.reputationOf(1)).to.equal(4250)
  })

  it('повторний вхід під час виведення не спрацьовує', async () => {
    const f = await loadFixture(deploy)
    const attacker: any = await ethers.deployContract('ReentrantOwner', [f.stakes])
    await attacker.register(key(9).address, await prove(f.stakes, key(9), await attacker.getAddress()), { value: MIN })
    await attacker.exit()
    await time.increase(DELAY)
    await attacker.withdraw()
    expect([await attacker.blocked(), await ethers.provider.getBalance(attacker), await ethers.provider.getBalance(f.stakes)]).to.deep.equal([true, MIN, MIN * 3n])
  })

  it('повідомник без прийому коштів не блокує штраф', async () => {
    const f = await loadFixture(deploy)
    const reporter: any = await ethers.deployContract('RejectingReporter')
    await reporter.report(f.court, 1, ...await evidence(f.court, key(1), 0))
    await time.increase(APPEAL + 1)
    await f.court.finalize(1)
    expect((await f.stakes.validatorOf(1)).status).to.equal(Status.Slashed)
    await expect(reporter.claim(f.stakes)).to.be.revertedWithCustomError(f.stakes, 'TransferFailed')
  })

  it('донос на себе збитковий', async () => {
    const f = await loadFixture(deploy)
    await f.court.connect(f.owners[0]).reportDoubleSign(1, ...await evidence(f.court, key(1), 0))
    await time.increase(APPEAL + 1)
    await f.court.finalize(1)
    const lost = MIN - (await f.stakes.validatorOf(1)).stakeGwei * GWEI
    expect(await f.stakes.credits(f.owners[0])).to.equal(lost / 20n)
  })

  it('старі рішення лишаються доступними після зміни моделі', async () => {
    const f = await loadFixture(deploy)
    await skipEpochs(ROUND)
    await submit(f, [1], [0])
    const next = ethers.id('model-2')
    await f.selector.registerModel(next, 'cid2')
    await f.selector.activateModel(next)
    await f.selector.revokeModel(MODEL)
    await skipEpochs(ROUND)
    await submit(f, [1], [0], { model: next, input: ethers.id('2') })
    const [a, b] = [await f.selector.roundOf(1), await f.selector.roundOf(2)]
    expect([a.modelHash, a.inputHash, b.modelHash]).to.deep.equal([MODEL, INPUT, next])
  })
})
