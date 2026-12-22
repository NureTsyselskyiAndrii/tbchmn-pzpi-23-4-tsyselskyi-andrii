import { spawn } from 'node:child_process'

const ports = [4001, 4002, 4003]
const url = (port: number) => `http://127.0.0.1:${port}`

const children = ports.map((port, i) => {
  const peers = ports.filter((other) => other !== port).map(url).join(',')
  return spawn(process.execPath, ['src/main.ts', '--name', 'ABC'[i], '--port', String(port), '--peers', peers], { stdio: 'inherit' })
})

const stop = () => children.forEach((child) => child.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
process.on('exit', stop)
