import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { filter, firstValueFrom, take, toArray } from "rxjs";
import { watchConfig } from "../edlint/core/config/load.ts";
import { getFlattenFiles } from "../edlint/core/vfs/tree.ts";
import { watchFs } from "../edlint/core/vfs/watch-fs.ts";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-lint-"));
  dirs.push(dir);
  return dir;
};
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("вотчеры", () => {
  it("новый файл — новое дерево, правка содержимого — то же дерево", async () => {
    const dir = temp();
    writeFileSync(join(dir, "a.ts"), "export {};");
    const events = firstValueFrom(watchFs(dir, { debounce: 50 }).pipe(take(3), toArray()));
    await pause(300);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "b.ts"), "export {};");
    await pause(400);
    writeFileSync(join(dir, "a.ts"), "export const a = 1;");
    const [ready, added, changed] = await events;
    assert.equal(ready!.type, "ready");
    assert.deepEqual(
      getFlattenFiles(added!.vfs).map((f) => f.path),
      [join(dir, "a.ts"), join(dir, "src", "b.ts")],
    );
    assert.equal(changed!.type, "change");
    assert.equal(changed!.vfs, added!.vfs);
    assert.deepEqual(changed!.paths, [join(dir, "a.ts")]);
  });

  it("конфиг перечитывается по правке", async () => {
    const dir = temp();
    const config = join(dir, "evo.config.ts");
    const write = (name: string) =>
      writeFileSync(config, `export default { root: { name: "${name}", children: {}, rules: [] } };`);
    write("one");
    const names = firstValueFrom(
      watchConfig({ cwd: dir, debounce: 50 }).pipe(
        filter((state) => "config" in state),
        take(2),
        toArray(),
      ),
    );
    await pause(300);
    write("two");
    assert.deepEqual(
      (await names).map((state) => ("config" in state ? state.config.root.name : "")),
      ["one", "two"],
    );
  });
});
