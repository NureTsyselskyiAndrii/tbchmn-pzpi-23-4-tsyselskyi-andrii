import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createWallet } from '../src/crypto.ts'
import { Node } from '../src/node.ts'
import { startServer } from '../src/server.ts'
import { createTransaction, txId } from '../src/transaction.ts'
import { testConfig } from './helpers.ts'
import { createServer } from 'node:http'

console.log = () => undefined
const nodes: Node[] = []
const servers: Server[] = []
const [alice, bob, carol] = [createWallet(), createWallet(), createWallet()]

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => probe.once('listening', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !condition(); i++) await sleep(10)
  assert.ok(condition(), 'умову не виконано за 3 секунди')
}

const sameTip = () => new Set(nodes.map((node) => node.chain.tip.hash)).size === 1

const post = (node: Node, path: string, body: unknown) => fetch(node.url + path, { method: 'POST', body: JSON.stringify(body) })

before(async () => {
  for (const name of ['A', 'B', 'C']) {
    const port = await freePort()
    const node = new Node(name, `http://127.0.0.1:${port}`, testConfig)
    servers.push(await startServer(node, port))
    nodes.push(node)
  }
  for (const node of nodes) for (const other of nodes) node.addPeer(other.url)
})

after(() => servers.forEach((server) => {
  server.closeAllConnections()
  server.close()
}))

test('знайдений блок і транзакція доходять до всіх вузлів', async () => {
  await nodes[0].mineBlock(alice.address)
  await until(sameTip)
  assert.equal(nodes[2].chain.state.balance(alice.address), 50)
  nodes[0].submit(createTransaction(alice, bob.address, 5, 1, 0))
  await until(() => nodes.every((node) => node.mempool.list.length === 1))
  await nodes[1].mineBlock(bob.address)
  await until(() => sameTip() && nodes.every((node) => node.mempool.list.length === 0))
  assert.equal(nodes[2].chain.state.balance(bob.address), 56)
})

test('після розгалуження перемагає ланцюг із більшою роботою, транзакція повертається в чергу', async () => {
  const [a, b, c] = nodes
  c.online = false
  const tx = createTransaction(alice, carol.address, 7, 1, 1)
  c.submit(tx)
  await c.mineBlock(carol.address)
  await a.mineBlock(alice.address)
  await until(() => a.chain.tip.hash === b.chain.tip.hash)
  await a.mineBlock(alice.address)
  await until(() => a.chain.tip.hash === b.chain.tip.hash)
  assert.notEqual(c.chain.tip.hash, a.chain.tip.hash)
  assert.equal(c.chain.heightOf(txId(tx)), 3)
  c.online = true
  assert.ok(await c.sync())
  assert.equal(c.chain.tip.hash, a.chain.tip.hash)
  assert.ok(c.mempool.has(txId(tx)))
  assert.equal(c.chain.state.balance(carol.address), 0)
  await until(() => nodes.every((node) => node.mempool.has(txId(tx))))
  await c.mineBlock(carol.address)
  await until(sameTip)
  assert.equal(a.chain.state.balance(carol.address), 58)
})

test('довший ланцюг із меншою роботою не приймається', () => {
  const node = new Node('X', 'http://127.0.0.1:1', testConfig)
  const heavy = structuredClone(nodes[0].chain.blocks)
  assert.equal(node.chain.replace([heavy[0]]), null)
  const light = heavy.map((block) => ({ ...block, header: { ...block.header, difficulty: 1 } }))
  assert.ok(light.length > 1)
  assert.equal(nodes[0].chain.replace([...light, ...light]), null)
})

test('підроблений ланцюг від сусіда відхиляється', () => {
  const forged = structuredClone(nodes[0].chain.blocks)
  forged[1].transactions[0].amount = 1_000_000
  forged.push({ ...forged[forged.length - 1], header: { ...forged[forged.length - 1].header, difficulty: 10 ** 9 } })
  const tip = nodes[0].chain.tip.hash
  assert.throws(() => nodes[0].chain.replace(forged), /Блок 1/)
  assert.equal(nodes[0].chain.tip.hash, tip)
})

test('REST API пояснює відмову', async () => {
  const [node] = nodes
  const reply = await post(node, '/transactions', { ...createTransaction(bob, alice.address, 1, 0, 0), amount: 9 })
  assert.equal(reply.status, 400)
  assert.match(((await reply.json()) as { error: string }).error, /Підпис недійсний/)
  assert.equal((await post(node, '/mine', { address: 'погана' })).status, 400)
  assert.equal((await fetch(node.url + '/nothing')).status, 404)
  assert.equal((await fetch(node.url + '/', {})).status, 200)
})

test('від\'єднаний вузол не відповідає сусідам', async () => {
  nodes[2].online = false
  assert.equal((await fetch(nodes[2].url + '/p2p/chain')).status, 503)
  nodes[2].online = true
  assert.equal((await fetch(nodes[2].url + '/p2p/chain')).status, 200)
})
