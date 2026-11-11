# Наша карта

Mapward описывает сам себя: карта репозитория лежит в `ru/map` и ведётся по-русски.

`mapward.json` в корне:

```json
{ "maps": [{ "mapUrl": "ru/map" }] }
```

`baseUrl` не задан, значит `mapward://@` — корень репозитория, от него резолвятся `codePath`
и остальные пути до кода.

Английское пространство `map/` пока заглушка, в нём только `_index.json`. Переводить будем,
когда содержимое устоится.

## Что на ней есть

```
ru/map/                                       Mapward (ru) — корневой объект
  apps/
    vscode-application/                       Расширение VS Code   extends prototypes/system
    cli-application/                          CLI                  extends prototypes/system
  packages/
    core/                                     core                 extends prototypes/package
    abstract-server/                          abstract-server      extends prototypes/package
    abstract-react-client/                    abstract-react-client extends prototypes/package
  relations/
    vscode-application-to-core/               «использует»
    vscode-application-to-abstract-server/
    vscode-application-to-abstract-react-client/
    cli-application-to-abstract-server/
    abstract-server-to-core/
    abstract-react-client-to-core/
  features/                                   Фичи — полка фич, см. ../process/Процесс разработки.md
  prototypes/
    system/                                   Система
    package/                                  Пакет                extends prototypes/system
    feature/                                  Фича
  shared-metrics/
    files/
    decisions/
  _plugins/
    arch-lint/                                линтер границ и холст архитектуры кода
    features/                                 холст фич
```

`apps/`, `packages/` и `relations/` — группы, а не объекты: полки, чтобы дети не лежали
кучей в корне.

Связи повторяют направление зависимостей из решения
[0014](../decisions/0014-client-server.md): приложения на пакеты, пакеты на `core`. Кода в
новых пакетах пока нет — объекты заведены вместе с решением, потому что карта описывает
принятое устройство, а не только написанное.

## Наши прототипы

- **`system`** — объект с кодом: файловые экшоны и холст архитектуры кода своей папки
  (arch-lint, метрика `architecture`).
- **`package`** наследует `system` и добавляет пакетное: код, тесты, линтер, файлы.
- **`feature`** — фича: этапы директив и метрика этапа, см.
  [процесс разработки](../process/Процесс%20разработки.md).

Наследников по цепочке: `core` → `package` → `system`. Расширение наследует `system` напрямую,
оно не пакет.

Прототип приписывается туда, где он нужен, а не всем подряд: объекты бывают разные, и связи
с требованиями не имеют.

## Шареные метрики

В `shared-metrics/` лежит то, что нужно не одному прототипу: `files` — файловое дерево
объекта, `decisions` — лог решений. Подключается поштучно:

```json
{ "extends": "mapward://shared-metrics/files" }
```

Разница с прототипом в дозировке: прототип приезжает объекту целиком, шареная метрика — по
одной, туда, где нужна.

## О чём договорились через `props`

- `codePath` — путь до кода от корня репозитория;
- `fullPath` — он же абсолютный; его ждут скрипты и промпты;
- `packageName` — имя в npm, по нему запускаются тесты;
- `requirementsPath` — реестр требований, задан один раз на `system`;
- `from` и `to` у связи — адреса её концов.

## Раскладки

Вкладки с холстом — фичи, архитектура кода — раскладкой `_layouts/fill.tsx`: метрики своей
высотой, холст последним и забирает остаток окна. У пакета вкладка «Код» — код сверху, тесты и
линтер рядом, файлы внизу; вкладки задаёт прототип, пакеты своих не держат.

Правило простое: сверху то, что требует действия, снизу то, куда проваливаются за
подробностями.

Положение узлов, ссылки и фигуры холста лежат в `map-state.json` рядом с конфигом метрики-вьюхи
(у корня — `_metrics/children/map-state.json`) и коммитятся: это часть карты, её видят все.
Правится файл операциями холста или агентом через MCP, а не руками.

Форматы полей и синтаксис раскладок — в [`index-format.md`](../../../packages/docs/ru/index-format.md).
