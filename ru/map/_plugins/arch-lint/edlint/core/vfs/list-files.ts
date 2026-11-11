import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Path } from "./types.ts";

/** Папки, в которые не заходим никогда: зависимости и служебное git. */
export const SKIPPED = new Set(["node_modules", ".git"]);

export const isSkipped = (relativePath: string) =>
  relativePath.split(/[\\/]/).some((part) => SKIPPED.has(part));

/**
 * Файлы проекта — абсолютными путями. В репозитории git — то, что он видит: отслеживаемое и новое,
 * без игнорируемого (`.gitignore`), так в дерево не попадают сборки и сгенерированное. Вне git —
 * обход диска без `node_modules` и `.git`.
 */
export async function listFiles(root: Path): Promise<Path[]> {
  const listed = await gitFiles(root);
  const candidates = listed ?? (await walk(root));
  const present = await Promise.all(
    candidates.map(async (path) => {
      try {
        return (await stat(path)).isFile() ? path : undefined;
      } catch {
        // Удалён, но ещё в индексе git.
        return undefined;
      }
    }),
  );
  return present.filter((path): path is Path => path !== undefined);
}

function gitFiles(root: Path): Promise<Path[] | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        resolve(
          stdout
            .split("\0")
            .filter((line) => line && !isSkipped(line))
            .map((line) => join(root, ...line.split("/"))),
        );
      },
    );
  });
}

async function walk(dir: Path): Promise<Path[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map((entry) => {
      if (SKIPPED.has(entry.name)) return [];
      const full = join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    }),
  );
  return nested.flat();
}

/** Путь лежит внутри папки (или это она сама). */
export const inside = (folder: Path, path: Path) => path === folder || path.startsWith(folder + sep);
