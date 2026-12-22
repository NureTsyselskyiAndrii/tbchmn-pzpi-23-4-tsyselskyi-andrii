import { parseArgs } from 'node:util'
import { configFromEnv } from './config.ts'
import { Node } from './node.ts'
import { startServer } from './server.ts'

const { values } = parseArgs({
  options: {
    name: { type: 'string', default: 'A' },
    port: { type: 'string', default: '4001' },
    peers: { type: 'string', default: '' },
    data: { type: 'string', default: 'data' },
  },
})

try {
  const port = Number(values.port)
  const node = new Node(values.name, `http://127.0.0.1:${port}`, configFromEnv(process.env), `${values.data}/${values.name}.json`)
  for (const peer of values.peers.split(',').filter(Boolean)) node.addPeer(peer)
  await startServer(node, port)
  node.log(`Вузол працює на ${node.url}, блоків ${node.chain.blocks.length}`)
  await node.sync()
} catch (error) {
  console.error(`Вузол не запущено: ${(error as Error).message}`)
  process.exit(1)
}
