import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const API = 'https://eth-sepolia.blockscout.com/api/v2/smart-contracts'
const PAUSE = 12_000
const ATTEMPTS = 6

const { contracts } = JSON.parse(readFileSync('deployments/sepolia.json', 'utf8'))
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

async function isVerified(address: string): Promise<boolean> {
  const response = await fetch(`${API}/${address}`, { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) return false
  return (await response.json() as { is_verified?: boolean }).is_verified === true
}

async function submit(name: string, address: string): Promise<string> {
  const { buildInfoId, inputSourceName } = json(`artifacts/contracts/${name}.sol/${name}.json`)
  const { solcLongVersion, input } = json(`artifacts/build-info/${buildInfoId}.json`)
  const form = new FormData()
  form.set('compiler_version', `v${solcLongVersion}`)
  form.set('contract_name', `${inputSourceName}:${name}`)
  form.set('autodetect_constructor_args', 'true')
  form.set('license_type', 'mit')
  form.set('files[0]', new Blob([JSON.stringify(input)], { type: 'application/json' }), 'input.json')
  const response = await fetch(`${API}/${address}/verification/via/standard-input`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) })
  return `${response.status} ${(await response.text()).slice(0, 200)}`
}

const waiting = new Map<string, string>()
for (const [name, { address }] of Object.entries<{ address: string }>(contracts)) {
  if (await isVerified(address)) console.log(`${name}: перевірено`)
  else {
    console.log(`${name}: заявку надіслано, відповідь ${await submit(name, address)}`)
    waiting.set(name, address)
  }
  await sleep(2000)
}
for (let attempt = 0; waiting.size && attempt < ATTEMPTS; attempt++) {
  await sleep(PAUSE)
  for (const [name, address] of waiting) {
    if (!(await isVerified(address))) continue
    console.log(`${name}: перевірено`)
    waiting.delete(name)
  }
}
for (const name of waiting.keys()) console.log(`${name}: ще в черзі, повторіть пізніше`)
for (const { address } of Object.values<{ address: string }>(contracts)) console.log(`https://eth-sepolia.blockscout.com/address/${address}?tab=contract`)
process.exitCode = waiting.size ? 1 : 0
