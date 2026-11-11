import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { abstraction } from "../edlint/core/abstraction.ts";
import { parseAbstractionInstance } from "../edlint/core/abstraction-instance/parse-abstraction-instance.ts";
import { loadConfig } from "../edlint/core/config/load.ts";
import { configErrors } from "../edlint/core/config/schema.ts";
import type { DependenciesMap } from "../edlint/core/dependencies-map/types.ts";
import type { Rule } from "../edlint/core/rule/types.ts";
import { allowedDependencies, dependenciesDirection, isolated, restrictCrossImports } from "../edlint/core/rules/index.ts";
import { runRules } from "../edlint/core/run-rules.ts";
import { buildVfs, getFlattenFiles, getNodesRecord } from "../edlint/core/vfs/tree.ts";
import { rankOfAllowed } from "../edlint/graph/index.ts";

const root = join("/", "project");
const at = (...parts: string[]) => join(root, ...parts);

function deps(vfs: ReturnType<typeof buildVfs>, edges: [string, string][]): DependenciesMap {
  const map: DependenciesMap = { dependencies: {}, dependencyFor: {} };
  for (const file of getFlattenFiles(vfs)) map.dependencies[file.path] = new Set();
  for (const [from, to] of edges) {
    map.dependencies[from]!.add(to);
    (map.dependencyFor[to] ??= new Set()).add(from);
  }
  return map;
}

describe("дерево файлов", () => {
  it("строится из списка: папки — по путям, дети по имени", () => {
    const vfs = buildVfs(root, [at("b", "x.ts"), at("a.ts"), at("b", "c", "y.ts")]);
    assert.deepEqual(
      getFlattenFiles(vfs).map((f) => f.path),
      [at("a.ts"), at("b", "c", "y.ts"), at("b", "x.ts")],
    );
    assert.deepEqual(
      Object.keys(getNodesRecord(vfs)).toSorted(),
      [at("a.ts"), at("b"), at("b", "c"), at("b", "c", "y.ts"), at("b", "x.ts")].toSorted(),
    );
  });

  it("файлы вне корня пропускает", () => {
    const vfs = buildVfs(root, [join("/", "other", "x.ts"), at("in.ts")]);
    assert.deepEqual(
      getFlattenFiles(vfs).map((f) => f.path),
      [at("in.ts")],
    );
  });
});

describe("инстансы абстракций", () => {
  it("шаблоны ложатся на папки и файлы, внутрь найденного не заходят", () => {
    const vfs = buildVfs(root, [
      at("features", "user", "index.ts"),
      at("features", "map", "ui.tsx"),
      at("shared", "ui", "button.tsx"),
      at("index.ts"),
      at("services", "3.service", "service.ts"),
    ]);
    const app = abstraction({
      name: "app",
      children: {
        features: abstraction({ name: "features", children: { "*": abstraction("feature") } }),
        shared: abstraction("shared"),
        "**/*.service": abstraction("service"),
      },
    });
    const instance = parseAbstractionInstance(app)(vfs);
    assert.deepEqual(
      instance.children.map((c) => [c.abstraction.name, c.path]),
      [
        ["features", at("features")],
        ["shared", at("shared")],
        ["service", at("services", "3.service")],
      ],
    );
    assert.deepEqual(
      instance.children[0]!.children.map((c) => c.path).toSorted(),
      [at("features", "map"), at("features", "user")],
    );
    assert.deepEqual(instance.childNodes.toSorted(), [at("index.ts"), at("services")].toSorted());
  });
});

const layers = (rules: Rule[]) =>
  abstraction({
    name: "feature",
    children: {
      compose: abstraction("compose"),
      model: abstraction("model"),
      ui: abstraction("ui"),
      pure: abstraction("pure"),
    },
    rules,
  });

describe("правила", () => {
  const vfs = buildVfs(root, [at("compose", "page.ts"), at("model", "store.ts"), at("ui", "view.ts"), at("pure", "fn.ts")]);
  const run = async (rules: Rule[], edges: [string, string][]) => {
    const instance = parseAbstractionInstance(layers(rules))(vfs);
    const found = await runRules({ root: vfs, instance, dependenciesMap: deps(vfs, edges) });
    return found.map((d) => `${d.rule.name} ${d.location.path}`);
  };
  const page = at("compose", "page.ts");
  const store = at("model", "store.ts");
  const view = at("ui", "view.ts");
  const fn = at("pure", "fn.ts");

  it("направление: вниз можно, вверх нельзя, вне порядка — не касается", async () => {
    const rules = [dependenciesDirection(["compose", "model", "ui"])];
    assert.deepEqual(await run(rules, [[page, view]]), []);
    assert.deepEqual(await run(rules, [[view, page]]), [`default/dependencies-direction ${view}`]);
    assert.deepEqual(await run(rules, [[fn, page]]), []);
  });

  it("изолированные друг друга не импортируют", async () => {
    const rules = [isolated(["model", "ui"])];
    assert.deepEqual(await run(rules, [[store, view]]), [`default/isolated ${store}`]);
    assert.deepEqual(await run(rules, [[page, view]]), []);
  });

  it("соседи друг друга не импортируют", async () => {
    assert.equal((await run([restrictCrossImports()], [[page, view]])).length, 1);
  });

  it("список разрешённого: ключи — по списку, остальные свободны, strict — новый сосед без правила", async () => {
    const rules = [allowedDependencies({ compose: ["model", "ui"], model: [], ui: [] })];
    assert.deepEqual(await run(rules, [[page, view]]), []);
    assert.deepEqual(await run(rules, [[store, view]]), [`default/allowed-dependencies ${store}`]);
    assert.deepEqual(await run(rules, [[fn, view]]), []);
    const strict = [allowedDependencies({ compose: [], model: [], ui: [] }, { strict: true })];
    assert.deepEqual(await run(strict, []), [`default/allowed-dependencies ${at("pure")}`]);
  });

  it("строки по списку разрешённого: кто никого не берёт — внизу", () => {
    assert.deepEqual(rankOfAllowed({ app: ["server", "core"], server: ["core"], client: ["core"], core: [] }), {
      app: 0,
      server: 1,
      client: 1,
      core: 2,
    });
  });
});

describe("конфиг", () => {
  it("грузится из TypeScript со своими импортами", () => {
    const state = loadConfig(join(import.meta.dirname, "..", "fixtures", "project"));
    if ("error" in state) assert.fail(state.error);
    assert.equal(state.config.root.name, "project");
    assert.ok(state.files.some((file) => file.endsWith("config.ts") && file.includes("edlint")));
  });

  it("без конфига — ошибка значением", () => {
    const state = loadConfig(import.meta.dirname);
    assert.match("error" in state ? state.error : "", /конфига нет/);
  });

  it("форма проверяется: путь до поля", () => {
    assert.deepEqual(configErrors({ root: { name: "x", children: { a: { name: 1 } }, rules: [] } }), [
      'root.children["a"].name: ожидалась строка',
      'root.children["a"].rules: ожидался массив правил',
      'root.children["a"].children: ожидался объект',
    ]);
  });
});
