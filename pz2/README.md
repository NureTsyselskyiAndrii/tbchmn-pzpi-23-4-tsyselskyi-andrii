# Escrow

Децентралізований застосунок для оплати послуг через ескроу. Замовник вносить депозит у токенах, виконавець передає роботу, а спір вирішує арбітр. Обидві сторони мають репутацію, яка залежить від результатів угод.

## Контракти

| Контракт | Призначення |
|---|---|
| `PaymentToken` | токен ERC-20 з емісією за роллю та роздачею тестових токенів |
| `UserRegistry` | профілі та репутація, яку змінює лише `Escrow` |
| `Escrow` | угоди, депозити, спори, виплати |

Каталог `contracts/lab` містить навмисно вразливу копію та контракти-атакувальники, `contracts/bench` містить початкові версії для порівняння газу. Їх не розгортають.

## Локальний запуск

Потрібен Node.js 24 або новіший.

```
npm ci
npm run node
```

В іншому терміналі:

```
npm run deploy:local
npm run web
```

Застосунок: http://127.0.0.1:3000. У MetaMask додайте мережу з RPC `http://127.0.0.1:8545` і chainId `31337` та імпортуйте тестові акаунти, які показав `npm run node`. Арбітром є п'ятий акаунт (№ 4). Ключі тестових акаунтів загальновідомі, не надсилайте на них справжні кошти.

## Перевірки

```
npm test
npm run coverage
npm run coverage:branches
npm run gas
npm run slither
```

Для Slither потрібен Python: `pip install slither-analyzer`. Шляхи до `slither` і `solc` можна задати змінними `SLITHER` і `SOLC`.

`coverage:branches` доповнює звіт Hardhat, який не рахує гілок: скрипт додає позначку в кожну гілку `if` тимчасової копії контрактів і перевіряє, які з них виконали тести.

## Розгортання в Sepolia

1. Створіть окремий гаманець для тестової мережі й отримайте тестовий ETH у крані.
2. Збережіть секрети у зашифрованому сховищі Hardhat:

```
npx hardhat keystore set SEPOLIA_RPC_URL
npx hardhat keystore set SEPOLIA_PRIVATE_KEY
```

3. Розгорніть і верифікуйте контракти:

```
npm run deploy:sepolia
npm run verify:sepolia
```

`verify:sepolia` публікує код у Blockscout і не потребує ключа. Для Etherscan є `npm run verify:etherscan`, йому потрібен `ETHERSCAN_API_KEY`.

4. Запустіть застосунок зі змінною `DEPLOYMENT=sepolia`.

Адреси чинного розгортання збережено в `deployments/sepolia.json`, транзакції пройденого сценарію в `deployments/sepolia-scenario.json`.

Адреси ролей і комісію задають змінні середовища `TREASURY`, `ARBITER`, `PAUSER`, `FEE_BPS`. Без них у Sepolia усі ролі отримує акаунт, який розгортає контракти. Повний список змінних наведено у `.env.example`. Файл `.env` не читається автоматично: `node --env-file=.env node_modules/hardhat/dist/src/cli.js run scripts/deploy.ts --network sepolia`.
