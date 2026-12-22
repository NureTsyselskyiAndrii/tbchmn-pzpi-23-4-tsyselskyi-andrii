import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWallet } from '../src/crypto.ts'
import { parseTransaction, txSize } from '../src/transaction.ts'
import { mineOn, scenario, testConfig } from './helpers.ts'

test('черга приймає правильну транзакцію', () => {
  const { mempool, alice, bob, pay } = scenario()
  mempool.add(pay(alice, bob, 10))
  assert.equal(mempool.list.length, 1)
})

test('черга відхиляє недійсний підпис', () => {
  const { mempool, alice, bob, pay } = scenario()
  assert.throws(() => mempool.add({ ...pay(alice, bob, 10), amount: 40 }), /Підпис недійсний/)
})

test('черга відхиляє дублікат', () => {
  const { mempool, alice, bob, pay } = scenario()
  const tx = pay(alice, bob, 10)
  mempool.add(tx)
  assert.throws(() => mempool.add(tx), /вже є в черзі/)
})

test('черга відхиляє nonce не по порядку', () => {
  const { mempool, alice, bob, pay } = scenario()
  assert.throws(() => mempool.add(pay(alice, bob, 10, 1, 5)), /не по порядку, очікується 0/)
})

test('баланс враховує транзакції, що вже чекають', () => {
  const { mempool, alice, bob, pay } = scenario()
  mempool.add(pay(alice, bob, 30, 0))
  assert.throws(() => mempool.add(pay(alice, bob, 30, 0)), /потрібно 30, доступно 20/)
  mempool.add(pay(alice, bob, 20, 0))
})

test('подвійна витрата всього балансу неможлива', () => {
  const { mempool, alice, bob, miner, pay } = scenario()
  mempool.add(pay(alice, bob, 50, 0))
  assert.throws(() => mempool.add(pay(alice, miner, 50, 0, 0)), /Nonce 0 уже використано/)
  assert.throws(() => mempool.add(pay(alice, miner, 50, 0, 1)), /Недостатньо коштів/)
})

test('підтверджену транзакцію не можна надіслати вдруге', () => {
  const { chain, mempool, alice, bob, miner, pay } = scenario()
  const tx = pay(alice, bob, 10)
  mempool.add(tx)
  mineOn(chain, miner.address, mempool)
  assert.equal(mempool.list.length, 0)
  assert.throws(() => mempool.add(tx), /підтверджена в блоці 2; Nonce 0 уже використано, очікується 1/)
})

test('у блок потрапляють транзакції з найбільшою комісією в межах розміру', () => {
  const size = 420
  const { chain, mempool, alice, bob, miner, pay } = scenario({ ...testConfig, maxBlockBytes: 1200 })
  const carol = createWallet()
  mineOn(chain, bob.address, mempool)
  mineOn(chain, carol.address, mempool)
  mempool.add(pay(alice, miner, 1, 1))
  mempool.add(pay(bob, miner, 1, 9))
  mempool.add(pay(carol, miner, 1, 5))
  assert.ok(mempool.list.every((tx) => txSize(tx) < size))
  const chosen = mempool.select(miner.address).slice(1)
  assert.deepEqual(chosen.map((tx) => tx.fee), [9, 5])
  mineOn(chain, miner.address, mempool)
  assert.deepEqual(mempool.list.map((tx) => tx.fee), [1])
})

test('транзакції одного відправника зберігають порядок nonce попри комісію', () => {
  const { mempool, alice, bob, miner, pay } = scenario()
  mempool.add(pay(alice, bob, 1, 1))
  mempool.add(pay(alice, bob, 1, 9))
  assert.deepEqual(mempool.select(miner.address).slice(1).map((tx) => tx.nonce), [0, 1])
})

test('розбір відхиляє некоректні поля', () => {
  const { alice, bob, pay } = scenario()
  const tx = pay(alice, bob, 1)
  for (const bad of [{ amount: -5 }, { amount: 0 }, { amount: 1.5 }, { fee: -1 }, { nonce: '0' }, { to: 'xyz' }, { from: null }]) {
    assert.throws(() => parseTransaction({ ...tx, ...bad }))
  }
  assert.throws(() => parseTransaction(null))
})
