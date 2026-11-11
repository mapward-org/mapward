#!/usr/bin/env node
// Запуск проверки границ для `pnpm lint` проекта: `node <карта>/_plugins/arch-lint/lint.mjs [корень] [--path папка]`.
// Свежий клон (CI) без зависимостей плагина — сначала ставит их, как mapward при установке, потом зовёт
// cli.ts через node со снятием типов. Код выхода — от cli.ts: 1 — нарушения, 2 — конфиг не читается.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

if (!existsSync(join(here, "node_modules", "typescript", "package.json"))) {
  const npm = spawnSync(
    "npm",
    ["install", "--omit=dev", "--omit=peer", "--no-package-lock", "--no-audit", "--no-fund", "--silent"],
    { cwd: here, stdio: "inherit", shell: process.platform === "win32" },
  );
  if (npm.status !== 0) {
    console.error(`arch-lint: зависимости плагина не поставились — npm install --omit=dev --omit=peer в ${here}`);
    process.exit(2);
  }
}

const run = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "--no-warnings", join(here, "cli.ts"), ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exit(run.status ?? 2);
