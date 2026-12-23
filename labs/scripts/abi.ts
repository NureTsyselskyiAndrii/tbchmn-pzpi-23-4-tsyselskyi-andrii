import { writeFileSync } from 'node:fs'
import { artifacts } from 'hardhat'

const abis: Record<string, unknown> = {}
for (const name of ['ProposerSelector', 'StakeManager', 'SlashingCourt']) abis[name] = (await artifacts.readArtifact(name)).abi
writeFileSync('web/abi.json', JSON.stringify(abis) + '\n')
