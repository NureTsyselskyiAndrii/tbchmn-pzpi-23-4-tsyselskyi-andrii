import type { Transaction } from './transaction.ts'

type Account = { balance: number; nonce: number }

const EMPTY: Account = { balance: 0, nonce: 0 }

export class State {
  private accounts: Map<string, Account>

  constructor(accounts: Map<string, Account> = new Map()) {
    this.accounts = accounts
  }

  clone(): State {
    return new State(new Map(this.accounts))
  }

  balance(address: string): number {
    return (this.accounts.get(address) ?? EMPTY).balance
  }

  nonce(address: string): number {
    return (this.accounts.get(address) ?? EMPTY).nonce
  }

  credit(address: string, amount: number): void {
    this.accounts.set(address, { balance: this.balance(address) + amount, nonce: this.nonce(address) })
  }

  spendError(tx: Transaction): string | null {
    const expected = this.nonce(tx.from)
    if (tx.nonce < expected) return `Nonce ${tx.nonce} уже використано, очікується ${expected}`
    if (tx.nonce > expected) return `Nonce ${tx.nonce} не по порядку, очікується ${expected}`
    const total = tx.amount + tx.fee
    const balance = this.balance(tx.from)
    if (total > balance) return `Недостатньо коштів: потрібно ${total}, доступно ${balance}`
    return null
  }

  debit(tx: Transaction): void {
    this.accounts.set(tx.from, { balance: this.balance(tx.from) - tx.amount - tx.fee, nonce: tx.nonce + 1 })
  }

  total(): number {
    return [...this.accounts.values()].reduce((sum, account) => sum + account.balance, 0)
  }
}
