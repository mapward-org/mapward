// Проверка границ из терминала, без карты: `node --experimental-strip-types cli.ts [папка проекта] [--path папка]`.
// Код выхода 1 — есть нарушения строгости error (и строкой каждое), 2 — конфиг не читается. Для `pnpm lint` проекта.
import { resolve } from "node:path";
import { formatViolation, validateProject } from "./lib/validate.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--path");
const path = at === -1 ? undefined : args[at + 1];
const rest = at === -1 ? args : args.filter((_, i) => i !== at && i !== at + 1);
const cwd = resolve(rest[0] ?? process.cwd());

try {
  const result = await validateProject(cwd, path === undefined ? {} : { path });
  for (const violation of result.violations) console.log(formatViolation(violation));
  const summary = `arch-lint: ${result.files} файлов, нарушений ${result.errors}${result.warnings ? `, предупреждений ${result.warnings}` : ""}`;
  console.log(summary);
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  console.error(`arch-lint: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
