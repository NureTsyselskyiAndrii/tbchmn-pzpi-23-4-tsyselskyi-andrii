# Експерименти

Сирі виміри лежать у `results`, графіки – у `figures`. Команди виконуються з каталогу `labs` після кроків із розділів «Модель» і «Контракти» головного README. Кожен стенд сам запускає локальну мережу; порт задає змінна `CHAIN_PORT`.

| Команда | Що вимірює | Файли в `results` |
|---|---|---|
| `python -m experiments.latency localhost --rounds 20` | затримка операцій і поділ циклу на етапи | `latency-localhost.csv` |
| `python -m experiments.latency sepolia --rounds 20` | те саме в Sepolia, потрібні змінні з `.env.sepolia` | `latency-sepolia.csv` |
| `npx hardhat run scripts/gas-scaling.ts` | газ залежно від розміру входу та кількості записів | `gas.csv` |
| `python -m experiments.load` | 10–500 одночасних користувачів, час компонентів | `load.csv`, `components.csv` |
| `python -m experiments.page` | час появи головного екрана, потрібен Edge або Chrome | `page.csv` |
| `python -m experiments.model significance` | порівняння моделей з інтервалами | `significance.csv` |
| `python -m experiments.model curve` | якість залежно від обсягу навчання | `learning.csv` |
| `python -m experiments.model robustness` | спотворені дані, змагальні приклади, навчання версії 2 | `robustness.csv`, `adversarial.csv` |
| `python -m experiments.versions` | дві версії моделі, зареєстровані в контракті | `versions-quality.csv`, `versions-chain.csv` |
| `python -m experiments.compare` | той самий сценарій без блокчейну, підміна даних | `compare.csv`, `tampering.csv` |
| `python -m experiments.attacks` | атаки на контракти, оракул, API, сховище й модель | `attacks.csv`, `grinding.csv` |
| `python -m experiments.failures` | відмови оракула, вузла, бази та контракту | `failures.csv` |
| `python -m experiments.audit` | перерахунок усіх раундів вибраної мережі | `audit-sepolia.csv` |
| `python -m experiments.costs` | вартість за поточними цінами трьох мереж | `costs.csv`, `prices.json` |
| `python -m experiments.figures` | графіки | |

`attacks-before.csv` і `failures-before.csv` записано до виправлень, які з'явилися після цих перевірок.

`central.py` – спрощена система без блокчейну для порівняння: FastAPI, SQLite і журнал із ланцюжком хешів.
