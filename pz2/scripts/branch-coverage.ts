import { spawnSync } from 'node:child_process'
import { cpSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const work = '.branch-coverage'
const files = ['Escrow', 'UserRegistry', 'PaymentToken']
rmSync(work, { recursive: true, force: true })
for (const path of ['contracts', 'test', 'hardhat.config.ts', 'package.json']) cpSync(path, join(work, path), { recursive: true })
symlinkSync(join(process.cwd(), 'node_modules'), join(work, 'node_modules'), 'junction')

function closing(text: string, start: number, open: string, close: string): number {
  for (let i = start, depth = 0; ; i++) {
    if (text[i] === open) depth++
    if (text[i] === close && --depth === 0) return i
  }
}

function markBranches(source: string): string {
  let result = ''
  let rest = source
  for (;;) {
    const start = rest.search(/\bif \(/)
    if (start < 0) return result + rest
    const conditionEnd = closing(rest, start + 3, '(', ')')
    const block = rest.slice(conditionEnd + 1).trimStart().startsWith('{')
    const bodyStart = block ? rest.indexOf('{', conditionEnd) + 1 : conditionEnd + 1
    const bodyEnd = block ? closing(rest, bodyStart - 1, '{', '}') : rest.indexOf(';', conditionEnd) + 1
    const after = rest.slice(block ? bodyEnd + 1 : bodyEnd)
    const body = markBranches(rest.slice(bodyStart, bodyEnd))
    result += `${rest.slice(0, conditionEnd + 1)} {\nassert(true); // BRANCH\n${body}\n}`
    const other = after.match(/^\s*else(?= )/)
    if (!other) {
      result += ' else {\nassert(true); // BRANCH\n}'
      rest = after
    } else if (/^\s*else if/.test(after)) {
      result += ' else '
      rest = after.slice(other[0].length).trimStart()
    } else {
      const open = after.indexOf('{')
      result += ' else {\nassert(true); // BRANCH\n'
      rest = after.slice(open + 1)
    }
  }
}

for (const name of files) {
  const path = join(work, 'contracts', `${name}.sol`)
  const source = readFileSync(path, 'utf8')
  if (/\?[^/]*:/.test(source.replace(/\/\/.*/g, ''))) throw new Error(`${name}: тернарний оператор не підтримується`)
  writeFileSync(path, markBranches(source))
}

rmSync(join(work, 'test', 'gas.test.ts'))
const run = spawnSync(process.execPath, [join(process.cwd(), 'node_modules/hardhat/dist/src/cli.js'), 'test', 'mocha', '--coverage'], { cwd: work, encoding: 'utf8' })
if (run.status !== 0) throw new Error(run.stdout + run.stderr)

const lcov = readFileSync(join(work, 'coverage', 'lcov.info'), 'utf8')
let total = 0
let covered = 0
for (const section of lcov.split('end_of_record')) {
  const name = files.find((file) => section.includes(`${file}.sol`))
  if (!name) continue
  const hits = new Map([...section.matchAll(/^DA:(\d+),(\d+)/gm)].map(([, line, count]) => [Number(line), Number(count)]))
  const lines = readFileSync(join(work, 'contracts', `${name}.sol`), 'utf8').split('\n')
  const branches = lines.flatMap((line, i) => (line.includes('// BRANCH') ? [i + 1] : []))
  if (branches.some((line) => !hits.has(line))) throw new Error(`${name}: не всі гілки потрапили у звіт`)
  const done = branches.filter((line) => hits.get(line)! > 0)
  for (const line of branches) if (!done.includes(line)) console.log(`  не покрито: ${name}, біля «${lines[line - 2].trim()}»`)
  console.log(`${name.padEnd(14)} гілок ${String(branches.length).padStart(3)}, покрито ${String(done.length).padStart(3)}  ${((done.length / branches.length) * 100).toFixed(2)} %`)
  total += branches.length
  covered += done.length
}
console.log(`${'Разом'.padEnd(14)} гілок ${String(total).padStart(3)}, покрито ${String(covered).padStart(3)}  ${((covered / total) * 100).toFixed(2)} %`)
rmSync(work, { recursive: true, force: true })
process.exitCode = covered / total >= 0.9 ? 0 : 1
