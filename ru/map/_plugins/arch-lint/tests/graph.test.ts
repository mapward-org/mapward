import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { isFailure, loadConfig } from "../edlint/core/config/load.ts";
import { DependencyParser } from "../edlint/core/dependencies-map/parse-dependencies-map.ts";
import { listFiles } from "../edlint/core/vfs/list-files.ts";
import { buildVfs } from "../edlint/core/vfs/tree.ts";
import { collapseGraph, graphFrom, graphRoot } from "../edlint/graph/index.ts";
import { analyze, violationsOf } from "../lib/analysis.ts";
import { toMap } from "../lib/layout.ts";
import { validateProject } from "../lib/validate.ts";

const FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "project");

async function analysis() {
  const state = loadConfig(FIXTURE);
  if (isFailure(state)) throw new Error(state.error);
  const root = graphRoot(state);
  const vfs = buildVfs(root, await listFiles(root));
  return analyze({ root, config: state.config, configPath: state.configPath, vfs, parser: new DependencyParser(root) });
}

describe("проверка проекта", () => {
  it("находит нарушение направления и не видит игнорируемый тест", async () => {
    const result = await validateProject(FIXTURE);
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule} ${v.path}`),
      ["default/dependencies-direction apps/web/ui/field.ts"],
    );
  });

  it("путь сужает до папки", async () => {
    assert.deepEqual((await validateProject(FIXTURE, { path: "packages" })).violations, []);
  });

  it("импорт пакета по paths ведёт в его исходники", async () => {
    const found = await analysis();
    const page = join(found.root, "apps", "web", "compose", "page.ts");
    assert.deepEqual(
      [...found.dependencies.dependencies[page]!].toSorted(),
      [join(found.root, "apps", "web", "ui", "field.ts"), join(found.root, "packages", "ui", "src", "index.ts")].toSorted(),
    );
  });
});

describe("граф", () => {
  it("рамки инстансов, модули и стрелки с нарушениями; пакеты — снаружи", async () => {
    const found = await analysis();
    const graph = await graphFrom(found, {
      path: "apps",
      dependencies: found.dependencies,
      diagnostics: found.diagnostics,
      ignored: found.ignored,
    });
    const ids = graph.nodes.map((n) => n.id);
    for (const wanted of ["apps/web", "apps/web/compose", "apps/web/ui", "apps/web/compose/page", "apps/web/ui/field", "packages/ui"]) {
      assert.ok(ids.includes(wanted), wanted);
    }
    const back = graph.edges.find((e) => e.from === "apps/web/ui/field" && e.to === "apps/web/compose/page");
    assert.match(back?.imports.find((i) => i.from.endsWith("field.ts"))?.violations[0] ?? "", /dependencies-direction/);
    // Тест игнорируется правилами: его стрелка без нарушения.
    const test = graph.edges.flatMap((e) => e.imports).find((i) => i.from.endsWith("field.test.ts"));
    assert.deepEqual(test?.violations, []);
    assert.equal(graph.nodes.find((n) => n.id === "packages/ui")?.external, true);
  });

  it("весь проект и глубина: пакеты коробками, стрелки слиты", async () => {
    const found = await analysis();
    const full = await graphFrom(found, { path: "", dependencies: found.dependencies, diagnostics: found.diagnostics });
    const top = collapseGraph(full, 2);
    assert.deepEqual(top.nodes.map((n) => n.id).toSorted(), ["apps", "apps/web", "packages", "packages/core", "packages/ui"]);
    assert.deepEqual(top.edges.map((e) => `${e.from}→${e.to}`).toSorted(), ["apps/web→packages/ui", "packages/ui→packages/core"]);
  });

  it("раскладка: у каждого узла место и размер, у рамки — ссылка на раздел доки, нарушение красное", async () => {
    const found = await analysis();
    const graph = await graphFrom(found, { path: "apps", dependencies: found.dependencies, diagnostics: found.diagnostics });
    const map = toMap(graph, "mapward://_metrics/x", found.root, (ref) => ({ label: ref.split("#")[1] ?? ref, link: ref }));
    assert.ok(map.nodes.every((n) => n.position && n.size));
    assert.equal(map.nodes.find((n) => n.id === "apps/web")?.doc?.label, "Слои");
    const back = map.relations.find((r) => r.from === "apps/web/ui/field" && r.to === "apps/web/compose/page");
    assert.equal(back?.label, "✗ 1");
    // Раскладка детерминирована.
    assert.deepEqual(toMap(graph, "v", found.root), toMap(graph, "v", found.root));
    assert.equal(violationsOf(found).length, 1);
  });
});
