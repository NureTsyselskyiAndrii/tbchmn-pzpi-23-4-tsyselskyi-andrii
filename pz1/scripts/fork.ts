import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createWallet } from '../src/crypto.ts'
import { createTransaction } from '../src/transaction.ts'
import type { Status } from '../src/node.ts'

const { values } = parseArgs({ options: { pause: { type: 'string', default: '0' } } })
const ports = [4101, 4102, 4103]
const [A, B, C] = ports.map((port) => `http://127.0.0.1:${port}`)
const data = mkdtempSync(join(tmpdir(), 'minichain-'))
const [alice, bob, carol] = [createWallet(), createWallet(), createWallet()]
const children: ChildProcess[] = []

async function call<T = any>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  const reply = (await response.json()) as any
  if (!response.ok) throw new Error(reply.error)
  return reply
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await condition().catch(() => false)) return
    await sleep(100)
  }
  throw new Error('Мережа не дійшла очікуваного стану за 10 секунд')
}

const statuses = () => Promise.all([A, B, C].map((url) => call<Status>(`${url}/status`)))
const sameTip = (urls: string[]) => until(async () => new Set((await statuses()).filter((s) => urls.includes(s.url)).map((s) => s.tip)).size === 1)

async function show(title: string): Promise<void> {
  console.log(`\n${title}`)
  for (const s of await statuses()) {
    console.log(`  вузол ${s.name}  ${s.online ? 'у мережі  ' : 'від\'єднано'}  блок ${s.height}  робота ${s.work}  вершина ${s.tip.slice(0, 12)}  черга ${s.mempool}`)
  }
  await sleep(Number(values.pause) * 1000)
}

try {
  ports.forEach((port, i) => {
    const peers = [A, B, C].filter((url) => !url.endsWith(String(port))).join(',')
    children.push(spawn(process.execPath, ['src/main.ts', '--name', 'ABC'[i], '--port', String(port), '--peers', peers, '--data', data], { stdio: 'ignore' }))
  })
  await until(async () => (await statuses()).length === 3)
  console.log(`Процеси вузлів: ${children.map((child) => child.pid).join(', ')}`)

  await call(`${A}/mine`, { address: alice.address })
  await call(`${A}/mine`, { address: alice.address })
  await sameTip([A, B, C])
  await show('1. Вузол A знайшов два блоки, усі вузли синхронні')

  await call(`${C}/connection`, { online: false })
  const { id } = await call(`${C}/transactions`, createTransaction(alice, bob.address, 30, 2, 0))
  await call(`${C}/mine`, { address: carol.address })
  await call(`${A}/mine`, { address: alice.address })
  await sameTip([A, B])
  await call(`${B}/mine`, { address: bob.address })
  await sameTip([A, B])
  await show(`2. C від'єднано: він підтвердив транзакцію ${id.slice(0, 12)} у своєму блоці 3, а A і B знайшли блоки 3 та 4`)

  await call(`${C}/connection`, { online: true })
  await call(`${C}/sync`, {})
  await sameTip([A, B, C])
  await until(async () => (await statuses()).every((s) => s.mempool === 1))
  await show('3. C повернувся й перейшов на ланцюг із більшою роботою, транзакція знову в черзі')
  const lost = await call(`${C}/accounts/${carol.address}`)
  console.log(`  винагорода C за відкинутий блок: баланс ${lost.balance}`)

  await call(`${C}/mine`, { address: carol.address })
  await sameTip([A, B, C])
  await show('4. C підтвердив повернуту транзакцію в блоці 5')
  for (const url of [A, B, C]) {
    const verdict = await call(`${url}/verify`)
    const account = await call(`${url}/accounts/${bob.address}`)
    console.log(`  ${url}: ланцюг ${verdict.ok ? 'коректний' : verdict.error}, баланс Боба ${account.balance}`)
  }
} finally {
  await Promise.all(children.map((child) => new Promise((resolve) => (child.once('exit', resolve), child.kill()))))
  rmSync(data, { recursive: true, force: true })
}
