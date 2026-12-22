import { expect } from 'chai'
import { EPOCH, GWEI, INPUT, MIN, MODEL, ROUND, deploy, deployWith, ethers, key, loadFixture, mine, prove, skipEpochs, submit, time } from './fixture.ts'

const later = async () => {
  const f = await deploy()
  await skipEpochs(ROUND)
  return f
}
const OTHER = ethers.id('інша модель')

describe('ProposerSelector: моделі та оракул', () => {
  it('реєструє, вмикає та відкликає модель', async () => {
    const { selector } = await loadFixture(deploy)
    await expect(selector.registerModel(OTHER, 'cid')).to.emit(selector, 'ModelRegistered').withArgs(OTHER, 'cid')
    await expect(selector.activateModel(OTHER)).to.emit(selector, 'ModelActivated').withArgs(OTHER)
    expect(await selector.activeModel()).to.equal(OTHER)
    await expect(selector.revokeModel(MODEL)).to.emit(selector, 'ModelRevoked').withArgs(MODEL)
    expect(await selector.activeModel()).to.equal(OTHER)
    await selector.revokeModel(OTHER)
    expect(await selector.activeModel()).to.equal(ethers.ZeroHash)
    const model = await selector.modelOf(OTHER)
    expect([model.cid, model.revoked]).to.deep.equal(['cid', true])
  })

  it('відхиляє неправильні дії з моделями', async () => {
    const { selector } = await loadFixture(deploy)
    for (const [hash, cid] of [[ethers.ZeroHash, 'cid'], [OTHER, ''], [OTHER, 'x'.repeat(129)]]) {
      await expect(selector.registerModel(hash, cid)).to.be.revertedWithCustomError(selector, 'InvalidModel')
    }
    await expect(selector.registerModel(MODEL, 'cid')).to.be.revertedWithCustomError(selector, 'ModelAlreadyRegistered').withArgs(MODEL)
    await expect(selector.activateModel(OTHER)).to.be.revertedWithCustomError(selector, 'ModelNotRegistered').withArgs(OTHER)
    await selector.revokeModel(MODEL)
    await expect(selector.activateModel(MODEL)).to.be.revertedWithCustomError(selector, 'ModelAlreadyRevoked').withArgs(MODEL)
  })

  it('після відкликання моделі раунд не приймається', async () => {
    const f = await loadFixture(later)
    await f.selector.revokeModel(MODEL)
    await expect(submit(f, [1], [0])).to.be.revertedWithCustomError(f.selector, 'ModelNotActive').withArgs(MODEL)
    await expect(submit(f, [1], [0], { model: ethers.ZeroHash })).to.be.revertedWithCustomError(f.selector, 'ModelNotActive')
  })

  it('заміна оракула забирає роль у старої адреси', async () => {
    const f = await loadFixture(later)
    await expect(f.selector.replaceOracle(f.stranger)).to.emit(f.selector, 'OracleReplaced').withArgs(f.oracle.address, f.stranger.address)
    await expect(submit(f, [1], [0])).to.be.revertedWithCustomError(f.selector, 'AccessControlUnauthorizedAccount')
    await submit(f, [1], [0], { from: f.stranger })
    expect((await f.selector.roundOf(1)).oracle).to.equal(f.stranger.address)
    await expect(f.selector.replaceOracle(ethers.ZeroAddress)).to.be.revertedWithCustomError(f.selector, 'ZeroAddress')
  })

  it('другого оракула не можна додати навіть адміністратору', async () => {
    const { selector, stranger } = await loadFixture(deploy)
    await expect(selector.grantRole(await selector.ORACLE_ROLE(), stranger)).to.be.revertedWithCustomError(selector, 'AccessControlUnauthorizedAccount')
  })

  it('функції ролей недоступні стороннім', async () => {
    const f = await loadFixture(later)
    const as = f.selector.connect(f.stranger)
    for (const call of [() => as.registerModel(OTHER, 'x'), () => as.activateModel(MODEL), () => as.revokeModel(MODEL), () => as.replaceOracle(f.stranger), () => as.syncStake(1, 1), () => as.pause(), () => as.unpause(), () => submit(f, [1], [0], { from: f.stranger })]) {
      await expect(call()).to.be.revertedWithCustomError(f.selector, 'AccessControlUnauthorizedAccount')
    }
  })
})

describe('ProposerSelector: раунди', () => {
  it('зберігає результат, модель і хеш входу', async () => {
    const f = await loadFixture(later)
    await expect(submit(f, [1, 3], [4800, 9000])).to.emit(f.selector, 'RoundSubmitted').withArgs(1, ROUND, MODEL, INPUT)
      .to.emit(f.selector, 'ReputationChanged').withArgs(1, 1, 5000, 4800, 4800)
      .to.emit(f.selector, 'ReputationChanged').withArgs(1, 3, 5000, 9000, 5250)
    const r = await f.selector.roundOf(1)
    const result = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['uint32[]', 'uint16[]'], [[1, 3], [4800, 9000]]))
    expect([r.modelHash, r.inputHash, r.resultHash, r.epoch, r.submittedAt, r.oracle]).to.deep.equal([MODEL, INPUT, result, BigInt(ROUND), BigInt(await time.latest()), f.oracle.address])
  })

  it('обмежує крок униз, угору та межами', async () => {
    const f = await loadFixture(later)
    const expected = [[4000, 5250], [3000, 5500], [2000, 5750], [1000, 6000], [1000, 6250]]
    for (const [low, high] of expected) {
      await submit(f, [1, 2], [0, 10_000])
      expect([await f.selector.reputationOf(1), await f.selector.reputationOf(2)]).to.deep.equal([BigInt(low), BigInt(high)])
      await skipEpochs(ROUND)
    }
  })

  it('крок точний: 1000 униз і 250 угору', async () => {
    for (const [target, expected] of [[4001, 4001], [4000, 4000], [3999, 4000], [5249, 5249], [5250, 5250], [5251, 5250]]) {
      const f = await loadFixture(later)
      await submit(f, [1], [target])
      expect(await f.selector.reputationOf(1)).to.equal(expected)
    }
  })

  it('перераховує вагу та загальну суму', async () => {
    const f = await loadFixture(later)
    await submit(f, [1, 2, 3], [0, 10_000, 5000])
    const stake = MIN / GWEI
    expect(await f.selector.weightOf(1)).to.equal(stake * 4000n)
    expect(await f.selector.totalWeight()).to.equal(stake * (4000n + 5250n + 5000n))
  })

  it('не створює подію, якщо репутація не змінилася', async () => {
    const f = await loadFixture(later)
    await expect(submit(f, [1], [5000])).not.to.emit(f.selector, 'ReputationChanged')
  })

  it('відхиляє повтор, пропуск номера та ранній раунд', async () => {
    const f = await loadFixture(later)
    await expect(submit(f, [1], [0], { round: 2n })).to.be.revertedWithCustomError(f.selector, 'UnexpectedRound').withArgs(2, 1)
    await submit(f, [1], [0])
    await expect(submit(f, [1], [0], { round: 1n })).to.be.revertedWithCustomError(f.selector, 'UnexpectedRound').withArgs(1, 2)
    await skipEpochs(ROUND - 1)
    await expect(submit(f, [1], [0])).to.be.revertedWithCustomError(f.selector, 'RoundTooEarly').withArgs(2 * ROUND - 1, 2 * ROUND)
    await skipEpochs(1)
    await submit(f, [1], [0])
  })

  it('перший раунд теж чекає 20 епох', async () => {
    const f = await loadFixture(deploy)
    await expect(submit(f, [1], [0])).to.be.revertedWithCustomError(f.selector, 'RoundTooEarly').withArgs(0, ROUND)
  })

  it('відхиляє неправильні дані', async () => {
    const f = await loadFixture(later)
    const cases: [number[], number[], any, string][] = [
      [[], [], {}, 'EmptyRound'], [[1, 2], [0], {}, 'LengthMismatch'], [[2, 1], [0, 0], {}, 'IdsNotAscending'], [[1, 1], [0, 0], {}, 'IdsNotAscending'], [[0], [0], {}, 'IdsNotAscending'],
      [[1], [10_001], {}, 'ReputationOutOfRange'], [[4], [0], {}, 'UnknownValidator'], [[5000], [0], {}, 'UnknownValidator'], [[1], [0], { input: ethers.ZeroHash }, 'InvalidInputHash'], [[1], [0], { epoch: 1000 }, 'EpochFromFuture'], [[1], [0], { model: OTHER }, 'ModelNotActive'],
    ]
    for (const [ids, targets, extra, error] of cases) await expect(submit(f, ids, targets, extra), error).to.be.revertedWithCustomError(f.selector, error)
  })

  it('на паузі рішення не приймаються, вибір автора працює', async () => {
    const f = await loadFixture(later)
    await f.selector.connect(f.pauser).pause()
    await expect(submit(f, [1], [0])).to.be.revertedWithCustomError(f.selector, 'EnforcedPause')
    await f.selector.startEpoch()
    await mine(2)
    await f.selector.selectProposer(0)
    await f.selector.unpause()
    await submit(f, [1], [0])
  })
})

describe('ProposerSelector: вибір автора', () => {
  it('бере зерно з блоку після початку епохи', async () => {
    const { selector } = await loadFixture(later)
    await expect(selector.selectProposer(0)).to.be.revertedWithCustomError(selector, 'EpochNotStarted')
    await selector.startEpoch()
    const seedBlock = BigInt(await ethers.provider.getBlockNumber()) + 1n
    expect(await selector.seedBlock()).to.equal(seedBlock)
    await expect(selector.selectProposer(0)).to.be.revertedWithCustomError(selector, 'SeedNotReady').withArgs(seedBlock)
    await mine(1)
    const { hash } = (await ethers.provider.getBlock(seedBlock))!
    await expect(selector.selectProposer(0)).to.emit(selector, 'SeedFixed').withArgs(ROUND, hash)
    expect(await selector.seedOf(ROUND)).to.equal(hash)
  })

  it('записує одного автора для слоту', async () => {
    const { selector } = await loadFixture(later)
    await selector.startEpoch()
    await mine(1)
    await selector.selectProposer(31)
    const id = await selector.proposerOf(ROUND, 31)
    expect(Number(id)).to.be.within(1, 3)
    expect(await selector.proposerOf(ROUND, 30)).to.equal(0)
    await expect(selector.selectProposer(31)).to.be.revertedWithCustomError(selector, 'ProposerAlreadySelected').withArgs(ROUND, 31)
    await expect(selector.selectProposer(32)).to.be.revertedWithCustomError(selector, 'SlotOutOfRange').withArgs(32)
  })

  it('епоху можна почати один раз, прострочене зерно не приймається', async () => {
    const { selector } = await loadFixture(later)
    await selector.startEpoch()
    await expect(selector.startEpoch()).to.be.revertedWithCustomError(selector, 'EpochAlreadyStarted').withArgs(ROUND)
    await mine(300)
    await expect(selector.selectProposer(0)).to.be.revertedWithCustomError(selector, 'SeedExpired').withArgs(ROUND)
    await skipEpochs(1)
    await selector.startEpoch()
    await mine(1)
    await selector.selectProposer(0)
  })

  it('без активних валідаторів вибору немає', async () => {
    const { selector, stakes, owners } = await loadFixture(later)
    for (const id of [1, 2, 3]) await stakes.connect(owners[id - 1]).requestExit(id)
    await selector.startEpoch()
    await mine(1)
    await expect(selector.selectProposer(0)).to.be.revertedWithCustomError(selector, 'NoActiveValidators')
    expect(await selector.totalWeight()).to.equal(0)
  })

  it('дерево дає того самого автора, що й простий прохід', async () => {
    const f = await loadFixture(later)
    const { selector, stakes, owners } = f
    for (let i = 4; i <= 11; i++) await stakes.connect(owners[0]).register(key(i).address, await prove(stakes, key(i), owners[0].address), { value: MIN * BigInt(i) })
    await submit(f, [1, 4, 5, 9, 11], [0, 10_000, 4100, 0, 10_000])
    const weights = await Promise.all([...Array(11).keys()].map((i) => selector.weightOf(i + 1)))
    expect(await selector.totalWeight()).to.equal(weights.reduce((a: bigint, b: bigint) => a + b))
    await selector.startEpoch()
    await mine(1)
    for (let slot = 0; slot < 32; slot++) {
      await selector.selectProposer(slot)
      let x = BigInt(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['bytes32', 'uint8'], [await selector.seedOf(ROUND), slot]))) % (await selector.totalWeight())
      let id = 0
      while (x >= weights[id]) x -= weights[id++]
      expect(await selector.proposerOf(ROUND, slot)).to.equal(id + 1)
    }
  })

  it('межі відрізків у дереві точні', async () => {
    const [admin] = await ethers.getSigners()
    const selector: any = await ethers.deployContract('SelectorHarness', [admin, admin, EPOCH, ROUND])
    await selector.grantRole(await selector.STAKE_ROLE(), admin)
    const stakes = [[1, 1n], [2, 3n], [5, 2n], [1023, 4n]] as const
    let start = 0n
    for (const [id, stake] of stakes) await selector.syncStake(id, stake)
    for (const [id, stake] of stakes) {
      const end = start + stake * 5000n
      expect([await selector.find(start), await selector.find(end - 1n)]).to.deep.equal([BigInt(id), BigInt(id)])
      start = end
    }
  })

  it('частка слотів відповідає вазі', async () => {
    const f = await loadFixture(later)
    for (let i = 0; i < 4; i++) { await submit(f, [1, 2, 3], [0, 10_000, 10_000]); await skipEpochs(ROUND) }
    const counts = [0, 0, 0]
    for (let e = 0; e < 20; e++) {
      await f.selector.startEpoch()
      await mine(1)
      for (let slot = 0; slot < 32; slot++) await f.selector.selectProposer(slot)
      const epoch = await f.selector.startedEpoch()
      for (let slot = 0; slot < 32; slot++) counts[Number(await f.selector.proposerOf(epoch, slot)) - 1]++
      await time.increase(EPOCH)
    }
    const share = 1000 / 13_000
    const sigma = Math.sqrt(640 * share * (1 - share))
    expect(Math.abs(counts[0] - 640 * share)).to.be.below(4 * sigma)
  })

  it('місткість дерева обмежено', async () => {
    const { selector, stranger } = await loadFixture(deploy)
    await selector.grantRole(await selector.STAKE_ROLE(), stranger)
    const as = selector.connect(stranger)
    await as.syncStake(1023, 5)
    expect([await selector.weightOf(1023), await selector.weightOf(1024)]).to.deep.equal([25_000n, 0n])
    for (const id of [0, 1024]) await expect(as.syncStake(id, 1)).to.be.revertedWithCustomError(selector, 'CapacityExceeded').withArgs(id)
  })

  it('конструктор відхиляє нульові значення', async () => {
    const { selector, admin } = await loadFixture(deploy)
    const zero = ethers.ZeroAddress
    for (const args of [[zero, admin, 1, 1], [admin, zero, 1, 1]]) await expect(ethers.deployContract('ProposerSelector', args as any)).to.be.revertedWithCustomError(selector, 'ZeroAddress')
    for (const args of [[admin, admin, 0, 1], [admin, admin, 1, 0]]) await expect(ethers.deployContract('ProposerSelector', args as any)).to.be.revertedWithCustomError(selector, 'InvalidPeriod')
  })

  it('пакетне оновлення дає те саме дерево, що й поштучне', async () => {
    const ids = [1, 2, 3, 4, 6, 7]
    const targets = [0, 9000, 4500, 0, 10_000, 5000]
    const totals = []
    for (const name of ['ProposerSelector', 'OneByOneSelector'] as const) {
      const f = await deployWith(name, 7)
      await skipEpochs(ROUND)
      await submit(f, ids, targets)
      totals.push([await f.selector.totalWeight(), ...await Promise.all([1, 2, 3, 4, 5, 6, 7].map((id) => f.selector.weightOf(id)))])
    }
    expect(totals[0]).to.deep.equal(totals[1])
  })
})
