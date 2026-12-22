import { spawnSync } from 'node:child_process'

const slither = process.env.SLITHER ?? 'slither'
const solc = process.env.SOLC ? ['--solc', process.env.SOLC] : []
let failed = false
for (const name of ['Escrow', 'UserRegistry', 'PaymentToken']) {
  const { status, error } = spawnSync(slither, [
    `contracts/${name}.sol`, ...solc,
    '--solc-remaps', '@openzeppelin/=node_modules/@openzeppelin/',
    '--solc-args', '--optimize --evm-version cancun',
    '--filter-paths', 'node_modules',
    '--fail-high',
  ], { stdio: 'inherit', env: { ...process.env, PYTHONUTF8: '1' } })
  if (error) throw error
  failed ||= status !== 0
}
process.exitCode = failed ? 1 : 0
