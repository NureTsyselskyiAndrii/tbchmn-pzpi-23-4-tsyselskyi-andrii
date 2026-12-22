import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

export const sha256 = (content: Uint8Array | string) => `0x${createHash('sha256').update(content).digest('hex')}`

export function cidOf(hash: string): string {
  const bytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), Buffer.from(hash.slice(2), 'hex')])
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  return `b${bits.match(/.{1,5}/g)!.map((part) => ALPHABET[parseInt(part.padEnd(5, '0'), 2)]).join('')}`
}

export class Storage {
  private readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync('storage', { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('CREATE TABLE IF NOT EXISTS files (hash TEXT PRIMARY KEY, name TEXT NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL) STRICT')
  }

  put(name: string, content: string): string {
    const hash = sha256(content)
    this.db.prepare('INSERT OR IGNORE INTO files VALUES (?, ?, ?, ?)').run(hash, name, Buffer.from(content), new Date().toISOString())
    return hash
  }

  get(hash: string): { name: string; content: Buffer } | undefined {
    const row = this.db.prepare('SELECT name, content FROM files WHERE hash = ?').get(hash) as any
    return row && { name: row.name, content: Buffer.from(row.content) }
  }

  overwrite(hash: string, content: string): void {
    this.db.prepare('UPDATE files SET content = ? WHERE hash = ?').run(Buffer.from(content), hash)
  }

  all(): { hash: string; name: string; content: Buffer }[] {
    return (this.db.prepare('SELECT hash, name, content FROM files ORDER BY created_at, name').all() as any[]).map((row) => ({ ...row, content: Buffer.from(row.content) }))
  }

  verify(recorded: string): { found: boolean; actual: string; ok: boolean } {
    const file = this.get(recorded)
    const actual = file ? sha256(file.content) : ''
    return { found: file !== undefined, actual, ok: actual === recorded }
  }
}
