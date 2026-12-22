import { expect } from 'chai'
import { AMOUNT, DAY, deploy, ethers, loadFixture, time } from './fixture.ts'

const TERMS = 'Макет головної сторінки сайту, адаптація для телефону, два раунди правок'
const RESULT = 'https://example.com/projects/landing/final'

describe('Газ', () => {
  it('кожна оптимізація зменшує витрати', async () => {
    const f = await loadFixture(deploy)
    const rows: Record<string, Record<string, number>> = {}
    for (const name of ['InitialEscrow', 'UnpackedEscrow', 'Escrow']) {
      const escrow: any = name === 'Escrow' ? f.escrow : await ethers.deployContract(name, [f.token, f.registry])
      await f.token.connect(f.customer).approve(escrow, ethers.MaxUint256)
      const deadline = (await time.latest()) + 7 * DAY
      const used = async (tx: Promise<any>) => Number((await (await tx).wait()).gasUsed)
      for (const id of [1, 2]) {
        rows[name] = {
          createDeal: await used(escrow.connect(f.customer).createDeal(f.contractor, AMOUNT, deadline, TERMS)),
          acceptDeal: await used(escrow.connect(f.contractor).acceptDeal(id)),
          submitWork: await used(escrow.connect(f.contractor).submitWork(id, RESULT)),
        }
      }
    }
    console.table(rows)
    for (const method of ['createDeal', 'submitWork']) {
      expect(rows.InitialEscrow[method]).to.be.greaterThan(rows.UnpackedEscrow[method])
      expect(rows.UnpackedEscrow[method]).to.be.greaterThan(rows.Escrow[method])
    }
  })
})
