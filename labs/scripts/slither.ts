import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const accepted = ['weak-prng']
const slither = process.env.SLITHER ?? 'slither'
const solc = process.env.SOLC ? ['--solc', process.env.SOLC] : []
const work = mkdtempSync(join(tmpdir(), 'slither-'))
const blocking: string[] = []
for (const name of ['StakeManager', 'ProposerSelector', 'SlashingCourt']) {
  const json = join(work, `${name}.json`)
  const { status, error } = spawnSync(slither, [
    `contracts/${name}.sol`, ...solc,
    '--solc-remaps', '@openzeppelin/=node_modules/@openzeppelin/',
    '--solc-args', '--optimize --evm-version cancun',
    '--filter-paths', 'node_modules',
    '--json', json, '--fail-none',
  ], { stdio: 'inherit', env: { ...process.env, PYTHONUTF8: '1' } })
  if (error) throw error
  const { success, results } = JSON.parse(readFileSync(json, 'utf8'))
  if (status !== 0 || !success) throw new Error(`${name}: аналіз не завершено`)
  for (const { impact, check } of results.detectors ?? []) if (impact === 'High' && !accepted.includes(check)) blocking.push(`${name}: ${check}`)
}
rmSync(work, { recursive: true })
if (blocking.length) throw new Error(`Нерозібрані зауваження високого рівня: ${blocking.join(', ')}`)
console.log('Нерозібраних зауважень високого рівня немає')
