# Minichain

Навчальний блокчейн: гаманці Ed25519, черга транзакцій, Proof of Work, мережа вузлів і оглядач блоків. Залежностей немає, потрібен лише Node.js 24 або новіший.

## Запуск трьох вузлів

```
npm run network
```

Вузли A, B і C працюють на портах 4001, 4002 і 4003. Оглядач блоків: http://127.0.0.1:4001. Ланцюги зберігаються в каталозі `data/`. Зупинка: Ctrl+C.

Окремий вузол:

```
npm run node -- --name D --port 4004 --peers http://127.0.0.1:4001
npm run cli -- peer http://127.0.0.1:4004
```

## Команди

Виконуються в іншому терміналі. Вузол вибирається параметром `--node`, типово `http://127.0.0.1:4001`.

```
npm run cli -- wallet alice
npm run cli -- wallet bob
npm run cli -- mine alice 2
npm run cli -- send alice bob 30 2
npm run cli -- mine bob
npm run cli -- balance bob
npm run cli -- chain
npm run cli -- verify
npm run cli -- proof <id транзакції>
npm run cli -- status
npm run cli -- sync
npm run cli -- offline --node http://127.0.0.1:4003
npm run cli -- online --node http://127.0.0.1:4003
```

Приватні ключі лежать у `wallets/` і не передаються вузлу: транзакцію підписує клієнт. Каталоги `wallets/` і `data/` внесено до `.gitignore`.

## Перевірка та експерименти

```
npm test
npm run attacks
npm run fork
npm run experiment -- time
npm run experiment -- retarget
npm run attack51
```

`attacks` показує п'ять атак, `fork` запускає три окремі процеси та створює розгалуження. Експерименти записують CSV у `results/`.

## Налаштування

Змінні середовища `DIFFICULTY`, `BLOCK_MS`, `RETARGET_INTERVAL` мають бути однаковими на всіх вузлах.

## Структура

| Файл | Призначення |
|---|---|
| `src/crypto.ts` | SHA-256, ключі, підпис, детермінована серіалізація |
| `src/transaction.ts` | транзакція та винагорода майнеру |
| `src/merkle.ts` | корінь і доказ Меркла |
| `src/block.ts` | заголовок, хеш, пошук nonce |
| `src/state.ts` | баланси та nonce рахунків |
| `src/chain.ts` | правила перевірки, складність, вибір ланцюга, файл |
| `src/mempool.ts` | черга та відбір транзакцій за комісією |
| `src/node.ts`, `src/server.ts` | вузол, обмін із сусідами, REST API |
| `src/light.ts` | легкий клієнт |
| `src/cli.ts` | консольний інтерфейс |
