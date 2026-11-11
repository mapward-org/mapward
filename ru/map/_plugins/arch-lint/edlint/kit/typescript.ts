import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as TypeScript from "typescript";

/**
 * TypeScript — зависимость, которую берём во время работы, а не сборкой. Плагин mapward собирается
 * в один файл, и вложить в него `typescript.js` (9 МБ, с необязательными `require` внутри) нельзя.
 * Поэтому `require` — из `node_modules` плагина: папку называет плагин (`useModulesFrom`), иначе —
 * рядом с этим файлом или от рабочей папки процесса. Нужна версия с JS API — 5.x.
 */
let loaded: typeof TypeScript | undefined;
let base: string | undefined;

export function useModulesFrom(dir: string): void {
  base = dir;
}

function here(): string | undefined {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}

export function requireFromPlugin<T>(id: string): T {
  const tried: string[] = [];
  for (const dir of [base, here(), process.cwd()]) {
    if (!dir || tried.includes(dir)) continue;
    tried.push(dir);
    try {
      return createRequire(join(dir, "package.json"))(id) as T;
    } catch {
      // ищем дальше
    }
  }
  throw new Error(
    `${id} не найден (искали от ${tried.join(", ")}): поставьте зависимости плагина — ` +
      "npm install --omit=dev --omit=peer --no-package-lock в его папке",
  );
}

export function typescript(): typeof TypeScript {
  loaded ??= requireFromPlugin<typeof TypeScript>("typescript");
  return loaded;
}
