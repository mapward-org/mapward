// Границы mapward для arch-lint (плагин карты `ru/map/_plugins/arch-lint`): приложения, пакеты и слои внутри них.
// Проверка — `pnpm lint` (`lint:arch`), холст и «Расхождения» — вкладка «Архитектура кода» на корне карты.
// У каждой абстракции `meta.doc` — раздел архитектурной доки; доки — ru/docs/architecture/.
import {
  type Abstraction,
  abstraction,
  allowedDependencies,
  defineConfig,
  dependenciesDirection,
  isolated,
  restrictCrossImports,
} from "./ru/map/_plugins/arch-lint/edlint/config.ts";

/** Раздел архитектурной доки: файл без `.md` и заголовок. */
const doc = (file: string, section?: string) => ({
  doc: `ru/docs/architecture/${file}.md${section ? `#${section}` : ""}`,
});
const module = (meta: Record<string, unknown>) => ({ ...meta, kind: "module" });
const group = (meta: Record<string, unknown>) => ({ ...meta, kind: "group" });

/** Слой — папка или файл, внутри которого модули: элементы верхнего уровня. */
const layer = (name: string, meta: Record<string, unknown>, extra: Partial<Abstraction> = {}) =>
  abstraction({ name, meta: group(meta), ...extra });

export default defineConfig({
  // Тест собирает модуль, как сборка, и вправе брать что угодно.
  ignores: ["**/*.test.ts", "**/*.test.tsx"],
  root: abstraction({
    name: "mapward",
    meta: doc("README", "Как они связаны с кодом и решениями"),
    children: {
      apps: abstraction({
        name: "apps",
        meta: group(doc("packages")),
        children: { cli: cli(), "vscode-extension": extension() },
        rules: [restrictCrossImports()],
      }),
      packages: abstraction({
        name: "packages",
        meta: group(doc("packages", "Пакеты")),
        children: {
          core: core(),
          vfs: abstraction({ name: "vfs", meta: module(doc("vfs", "Правила")) }),
          docs: abstraction({ name: "docs", meta: module(doc("docs")) }),
          // Своих доков у пакетов плагина нет: они описаны во внешнем контуре.
          plugin: abstraction({ name: "plugin", meta: module(doc("packages", "Пакеты")) }),
          plugins: abstraction({ name: "plugins", meta: module(doc("packages", "Пакеты")) }),
          component: abstraction({ name: "component", meta: module(doc("component")) }),
          "abstract-server": server(),
          "abstract-react-client": client(),
        },
        // Зависимости пакетов идут в одну сторону: core ни от кого, клиент не знает сервера (решение 0014).
        // plugin встраивает в свою сборку core и vfs; встроенные плагины (plugins/registry) знают только
        // рантайм плагина и API окна.
        rules: [
          allowedDependencies(
            {
              core: [],
              vfs: [],
              docs: [],
              component: [],
              plugin: ["core", "vfs"],
              plugins: ["plugin", "component"],
              "abstract-server": ["core", "docs", "plugin", "plugins", "vfs"],
              "abstract-react-client": ["core", "component"],
            },
            { strict: true },
          ),
        ],
      }),
    },
    // Пакет не знает приложений.
    rules: [dependenciesDirection(["apps", "packages"])],
  }),
});

function cli() {
  return abstraction({ name: "cli", meta: module(doc("cli", "Структура")) });
}

function core() {
  const own = doc("core", "Структура");
  return abstraction({
    name: "core",
    meta: module(doc("core", "Правила")),
    children: {
      "src/contracts": layer("contracts", own),
      "src/lib": layer("core-lib", own),
      "src/model": layer("core-model", own),
      "src/live": layer("live", own),
    },
  });
}

/** Сервер: entry → features → ports, kernel, lib; фичи связаны портами, а не импортами (решение 0041). */
function server() {
  const structure = doc("abstract-server", "Структура");
  const feature = abstraction({
    name: "server-feature",
    meta: module(doc("abstract-server", "Фичи")),
    children: {
      application: layer("application", structure),
      domain: layer("domain", doc("abstract-server", "Правила")),
    },
    // Домен ничего не знает про юзкейсы.
    rules: [dependenciesDirection(["application", "domain"])],
  });
  return abstraction({
    name: "abstract-server",
    meta: module(doc("abstract-server", "Правила")),
    children: {
      "src/entry": layer("server-entry", structure),
      "src/features": layer("server-features", doc("abstract-server", "Фичи"), {
        children: { "*": feature },
        rules: [restrictCrossImports()],
      }),
      "src/ports": layer("server-ports", structure),
      "src/kernel": layer("server-kernel", structure),
      "src/lib": layer("server-lib", structure),
    },
    // Сборка над фичами, фичи над общим; ports, kernel и lib — общий низ, между собой порядка нет
    // (`lib/bundle.ts` берёт тип порта сборщика).
    rules: [
      allowedDependencies({
        "server-entry": ["server-features", "server-ports", "server-kernel", "server-lib"],
        "server-features": ["server-ports", "server-kernel", "server-lib"],
        "server-ports": ["server-kernel", "server-lib"],
        "server-kernel": ["server-ports", "server-lib"],
        "server-lib": ["server-ports", "server-kernel"],
      }),
    ],
  });
}

/**
 * Слои фичи клиента (решение 0042): compose → (model | adapters | ui) → pure-model; model, adapters и ui друг
 * друга не импортируют; ui не знает портов фичи — всё приходит пропсами.
 */
function clientUnit(name: string, meta: Record<string, unknown>) {
  const rules = doc("abstract-react-client", "Правила");
  return abstraction({
    name,
    meta: module(meta),
    children: {
      "index.ts": abstraction({ name: "index", meta: rules }),
      "ports.tsx": abstraction({ name: "ports", meta: rules }),
      compose: layer("compose", rules, { meta: group({ ...rules, level: "sentence" }) }),
      model: layer("model", rules),
      adapters: layer("adapters", rules),
      ui: layer("ui", rules),
      "pure-model": layer("pure-model", rules),
    },
    rules: [
      allowedDependencies({
        compose: ["model", "adapters", "ui", "pure-model", "ports"],
        model: ["pure-model", "ports"],
        adapters: ["pure-model", "ports"],
        ui: ["pure-model"],
        "pure-model": ["ports"],
        ports: ["compose", "model", "adapters", "ui", "pure-model"],
      }),
      isolated(["model", "adapters", "ui"]),
    ],
  });
}

function client() {
  const structure = doc("abstract-react-client", "Структура");
  return abstraction({
    name: "abstract-react-client",
    meta: module(doc("abstract-react-client", "Правила")),
    children: {
      "src/entry": layer("client-entry", structure),
      "src/features": layer("client-features", structure, {
        children: { "*": clientUnit("client-feature", doc("abstract-react-client", "Правила")) },
        // Фичи друг друга не импортируют: что нужно от соседа — портом в своём ports.tsx.
        rules: [restrictCrossImports()],
      }),
      "src/services": layer("client-services", structure, {
        children: { "*": clientUnit("client-service", structure) },
      }),
      "src/ports": layer("client-ports", structure),
      "src/kernel": layer("client-kernel", structure),
      "src/lib": layer("client-lib", structure),
    },
  });
}

/** Расширение: apps → features → kernel → shared; внутри фичи — те же слои, что у клиента. */
function extension() {
  const structure = doc("vscode-extension", "Структура");
  const featureRules = doc("vscode-extension", "Правило импортов фичи");
  const feature = abstraction({
    name: "extension-feature",
    meta: module(featureRules),
    children: {
      compose: layer("compose", featureRules, {
        meta: group({ ...featureRules, level: "sentence" }),
      }),
      model: layer("model", featureRules),
      adapters: layer("adapters", featureRules),
      ui: layer("ui", featureRules),
      "pure-model": layer("pure-model", featureRules),
    },
    rules: [
      dependenciesDirection(["compose", "model", "adapters", "ui", "pure-model"]),
      isolated(["model", "adapters", "ui"]),
    ],
  });
  return abstraction({
    name: "vscode-extension",
    meta: module(structure),
    children: {
      "src/apps": layer("extension-apps", doc("vscode-extension", "Правило импортов приложения"), {
        meta: group({
          ...doc("vscode-extension", "Правило импортов приложения"),
          level: "sentence",
        }),
      }),
      "src/features": layer("extension-features", featureRules, {
        children: { "*": feature },
        rules: [restrictCrossImports()],
      }),
      "src/kernel": layer("extension-kernel", structure),
      "src/shared": layer("extension-shared", structure),
    },
    rules: [
      dependenciesDirection([
        "extension-apps",
        "extension-features",
        "extension-kernel",
        "extension-shared",
      ]),
    ],
  });
}
