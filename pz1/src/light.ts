import { blockHash, meetsTarget, type BlockHeader } from './block.ts'
import { verifyProof, type ProofStep } from './merkle.ts'

export type InclusionProof = { id: string; height: number; proof: ProofStep[] }

export class LightClient {
  private headers: BlockHeader[]

  constructor(headers: BlockHeader[], genesisHash: string) {
    if (headers.length === 0 || blockHash(headers[0]) !== genesisHash) throw new Error('Інший генезис-блок')
    for (let i = 1; i < headers.length; i++) {
      if (headers[i].height !== i || headers[i].prevHash !== blockHash(headers[i - 1])) throw new Error(`Розрив ланцюга заголовків на блоці ${i}`)
      if (!meetsTarget(blockHash(headers[i]), headers[i].difficulty)) throw new Error(`Заголовок ${i} не має доказу роботи`)
    }
    this.headers = headers
  }

  confirmations(claim: InclusionProof): number {
    const header = this.headers[claim.height]
    if (!header || !verifyProof(claim.id, claim.proof, header.merkleRoot)) return 0
    return this.headers.length - claim.height
  }
}
