import { create, call, ethers, local, networkName, params, resetJournal, roles, saveDeployment } from './lib/chain.ts'

if (local) resetJournal()
const { admin, oracle, arbiter } = roles
const treasury = ethers.getAddress(process.env.TREASURY || admin.address)
console.log(`Мережа ${networkName}, адміністратор ${admin.address}`)

const selectorArgs = [admin.address, oracle.address, params.epoch, params.roundEpochs]
const { contract: selector, block } = await create('ProposerSelector', selectorArgs)
const selectorAddress = await selector.getAddress()
const stakeArgs = [admin.address, selectorAddress, treasury, String(params.minStakeGwei), params.withdrawalDelay]
const { contract: stakes } = await create('StakeManager', stakeArgs)
const stakesAddress = await stakes.getAddress()
const courtArgs = [admin.address, stakesAddress, selectorAddress, params.appealWindow, params.rulingWindow, params.evidenceEpochs]
const { contract: court } = await create('SlashingCourt', courtArgs)
const courtAddress = await court.getAddress()

const grants: [any, string, string][] = [
  [selector, 'STAKE_ROLE', stakesAddress], [selector, 'MODEL_ADMIN_ROLE', admin.address], [selector, 'PAUSER_ROLE', admin.address],
  [stakes, 'COURT_ROLE', courtAddress], [stakes, 'PAUSER_ROLE', admin.address], [court, 'ARBITER_ROLE', arbiter.address],
]
for (const [contract, role, account] of grants) await call(`Роль ${role}${contract === stakes && role === 'PAUSER_ROLE' ? ' (стейк)' : ''}`, admin, contract, 'grantRole', [ethers.id(role), account])

saveDeployment({
  network: networkName,
  chainId: Number((await ethers.provider.getNetwork()).chainId),
  block,
  roles: { admin: admin.address, oracle: oracle.address, arbiter: arbiter.address, treasury },
  contracts: {
    ProposerSelector: { address: selectorAddress, args: selectorArgs },
    StakeManager: { address: stakesAddress, args: stakeArgs },
    SlashingCourt: { address: courtAddress, args: courtArgs },
  },
})
console.log(`\nProposerSelector ${selectorAddress}\nStakeManager     ${stakesAddress}\nSlashingCourt    ${courtAddress}`)
