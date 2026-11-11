import type { EvolutionConfig } from "./define-config.ts";

/**
 * Проверка формы конфига — руками, а не zod: так у конфига нет зависимостей, кроме самого edlint.
 * Ответ — список ошибок путями до поля; пустой — конфиг годится.
 */
export function configErrors(data: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(data)) return ["конфиг — не объект: export default defineConfig({ root })"];
  abstractionErrors(data.root, "root", errors, new Set());
  for (const key of ["files", "ignores"] as const) {
    const value = data[key];
    if (value !== undefined && (!Array.isArray(value) || value.some((item) => typeof item !== "string"))) {
      errors.push(`${key}: ожидался массив строк`);
    }
  }
  if (data.baseUrl !== undefined && typeof data.baseUrl !== "string") errors.push("baseUrl: ожидалась строка");
  return errors;
}

export const isConfig = (data: unknown): data is EvolutionConfig => configErrors(data).length === 0;

function abstractionErrors(value: unknown, at: string, errors: string[], seen: Set<unknown>): void {
  if (seen.has(value)) return;
  seen.add(value);
  if (!isRecord(value)) {
    errors.push(`${at}: ожидалась абстракция — abstraction(…)`);
    return;
  }
  if (typeof value.name !== "string") errors.push(`${at}.name: ожидалась строка`);
  if (value.meta !== undefined && !isRecord(value.meta)) errors.push(`${at}.meta: ожидался объект`);
  if (!Array.isArray(value.rules)) errors.push(`${at}.rules: ожидался массив правил`);
  else {
    value.rules.forEach((rule: unknown, index: number) => {
      if (!isRecord(rule) || typeof rule.name !== "string" || typeof rule.check !== "function") {
        errors.push(`${at}.rules[${index}]: ожидалось правило — rule(…)`);
      } else if (!["off", "warn", "error"].includes(rule.severity as string)) {
        errors.push(`${at}.rules[${index}].severity: off, warn или error`);
      }
    });
  }
  if (!isRecord(value.children)) errors.push(`${at}.children: ожидался объект`);
  else {
    for (const [matcher, child] of Object.entries(value.children)) {
      abstractionErrors(child, `${at}.children["${matcher}"]`, errors, seen);
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
