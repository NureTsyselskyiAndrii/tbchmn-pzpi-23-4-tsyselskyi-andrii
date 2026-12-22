# Репутація валідаторів у мережі Proof of Stake

Модель прогнозує, які валідатори незабаром підведуть мережу. Контракти вибирають автора блоку з вагою «стейк × репутація», а за подвійний підпис штрафують за доказами з правом на апеляцію.

| Каталог | Вміст | Стан |
|---|---|---|
| `simulator` | симулятор мережі та обчислення ознак | готово |
| `tests` | тести симулятора й ознак | готово |
| `data` | навчальна таблиця, опис, результати | готово |
| `ml` | ноутбук з аналізом даних і базовою моделлю | готово |
| `contracts` | `StakeManager`, `ProposerSelector`, `SlashingCourt` та їхні інтерфейси | готово |
| `tests/contracts`, `tests/solidity` | тести контрактів, фазинг та інваріанти | готово |
| `scripts` | розгортання, демонстраційні дані, заглушка оракула, сценарій, перевірка файлів | готово |
| `docs` | UML-діаграми, архітектурні рішення, виміри газу | готово |
| `oracle` | навчання моделей і сервіс-оракул | ЛР3 |
| `web` | вебзастосунок | ЛР4 |

## Контракти

Потрібен Node.js 24.

```
npm ci
npm test
npm run test:fuzz
npm run coverage
npm run coverage:branches
npm run gas
npm run slither
```

Для `slither` потрібні Slither 0.11.6 і solc 0.8.28.

### Локальна мережа

```
npm run node
npm run all:local
```

Друга команда запускається в іншому терміналі. Вона розгортає контракти, реєструє п'ять валідаторів, проходить головний сценарій і перевіряє файли. Кожен крок є й окремою командою: `deploy:local`, `seed:local`, `scenario:local`, `oracle:local`, `integrity:local`.

### Sepolia

```
npx hardhat keystore set SEPOLIA_RPC_URL
npx hardhat keystore set SEPOLIA_PRIVATE_KEY
npm run all:sepolia
npm run verify:sepolia
```

Перерваний запуск продовжується з місця зупинки: хеші транзакцій записано в `deployments/sepolia-journal.json`. Ключі оракула, арбітра, повідомника й валідаторів створюються автоматично у файлі `.demo-keys.json`, який не потрапляє до репозиторію.

Розгорнуті контракти, код перевірено в Blockscout:

| Контракт | Адреса |
|---|---|
| `ProposerSelector` | [0x1c097E123ee3F9173d7F532eA17B4460BAa8836c](https://eth-sepolia.blockscout.com/address/0x1c097E123ee3F9173d7F532eA17B4460BAa8836c?tab=contract) |
| `StakeManager` | [0x1ddc8382b444278811c8eFdA670c613941362830](https://eth-sepolia.blockscout.com/address/0x1ddc8382b444278811c8eFdA670c613941362830?tab=contract) |
| `SlashingCourt` | [0x2e7300fEDC19bF73837f054fC4dE441d14925f86](https://eth-sepolia.blockscout.com/address/0x2e7300fEDC19bF73837f054fC4dE441d14925f86?tab=contract) |

Хеші всіх транзакцій сценарію є в `deployments/sepolia-journal.json`, файли раундів – у `deployments/sepolia-files`.

### Заміна оракула

1. Оператор викликає `pause` у `ProposerSelector`.
2. Адміністратор викликає `replaceOracle` з новою адресою. Стара адреса втрачає роль у тій самій транзакції.
3. За потреби адміністратор моделей викликає `revokeModel` і активує іншу версію.
4. Адміністратор викликає `unpause`.

## Симулятор

```
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt
.venv/Scripts/python -m unittest
.venv/Scripts/python -m simulator
```

У Linux і macOS замість `Scripts` вкажіть `bin`. Симулятор створює файли в `data`. Повний журнал і приховані стани до репозиторію не входять, бо однакове зерно дає однакові дані. Ноутбук `ml/eda.ipynb` відкривається в Jupyter або прямо на GitHub.
