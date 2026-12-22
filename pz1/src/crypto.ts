import { createPrivateKey, createPublicKey, generateKeyPairSync, hash, sign, verify } from 'node:crypto'

export type Wallet = { address: string; publicKey: string; privateKey: string }

const PUBLIC_PREFIX = '302a300506032b6570032100'
const PRIVATE_PREFIX = '302e020100300506032b657004220420'

export const sha256 = (data: string): string => hash('sha256', data, 'hex')

export const addressOf = (publicKey: string): string => sha256(publicKey).slice(0, 40)

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const fields = Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    return `{${fields.join(',')}}`
  }
  return JSON.stringify(value)
}

export function createWallet(): Wallet {
  const pair = generateKeyPairSync('ed25519')
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('hex').slice(PUBLIC_PREFIX.length)
  const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex').slice(PRIVATE_PREFIX.length)
  return { address: addressOf(publicKey), publicKey, privateKey }
}

export function signText(text: string, privateKey: string): string {
  const der = Buffer.from(PRIVATE_PREFIX + privateKey, 'hex')
  return sign(null, Buffer.from(text), createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).toString('hex')
}

export function verifyText(text: string, signature: string, publicKey: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(publicKey) || !/^[0-9a-f]{128}$/.test(signature)) return false
  try {
    const key = createPublicKey({ key: Buffer.from(PUBLIC_PREFIX + publicKey, 'hex'), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(text), key, Buffer.from(signature, 'hex'))
  } catch {
    return false
  }
}
