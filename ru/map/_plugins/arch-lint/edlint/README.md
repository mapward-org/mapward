# edlint внутри arch-lint

Линтер границ Evolution Design — копия из [evo-community/evolution-design](https://github.com/evo-community/evolution-design)
(`packages/core`, `kit`), лицензия MIT — `LICENSE`. Дальше правится здесь.

## Что поменяно

- Импорты — относительные, с расширением `.ts`, типы — `import type`: код запускается и node без сборки
  (`--experimental-strip-types`), и сборкой плагина mapward.
- Конфиг `evo.config.ts` грузится без c12 и jiti: каждый `.ts` переводится `transpileModule` TypeScript в
  CommonJS (`kit/load-module.ts`). Форма проверяется руками (`core/config/schema.ts`), без zod. Ошибка
  загрузки — значением потока `watchConfig`, а не его концом.
- Дерево файлов — из `git ls-files` (вне git — обход диска), слежение — `fs.watch` с `recursive`
  (`core/vfs/watch-fs.ts`) без chokidar, globby и immer. Правка содержимого дерево не перестраивает.
- Импорты ищет и резолвит TypeScript (`preProcessFile`, `resolveModuleName` с ближайшим к файлу
  `tsconfig.json`) без precinct и tsconfck; разбор помнит прочитанное между вызовами (`DependencyParser`).
  `typescript` берётся из `node_modules` во время работы (`kit/typescript.ts`): в сборку плагина он не влезает.
- У правила и у абстракции есть `meta` — признаки для инструментов вокруг линтера: `order`, `isolated`,
  `allowed` у правил, `doc`, `kind`, `level` у абстракций.
- Новые правила: `isolated`, `allowedDependencies`. Конфиг понимает `ignores` — маски файлов, чьи импорты
  правила не проверяют.
- `graph/` — граф архитектуры поддерева: инстансы абстракций с их `meta`, их модули (элементы верхнего
  уровня, тест — часть своего), импорты между модулями с нарушениями по каждому, внешние модули, куда
  поддерево импортирует; `collapseGraph` — граф до глубины.
- CLI и pretty-reporter исходного edlint не взяты: терминал — `cli.ts` плагина.
