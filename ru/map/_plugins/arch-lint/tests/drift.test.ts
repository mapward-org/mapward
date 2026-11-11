import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { isFailure, loadConfig } from "../edlint/core/config/load.ts";
import { configDrift, docDrift, findSection, headings, linksToLog, parseDocRef, slug } from "../lib/drift.ts";

const FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "project");

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

describe("разметка доки", () => {
  it("заголовки без блоков кода, якорь как у GitHub", () => {
    const text = ["# A", "```", "## не он", "```", "## Правило импортов фичи", ""].join("\n");
    assert.deepEqual(
      headings(text).map((h) => h.text),
      ["A", "Правило импортов фичи"],
    );
    assert.equal(slug("Правило импортов `index`!"), "правило-импортов-index");
  });

  it("раздел — по тексту или якорю, до следующего заголовка того же уровня", () => {
    const text = ["# Док", "## Один", "текст", "### Под", "ещё", "## Два", ""].join("\n");
    assert.equal(findSection(text, "один")?.text, ["## Один", "текст", "### Под", "ещё"].join("\n"));
    assert.equal(findSection(text, "Два")?.line, 6);
    assert.equal(findSection(text, "Три"), undefined);
  });

  it("ссылка на лог — файл внутри папки лога, относительно доки", () => {
    const doc = resolve("/r/docs/architecture/a.md");
    const log = resolve("/r/docs/decisions");
    assert.equal(linksToLog("[0001](../decisions/0001-x.md)", doc, log), true);
    assert.equal(linksToLog("[лог](../decisions/)", doc, log), false);
    assert.equal(linksToLog("[код](../../src/a.ts) [web](https://x)", doc, log), false);
    assert.deepEqual(parseDocRef("docs/a.md#Раздел%20один"), { file: "docs/a.md", section: "Раздел один" });
  });
});

describe("расхождения доков", () => {
  it("находит абстракцию без доки, файл и раздел, которых нет, и раздел без записи лога", () => {
    const state = loadConfig(FIXTURE);
    if (isFailure(state)) throw new Error(state.error);
    const items = docDrift({
      root: FIXTURE,
      config: state.config,
      logDir: resolve(FIXTURE, "docs", "decisions"),
      read,
      configPath: state.configPath,
    });
    assert.deepEqual(
      items.map((i) => `${i.kind} ${i.abstraction}`),
      ["no-decision apps", "no-section apps → * → ui", "no-doc packages", "no-file packages → ui"],
    );
  });
});

describe("правка конфига без записи в логе", () => {
  const where = { configPath: "/r/evo.config.ts", logDir: "/r/docs/decisions" };
  it("конфиг изменён в рабочем дереве, лог — нет", () => {
    assert.equal(configDrift({ configDirty: true, logDirty: false }, where).length, 1);
    assert.deepEqual(configDrift({ configDirty: true, logDirty: true }, where), []);
  });
  it("коммит конфига новее последней записи лога", () => {
    assert.equal(configDrift({ configDirty: false, logDirty: false, configTime: 20, logTime: 10 }, where).length, 1);
    assert.deepEqual(configDrift({ configDirty: false, logDirty: false, configTime: 10, logTime: 20 }, where), []);
    assert.deepEqual(configDrift({ configDirty: false, logDirty: true, configTime: 20, logTime: 10 }, where), []);
  });
});
