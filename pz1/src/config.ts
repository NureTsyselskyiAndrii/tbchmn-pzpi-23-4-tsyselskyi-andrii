export type ChainConfig = {
  genesisTime: number
  initialDifficulty: number
  minDifficulty: number
  retargetInterval: number
  targetBlockMs: number
  reward: number
  maxBlockBytes: number
  maxFutureMs: number
}

export const defaultConfig: ChainConfig = {
  genesisTime: Date.UTC(2026, 8, 1),
  initialDifficulty: 16 ** 4,
  minDifficulty: 16,
  retargetInterval: 10,
  targetBlockMs: 10_000,
  reward: 50,
  maxBlockBytes: 8192,
  maxFutureMs: 120_000,
}

export function configFromEnv(env: NodeJS.ProcessEnv): ChainConfig {
  const read = (name: string, fallback: number) => {
    if (env[name] === undefined) return fallback
    const value = Number(env[name])
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name}: очікується додатне ціле число`)
    return value
  }
  return {
    ...defaultConfig,
    initialDifficulty: read('DIFFICULTY', defaultConfig.initialDifficulty),
    retargetInterval: read('RETARGET_INTERVAL', defaultConfig.retargetInterval),
    targetBlockMs: read('BLOCK_MS', defaultConfig.targetBlockMs),
  }
}
