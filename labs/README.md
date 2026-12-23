# Репутація валідаторів у мережі Proof of Stake

Модель прогнозує, які валідатори незабаром підведуть мережу. Контракти вибирають автора блоку з вагою «стейк × репутація», а за подвійний підпис штрафують за доказами з правом на апеляцію.

## Архітектура

```mermaid
flowchart LR
  T[Телеметрія] --> O[Сервіс-оракул]
  M[Модель] --> O
  O -->|раунд: репутація і хеші| P[ProposerSelector]
  P -->|EpochStarted| O
  S[StakeManager] -->|стейк| P
  C[SlashingCourt] -->|штраф| S
  O --> D[(SQLite)]
  D --> A[API]
  A --> W[Вебзастосунок]
  W -->|MetaMask| P & S & C
```

Оракул рахує прогноз поза ланцюгом і записує в контракт цільову репутацію та хеші моделі й даних. Контракт обмежує зміну за раунд. Будь-хто може завантажити файл раунду, порівняти хеш і повторити розрахунок.

## Швидкий запуск

Потрібен Docker.

```
docker compose up --build
```

Вебзастосунок відкривається на http://127.0.0.1:8000, документація API – на http://127.0.0.1:8000/docs. Контейнер `chain` розгортає контракти, реєструє п'ять валідаторів і модель. Оракул чекає на подію `EpochStarted`.

Щоб надсилати транзакції, додайте в MetaMask мережу з адресою http://127.0.0.1:8545 та ідентифікатором 31337 й імпортуйте тестовий рахунок Hardhat. Перші 20 рахунків і їхні ключі загальновідомі та описані в документації Hardhat, для справжніх коштів вони не підходять. Рахунок 0 є адміністратором.

Дані в показі синтетичні: телеметрію дає симулятор.

`docker compose down -v` видаляє контейнери разом із даними.

## Вміст

| Каталог | Вміст |
|---|---|
| `simulator` | симулятор мережі та обчислення ознак |
| `ml` | навчання, порівняння моделей, графіки, ноутбук з аналізом даних |
| `models` | файл моделі, картка |
| `oracle` | сервіс-оракул |
| `api` | HTTP API |
| `web` | вебзастосунок |
| `contracts` | `StakeManager`, `ProposerSelector`, `SlashingCourt` та їхні інтерфейси |
| `scripts` | розгортання, демонстраційні дані, реєстрація моделі, перевірка файлів |
| `tests` | тести Python, тести контрактів, фазинг та інваріанти |
| `data` | навчальна таблиця з ЛР1, опис |
| `experiments` | стенди для вимірювань, сирі результати, графіки |
| `docs` | UML-діаграми, архітектурні рішення, виміри газу |

## Модель

```
python -m venv .venv
.venv/Scripts/pip install -r requirements-dev.txt --extra-index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m ml
.venv/Scripts/python -m ml.figures
.venv/Scripts/python -m unittest
```

У Linux і macOS замість `Scripts` вкажіть `bin`. Перша команда навчання створює дані, підбирає параметри, порівнює п'ять моделей на окремих мережах і записує `models/boosting-v1.json`, картку та таблиці в `ml/results`. Опис моделі й обмеження є в `models/README.md`. Версію 2 (`boosting-v2.json`) навчено ще й на підробленій телеметрії, чинною лишається версія 1.

Для тестів оракула потрібні також `npm ci` і `npx hardhat build`: вони запускають локальний вузол на порту 8599.

## Запуск без Docker

```
npm ci
npm run node
```

В інших терміналах, із `DEMO=1` для другої команди:

```
npx hardhat run scripts/demo.ts --network localhost
python -m oracle
python -m api
```

Перед запуском оракула змінні з файлу `.env.localhost` треба додати до середовища. Усі змінні описано в `.env.example`. Ключ оракула зберігається лише у змінній `ORACLE_PRIVATE_KEY`.

### Перевірка збоїв

```
python -m oracle.demo tamper --round 1
python -m oracle.demo restore --round 1
python -m oracle.demo fault --id 3 --value 7
python -m oracle.demo clear
```

`tamper` підмінює збережений файл раунду, `fault` подає оракулу неможливе значення ознаки.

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

Хеші транзакцій сценарію є в `deployments/sepolia-journal.json`, раунди навченої моделі – у `deployments/sepolia-oracle.json`, файли раундів – у `deployments/sepolia-files`.

### Модель і оракул у Sepolia

```
npm run connect:sepolia
```

Команда реєструє та вмикає модель від імені адміністратора, а потім записує ключ демонстраційного оракула у `.env.sepolia`, який не потрапляє до репозиторію. Далі оракул і API запускаються з `NETWORK=sepolia`.

### Заміна оракула

1. Оператор викликає `pause` у `ProposerSelector`.
2. Адміністратор викликає `replaceOracle` з новою адресою. Стара адреса втрачає роль у тій самій транзакції.
3. За потреби адміністратор моделей викликає `revokeModel` і активує іншу версію.
4. Адміністратор викликає `unpause`.

## Експерименти

Команди, сирі виміри та графіки описано в [experiments/README.md](experiments/README.md). Головне:

| Показник | Значення |
|---|---|
| PR AUC моделі проти простого правила | 0,530 проти 0,373 |
| Раунд для 100 валідаторів | 1,80 млн газу |
| Повний цикл у Sepolia, медіана | 48,7 с |
| Аудит раундів у Sepolia | 23 із 23 збіглися |

### Відомі обмеження

- Дані синтетичні, якість на справжніх валідаторах не виміряно.
- Стейк можна змінити після появи зерна епохи, тому власник здатен підібрати добавку і забрати слот. Дослід є в `experiments/attacks.py`, часткове виправлення – у `contracts/bench/Unoptimized.sol`. Розгорнута версія вразлива.
- Оракул один, файли раундів лежать в одній базі.
- Контракт приймає щонайбільше 1023 реєстрації за весь час.

## Симулятор

`python -m simulator` створює таблицю з ЛР1 у `data`. Повний журнал і приховані стани до репозиторію не входять, бо однакове зерно дає однакові дані.
