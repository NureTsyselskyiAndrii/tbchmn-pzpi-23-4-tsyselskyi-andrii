import { addressOf, canonical, sha256, signText, verifyText, type Wallet } from './crypto.ts'

export type Transaction = {
  from: string
  to: string
  amount: number
  fee: number
  nonce: number
  publicKey: string
  signature: string
}

export const COINBASE = '0'.repeat(40)

const isAddress = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export function signingText(tx: Transaction): string {
  const { signature: _, ...body } = tx
  return canonical(body)
}

export const txId = (tx: Transaction): string => sha256(canonical(tx))

export const txSize = (tx: Transaction): number => Buffer.byteLength(canonical(tx))

export const isCoinbase = (tx: Transaction): boolean => tx.from === COINBASE

export function createTransaction(wallet: Wallet, to: string, amount: number, fee: number, nonce: number): Transaction {
  const tx: Transaction = { from: wallet.address, to, amount, fee, nonce, publicKey: wallet.publicKey, signature: '' }
  return { ...tx, signature: signText(signingText(tx), wallet.privateKey) }
}

export function createCoinbase(to: string, amount: number, height: number): Transaction {
  return { from: COINBASE, to, amount, fee: 0, nonce: height, publicKey: '', signature: '' }
}

export function parseTransaction(value: unknown): Transaction {
  const v = value as Transaction
  if (v === null || typeof v !== 'object') throw new Error('Транзакція має бути об\'єктом')
  if (!isAddress(v.from) || !isAddress(v.to)) throw new Error('Некоректна адреса')
  if (!isCount(v.amount) || v.amount === 0) throw new Error('Сума має бути додатним цілим числом')
  if (!isCount(v.fee) || !isCount(v.nonce)) throw new Error('Комісія та nonce мають бути невід\'ємними цілими числами')
  if (typeof v.publicKey !== 'string' || typeof v.signature !== 'string') throw new Error('Немає ключа або підпису')
  return { from: v.from, to: v.to, amount: v.amount, fee: v.fee, nonce: v.nonce, publicKey: v.publicKey, signature: v.signature }
}

export function signatureError(tx: Transaction): string | null {
  if (addressOf(tx.publicKey) !== tx.from) return 'Публічний ключ не відповідає адресі відправника'
  if (!verifyText(signingText(tx), tx.signature, tx.publicKey)) return 'Підпис недійсний'
  return null
}
