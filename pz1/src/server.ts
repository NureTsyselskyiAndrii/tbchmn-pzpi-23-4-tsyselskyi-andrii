import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { parseBlock } from './block.ts'
import { merkleProof } from './merkle.ts'
import type { Node } from './node.ts'
import { parseTransaction, txId } from './transaction.ts'

const MAX_BODY = 1_000_000
const PAGE = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readJson(request: IncomingMessage): Promise<any> {
  let text = ''
  for await (const chunk of request.setEncoding('utf8')) {
    text += chunk
    if (text.length > MAX_BODY) throw new HttpError(413, 'Запит завеликий')
  }
  try {
    return JSON.parse(text || '{}')
  } catch {
    throw new HttpError(400, 'Некоректний JSON')
  }
}

const requireAddress = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) throw new HttpError(400, 'Некоректна адреса')
  return value
}

async function route(node: Node, request: IncomingMessage, path: string): Promise<unknown> {
  const { chain, mempool } = node
  const sender = String(request.headers['x-node-url'] ?? '')
  const [, first, second] = path.split('/')
  if (first === 'p2p' && !node.online) throw new HttpError(503, 'Вузол від\'єднано від мережі')

  switch (`${request.method} /${first}`) {
    case 'GET /status':
      return node.status()
    case 'GET /network':
      return [node.status(), ...(await node.neighbours())]
    case 'GET /events':
      return node.events
    case 'GET /chain':
      return chain.blocks
    case 'GET /headers':
      return chain.blocks.map((block) => block.header)
    case 'GET /mempool':
      return mempool.list.map((tx) => ({ id: txId(tx), ...tx }))
    case 'GET /verify': {
      const verdict = chain.verify()
      return verdict.ok ? { ok: true, blocks: chain.blocks.length } : verdict
    }
    case 'GET /accounts': {
      const address = requireAddress(second)
      return { address, balance: chain.state.balance(address), nonce: mempool.nextNonce(address) }
    }
    case 'GET /proof': {
      const height = chain.heightOf(second)
      if (height === undefined) throw new HttpError(404, 'Транзакції немає в ланцюгу')
      const ids = chain.blocks[height].transactions.map(txId)
      return { id: second, height, proof: merkleProof(ids, ids.indexOf(second)) }
    }
    case 'POST /transactions':
      return { id: node.submit(parseTransaction(await readJson(request))) }
    case 'POST /mine': {
      const block = await node.mineBlock(requireAddress((await readJson(request)).address))
      if (!block) throw new HttpError(409, 'Інший вузол знайшов блок раніше')
      return block
    }
    case 'POST /peers':
      node.addPeer(String((await readJson(request)).url))
      return { peers: [...node.peers] }
    case 'POST /sync':
      return { changed: await node.sync(), ...node.status() }
    case 'POST /connection': {
      node.online = (await readJson(request)).online === true
      node.log(node.online ? 'Під\'єднано до мережі' : 'Від\'єднано від мережі')
      return node.status()
    }
    case 'GET /p2p':
      if (second === 'status') return node.status()
      if (second === 'chain') return chain.blocks
      break
    case 'POST /p2p': {
      const body = await readJson(request)
      if (second === 'transactions') return { id: node.submit(parseTransaction(body), sender) }
      if (second === 'blocks') {
        await node.receiveBlock(parseBlock(body), sender)
        return { height: chain.tip.header.height }
      }
    }
  }
  throw new HttpError(404, 'Немає такого запиту')
}

export function startServer(node: Node, port: number, host = '127.0.0.1'): Promise<Server> {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (path === '/' && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE)
      return
    }
    let status = 200
    let body: unknown
    try {
      body = await route(node, request, path)
    } catch (error) {
      status = error instanceof HttpError ? error.status : 400
      body = { error: (error as Error).message }
    }
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve(server))
  })
}
