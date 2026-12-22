import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blockHash, meetsTarget, rootOf, targetOf } from '../src/block.ts'
import { Blockchain, expectedDifficulty, verifyChain } from '../src/chain.ts'
import { addressOf, canonical, createWallet, sha256 } from '../src/crypto.ts'
import { LightClient } from '../src/light.ts'
import { EMPTY_ROOT, merkleProof, merkleRoot, verifyProof } from '../src/merkle.ts'
import { createCoinbase, createTransaction, signatureError, txId, txSize } from '../src/transaction.ts'
import { mineOn, scenario, seal, testConfig } from './helpers.ts'

test('SHA-256 збігається з еталонним значенням', () => {
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('серіалізація не залежить від порядку ключів', () => {
  assert.equal(canonical({ b: 1, a: { d: 2, c: 3 } }), canonical({ a: { c: 3, d: 2 }, b: 1 }))
})

test('адреса є хешем публічного ключа', () => {
  const wallet = createWallet()
  assert.equal(wallet.address, addressOf(wallet.publicKey))
  assert.match(wallet.address, /^[0-9a-f]{40}$/)
})

test('правильний підпис приймається, зміна будь-якого поля його ламає', () => {
  const tx = createTransaction(createWallet(), createWallet().address, 10, 1, 0)
  assert.equal(signatureError(tx), null)
  for (const change of [{ amount: 11 }, { fee: 0 }, { nonce: 1 }, { to: createWallet().address }]) {
    assert.equal(signatureError({ ...tx, ...change }), 'Підпис недійсний')
  }
})

test('чужий ключ не підходить до адреси відправника', () => {
  const [owner, thief] = [createWallet(), createWallet()]
  const tx = createTransaction({ ...thief, address: owner.address }, thief.address, 10, 1, 0)
  assert.match(signatureError(tx)!, /не відповідає адресі/)
})

test('корінь Меркла для парної кількості', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(sha256)
  assert.equal(merkleRoot([a, b, c, d]), sha256(sha256(a + b) + sha256(c + d)))
})

test('корінь Меркла для непарної кількості дублює останній хеш', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(sha256)
  assert.equal(merkleRoot([a, b, c]), sha256(sha256(a + b) + sha256(c + c)))
})

test('корінь Меркла для п\'яти транзакцій дублює хеш на двох рівнях', () => {
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map(sha256)
  const ee = sha256(e + e)
  assert.equal(merkleRoot([a, b, c, d, e]), sha256(sha256(sha256(a + b) + sha256(c + d)) + sha256(ee + ee)))
})

test('корінь Меркла для однієї транзакції та порожнього списку', () => {
  assert.equal(merkleRoot([sha256('a')]), sha256('a'))
  assert.equal(merkleRoot([]), EMPTY_ROOT)
})

test('доказ Меркла працює для кожної позиції при 1–9 транзакціях', () => {
  for (let count = 1; count <= 9; count++) {
    const ids = Array.from({ length: count }, (_, i) => sha256(`tx${i}`))
    ids.forEach((id, i) => {
      const proof = merkleProof(ids, i)
      assert.ok(verifyProof(id, proof, merkleRoot(ids)))
      assert.ok(!verifyProof(sha256('чужа'), proof, merkleRoot(ids)))
    })
  }
})

test('легкий клієнт підтверджує транзакцію лише за заголовками', () => {
  const { chain, mempool, alice, bob, miner, pay } = scenario()
  const tx = pay(alice, bob, 5)
  mempool.add(tx)
  const block = mineOn(chain, miner.address, mempool)
  mineOn(chain, miner.address, mempool)
  const client = new LightClient(chain.blocks.map((b) => b.header), chain.blocks[0].hash)
  const proof = merkleProof(block.transactions.map(txId), 1)
  assert.equal(client.confirmations({ id: txId(tx), height: 2, proof }), 2)
  assert.equal(client.confirmations({ id: sha256('немає'), height: 2, proof }), 0)
})

test('складність 16 відповідає одному шістнадцятковому нулю', () => {
  assert.equal(targetOf(16), '0' + 'f'.repeat(63))
  assert.ok(meetsTarget('0' + 'f'.repeat(63), 16))
  assert.ok(!meetsTarget('1' + '0'.repeat(63), 16))
})

test('складність зростає, коли блоки надто швидкі, і спадає, коли повільні', () => {
  const config = { ...testConfig, initialDifficulty: 1600, retargetInterval: 5, targetBlockMs: 1000 }
  const build = (step: number) => {
    const chain = new Blockchain(config)
    for (let height = 1; height < 5; height++) {
      chain.blocks.push({ ...chain.blocks[0], header: { ...chain.blocks[0].header, height, timestamp: 1e12 + height * step } })
    }
    return expectedDifficulty(chain.blocks, 5, config)
  }
  assert.equal(build(500), 3200)
  assert.equal(build(1000), 1600)
  assert.equal(build(2000), 800)
  assert.equal(build(1), 6400)
  assert.equal(build(100_000), 400)
})

test('майнер отримує винагороду з комісіями, загальна кількість монет зберігається', () => {
  const { chain, mempool, alice, bob, miner, pay } = scenario()
  mempool.add(pay(alice, bob, 20, 3))
  mineOn(chain, miner.address, mempool)
  assert.equal(chain.state.balance(alice.address), 27)
  assert.equal(chain.state.balance(bob.address), 20)
  assert.equal(chain.state.balance(miner.address), 53)
  assert.equal(chain.state.total(), 100)
})

test('завищена винагорода відхиляється', () => {
  const { chain, miner } = scenario()
  const transactions = [createCoinbase(miner.address, 51, 2)]
  assert.throws(() => chain.add(seal(chain.nextHeader(transactions), transactions)), /винагорода/)
})

test('блок без доказу роботи та з чужою складністю відхиляється', () => {
  const { chain, miner } = scenario()
  const transactions = [createCoinbase(miner.address, 50, 2)]
  const header = chain.nextHeader(transactions)
  let nonce = 0
  while (meetsTarget(blockHash({ ...header, nonce }), header.difficulty)) nonce++
  const weak = { ...header, nonce }
  assert.throws(() => chain.add({ header: weak, hash: blockHash(weak), transactions }), /не відповідає складності/)
  assert.throws(() => chain.add(seal({ ...header, difficulty: 1 }, transactions)), /Складність 1, очікується 16/)
})

test('блок із часом у майбутньому або в минулому відхиляється', () => {
  const { chain, miner } = scenario()
  const transactions = [createCoinbase(miner.address, 50, 2)]
  const header = chain.nextHeader(transactions)
  assert.throws(() => chain.add(seal({ ...header, timestamp: Date.now() + 600_000 }, transactions)), /майбутньому/)
  assert.throws(() => chain.add(seal({ ...header, timestamp: chain.tip.header.timestamp }, transactions)), /Час блоку/)
})

test('блок понад дозволений розмір відхиляється', () => {
  const { chain, mempool, alice, bob, miner, pay } = scenario()
  const big = Array.from({ length: 25 }, (_, i) => pay(alice, bob, 1, 0, i))
  assert.ok(big.reduce((sum, tx) => sum + txSize(tx), 0) > chain.config.maxBlockBytes)
  const transactions = [createCoinbase(miner.address, 50, 2), ...big]
  assert.throws(() => chain.add(seal(chain.nextHeader(transactions), transactions)), /завеликий/)
  assert.equal(mempool.list.length, 0)
})

test('ланцюг відновлюється з файлу, пошкоджений файл не приймається', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minichain-'))
  try {
    const file = join(dir, 'chain.json')
    const chain = new Blockchain(testConfig, file)
    const wallet = createWallet()
    mineOn(chain, wallet.address)
    mineOn(chain, wallet.address)
    const restored = new Blockchain(testConfig, file)
    assert.equal(restored.tip.hash, chain.tip.hash)
    assert.equal(restored.state.balance(wallet.address), 100)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"amount":50', '"amount":90'))
    assert.throws(() => new Blockchain(testConfig, file), /пошкоджено.*Блок 1/)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('повна перевірка знаходить зміну будь-якого поля заголовка', () => {
  const { chain, miner } = scenario()
  mineOn(chain, miner.address)
  mineOn(chain, miner.address)
  assert.ok(chain.verify().ok)
  for (const field of ['height', 'timestamp', 'prevHash', 'merkleRoot', 'difficulty', 'nonce'] as const) {
    const blocks = structuredClone(chain.blocks)
    const header = blocks[2].header as Record<string, unknown>
    header[field] = typeof header[field] === 'number' ? (header[field] as number) + 1 : '1'.repeat(64)
    const verdict = verifyChain(blocks, chain.config)
    assert.ok(!verdict.ok && verdict.height === 2, field)
  }
})

test('корінь блоку змінюється разом із порядком транзакцій', () => {
  const { alice, bob, pay } = scenario()
  const [a, b] = [pay(alice, bob, 1, 0, 0), pay(alice, bob, 2, 0, 1)]
  assert.notEqual(rootOf([a, b]), rootOf([b, a]))
})
