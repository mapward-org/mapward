# arch-lint — архитектурный линтер для карты mapward

Плагин [mapward](https://github.com/mapward-org/mapward): границы TypeScript-проекта из `evo.config.ts`
(линтер edlint методологии Evolution Design) — холстом архитектуры кода, списком нарушений, проверкой для
экшона и терминала и «Расхождениями» между конфигом, архитектурными доками и логом решений.

Плагин держит проект прочитанным в своём процессе: конфиг и файлы — вотчерами, импорты — TypeScript.
Правка файла или конфига перестраивает граф, нарушения и «Расхождения» сами, без опроса и без кэша на
диске. Отдельного сервера и bun не нужно — только node, на котором платформа запускает плагины.

## Что даёт

| Метод | Вид | Что отвечает |
| --- | --- | --- |
| `graph({ metric?, view?, root?, path?, depth?, form? })` | поток | граф кода папки. `form: "canvas"` (по умолчанию) — вьюха холста с раскладкой; `"graph"` — узлы и стрелки импортов с нарушениями, без раскладки |
| `violations({ metric?, root?, path? })` | поток | `{ total, errors, warnings, items: [{ rule, severity, message, path, link }] }` |
| `drift({ metric?, root?, decisions? })` | поток | `{ total, items: [{ kind, message, abstraction?, doc?, link, line? }] }` |
| `validate({ root?, path? })` | изменяющий, разовый | нарушения строками в вывод, итог `{ ok, files, errors, warnings, violations }`; есть нарушения строгости `error` — ошибка |
| `open({ link, line? })` | изменяющий | открыть файл в редакторе на строке (раздел доки с холста) |

Общие параметры:

- `root` — корень проекта, где лежит `evo.config.ts`; по умолчанию — корень проекта карты (`mapward://@`);
- `path` — папка от корня проекта или абсолютный путь; пусто — весь проект;
- `depth` — сколько уровней вложенности рисовать (0 — верхний): глубже — слито в предка вместе со
  стрелками и нарушениями. Холсту всего репозитория хватает 2: группы и пакеты коробками;
- `metric` — адрес метрики: недостающие аргументы метод берёт из её `params`. Так агент видит то же,
  что человек на экране;
- `decisions` — папка лога решений от корня проекта, по умолчанию `ru/docs/decisions`.

Ошибка вроде «конфига нет» или «конфиг не той формы» приходит значением `{ error }`, а не концом
потока: поправили конфиг — следом приходит годный ответ.

## Шаблоны метрик

| Шаблон | Компонент | `params` | Агенту |
| --- | --- | --- | --- |
| `canvas` | `view.tsx` — холст: рамки инстансов абстракций, внутри модули, стрелки импортов (красные — нарушения), у рамки «§ раздел» — её доку | `path?`, `depth?`, `root?` | `graph` с `form: "graph"` |
| `violations` | `violations.tsx` — список нарушений, клик — файл | `path?`, `root?` | `violations` |
| `drift` | `drift.tsx` — «Расхождения», клик — файл на строке раздела | `decisions?`, `root?` | `drift` |

Метрика короткой формой (`edit_map` → `set`):

```json
{ "label": "Архитектура кода", "plugin": "_plugins/arch-lint", "template": "canvas", "params": { "path": "", "depth": 2 } }
```

Агенту шаблон кладёт адрес самой метрики (`metric`), и метод читает её `params`. В метрике прототипа
адрес — прототипа, а не наследника, поэтому там запрос для агента пишут полной формой, с параметрами
подстановкой:

```json
{
  "label": "Архитектура кода",
  "component": "${{ mapward:// }}/_plugins/arch-lint/view.tsx",
  "params": { "path": "${{ mapward://~#props.fullPath }}" },
  "agent": {
    "plugin": "${{ mapward:// }}/_plugins/arch-lint",
    "method": "graph",
    "params": { "path": "${{ mapward://~#props.fullPath }}", "form": "graph" }
  }
}
```

Экшон проверки — ярлык на `validate`:

```json
{ "label": "Проверить границы", "plugin": "${{ mapward:// }}/_plugins/arch-lint", "method": "validate" }
```

## Без карты: терминал и CI

```sh
node <карта>/_plugins/arch-lint/lint.mjs [корень проекта] [--path папка]
```

Печатает нарушения, код выхода 1 — есть нарушения строгости `error`, 2 — конфиг не читается.
`lint.mjs` ставит зависимости плагина, если их нет (свежий клон, CI), и зовёт `cli.ts` через node со
снятием типов (`--experimental-strip-types`, node 22.6+). Так `pnpm lint` проекта ловит границу, даже
когда карта не открыта:

```json
{ "scripts": { "lint:arch": "node map/_plugins/arch-lint/lint.mjs" } }
```

## Разметка `evo.config.ts`

Конфиг — на корне проекта, TypeScript. Всё нужное для него — в `edlint/config.ts` плагина, без
зависимостей npm; импорт — относительный путь до папки плагина в карте:

```ts
import {
  abstraction,
  allowedDependencies,
  defineConfig,
  dependenciesDirection,
  isolated,
  restrictCrossImports,
} from "./map/_plugins/arch-lint/edlint/config.ts";

const doc = (file: string, section?: string) => ({ doc: `docs/architecture/${file}.md${section ? `#${section}` : ""}` });

export default defineConfig({
  ignores: ["**/*.test.ts"],
  root: abstraction({
    name: "repo",
    meta: doc("README"),
    children: {
      packages: abstraction({
        name: "packages",
        meta: { ...doc("packages", "Пакеты"), kind: "group" },
        children: {
          core: abstraction({ name: "core", meta: { ...doc("core"), kind: "module" } }),
          server: abstraction({ name: "server", meta: { ...doc("server"), kind: "module" } }),
        },
        rules: [allowedDependencies({ server: ["core"], core: [] }, { strict: true })],
      }),
    },
  }),
});
```

- **абстракция** — `abstraction({ name, children, rules, meta })`; `children` — маски от папки родителя
  (`"*"`, `"src/features"`, `"*.{ts,tsx}"`), их инстансы — папки и файлы под маской;
- **правила** — на родителе, про его детей:
  - `dependenciesDirection(["compose", "model", "pure-model"])` — левый берёт правых, не наоборот;
    кого нет в списке, правило не касается;
  - `isolated(["model", "adapters", "ui"])` — эти друг друга не импортируют;
  - `restrictCrossImports()` — дети вообще не импортируют друг друга (фичи);
  - `allowedDependencies({ a: ["b"], b: [] }, { strict? })` — кто кого берёт списком, для графа без
    линейного порядка; `strict` — ребёнок без строки в списке сам нарушение;
  - `publicAbstraction`, `requiredChildren`, `noUnabstractionFiles` — из исходного edlint;
  - `warn(rule)` — нарушение показывается, но `validate` и терминал не падают; `off(rule)` — выключить;
  - своё правило — `rule({ name, check })`, `check` получает инстанс, дерево файлов и карту импортов;
- **`ignores`** — маски файлов от корня, чьи импорты правила не проверяют (тесты собирают модуль, как
  сборка). На холсте их стрелки есть, но без нарушений;
- **`meta`** абстракции:
  - `doc: "путь/от/корня.md#Раздел"` — раздел архитектурной доки: раздел — текст заголовка или его
    якорь. Холст показывает его у рамки, «Расхождения» сверяют;
  - `kind: "module" | "group"` — модуль (стрелки к его нутру поднимаются до него) или группа модулей;
    без разметки модулем считается то, у чего есть вход `index.*`;
  - `level: "letter" | "word" | "sentence"` — цвет на холсте: буквы (чистое), слова (части),
    предложения (сборка); без разметки — по привычному имени слоя (`pure-model`, `ui`, `compose`…).

Строки холста идут по правилам родителя: по `dependenciesDirection`, по высоте в `allowedDependencies`,
группа `isolated` — одной строкой.

## «Расхождения»

Цепочка — абстракция в `evo.config.ts` → раздел архитектурной доки (`meta.doc`) → запись в логе решений
(обычная markdown-ссылка из раздела на файл в папке лога). Где цепочка рвётся:

- `no-doc` — у абстракции нет `meta.doc`;
- `no-file`, `no-section` — `meta.doc` ведёт в несуществующий файл или раздел;
- `no-decision` — в разделе (у ссылки без раздела — во всём файле) нет ссылки на запись лога;
- `config-after-log` — `evo.config.ts` изменён позже последней записи лога: по git последний коммит
  конфига новее последнего коммита в папке лога, или конфиг изменён в рабочем дереве, а лог нет;
- `no-log` — папки лога нет.

## Устройство

- `index.ts` — плагин: методы и шаблоны; `cli.ts` — проверка из терминала;
- `edlint/` — копия линтера edlint ([evo-community/evolution-design](https://github.com/evo-community/evolution-design),
  MIT, `edlint/LICENSE`) с графом архитектуры; что поменяно — в `edlint/README.md`;
- `lib/` — живой проект на вотчерах (`project.ts`), разбор и нарушения (`analysis.ts`), раскладка холста
  (`layout.ts`, чистая), «Расхождения» (`drift.ts`), разовая проверка (`validate.ts`);
- `canvas/`, `model/` — холст встроенного плагина mapward `objects-map` (на `@xyflow/react`): здесь он
  только читает — ссылки ведут в файлы, у рамки — раздел доки;
- `view.tsx`, `violations.tsx`, `drift.tsx` — компоненты шаблонов.

Зависимости: `typescript` 5.x (разбор импортов и загрузка конфига; берётся из `node_modules` плагина во
время работы, в сборку не вкладывается), `minimatch`, `rxjs`, `@xyflow/react`.

Тесты — `npm test` (vitest): правила, граф и раскладка на фикстуре `fixtures/project`, «Расхождения»,
вотчеры. Перед публикацией — `mapward plugin check <папка>`.

## Лицензия

MIT — `LICENSE`. `edlint/` — MIT, Evolution Design contributors.
