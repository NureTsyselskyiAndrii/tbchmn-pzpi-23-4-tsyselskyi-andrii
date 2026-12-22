import { sha256 } from './crypto.ts'

export type ProofStep = { hash: string; side: 'left' | 'right' }

export const EMPTY_ROOT = sha256('')

function nextLevel(level: string[]): string[] {
  const next: string[] = []
  for (let i = 0; i < level.length; i += 2) next.push(sha256(level[i] + (level[i + 1] ?? level[i])))
  return next
}

export function merkleRoot(ids: string[]): string {
  if (ids.length === 0) return EMPTY_ROOT
  let level = ids
  while (level.length > 1) level = nextLevel(level)
  return level[0]
}

export function merkleProof(ids: string[], index: number): ProofStep[] {
  if (index < 0 || index >= ids.length) throw new Error('Немає транзакції з таким номером')
  const proof: ProofStep[] = []
  let level = ids
  for (let i = index; level.length > 1; i = Math.floor(i / 2)) {
    const right = i % 2 === 0
    proof.push({ hash: level[right ? i + 1 : i - 1] ?? level[i], side: right ? 'right' : 'left' })
    level = nextLevel(level)
  }
  return proof
}

export function verifyProof(id: string, proof: ProofStep[], root: string): boolean {
  const result = proof.reduce((acc, step) => sha256(step.side === 'right' ? acc + step.hash : step.hash + acc), id)
  return result === root
}
