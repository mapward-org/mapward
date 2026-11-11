import { extname, join } from "node:path";
import { getAbstractionInstanceLabel } from "../abstraction-instance/get-abstraction-instance-label.ts";
import type { AbstractionInstance } from "../abstraction-instance/types.ts";
import type { DependenciesMap } from "../dependencies-map/types.ts";
import { rule } from "../rule/rule.ts";
import type { Diagnostic, Rule } from "../rule/types.ts";
import { getFlattenFiles, getNodesRecord } from "../vfs/tree.ts";
import type { Path, VfsNode } from "../vfs/types.ts";

/** Есть ли в маске спецсимволы glob — такую абстракцию нельзя требовать по имени. */
const isGlob = (pattern: string) => /[*?[\]{}()!]/.test(pattern);

export function off<T extends Rule | Rule[]>(target: T): T {
  if (Array.isArray(target)) return target.map((r) => ({ ...r, severity: "off" as const })) as T;
  return { ...target, severity: "off" };
}

export function warn<T extends Rule | Rule[]>(target: T): T {
  if (Array.isArray(target)) return target.map((r) => ({ ...r, severity: "warn" as const })) as T;
  return { ...target, severity: "warn" };
}

export function requiredChildren(abstractions?: string[]) {
  return rule({
    name: "default/required-children",
    severity: "error",
    check({ instance, root }) {
      const diagnostics: Array<Diagnostic> = [];
      const nodesRecord = getNodesRecord(root);
      const required = Object.entries(instance.abstraction.children)
        .filter(([pattern]) => !isGlob(pattern))
        .filter(([, child]) => !abstractions || abstractions.includes(child.name));

      for (const [pattern, child] of required) {
        const path = join(instance.path, pattern);
        if (nodesRecord[path] !== undefined) continue;
        const message = `Нет обязательной абстракции "${child.name}" в "${getAbstractionInstanceLabel(instance)}"`;
        diagnostics.push(
          extname(path) === ""
            ? { message, location: { path }, fixes: [{ type: "create-folder", path }] }
            : {
                message,
                location: { path },
                fixes: [{ type: "create-file", path, content: child.fileTemplate?.(path) ?? "" }],
              },
        );
      }
      return { diagnostics };
    },
  });
}

export function noUnabstractionFiles() {
  return rule({
    name: "default/no-unabstraction-files",
    severity: "error",
    check({ instance, root }) {
      const record = getNodesRecord(root);
      const files = instance.childNodes.filter((node) => record[node]?.type === "file");
      return {
        diagnostics: files.map((node) => ({
          message: `Файлы вне абстракций в ${instance.abstraction.name} не допускаются`,
          location: { path: node },
        })),
      };
    },
  });
}

/** Файлы детей инстанса — каждому его ребёнок. */
function childFiles(instance: AbstractionInstance, root: VfsNode) {
  const nodesRecord = getNodesRecord(root);
  const entries = instance.children.flatMap((child) => {
    const node = child.path === root.path ? root : nodesRecord[child.path];
    return node ? getFlattenFiles(node).map((file) => [file.path, child] as const) : [];
  });
  return { entries, index: Object.fromEntries(entries) as Record<Path, AbstractionInstance> };
}

/** Импорты между разными детьми инстанса: кто, кого и каким файлом. */
function crossImports(instance: AbstractionInstance, root: VfsNode, dependenciesMap: DependenciesMap) {
  const { entries, index } = childFiles(instance, root);
  const out: { path: Path; from: AbstractionInstance; to: AbstractionInstance }[] = [];
  for (const [path, from] of entries) {
    for (const dependency of dependenciesMap.dependencies[path] ?? []) {
      const to = index[dependency];
      if (to !== undefined && to.path !== from.path) out.push({ path, from, to });
    }
  }
  return out;
}

export function publicAbstraction(name: string): Rule {
  return rule({
    name: "default/public-abstraction",
    severity: "error",
    check({ instance, dependenciesMap, root }) {
      const diagnostics: Array<Diagnostic> = [];
      const { entries, index } = childFiles(instance, root);
      for (const [path, child] of entries) {
        const importers = dependenciesMap.dependencyFor[path];
        if (!importers || child.abstraction.name === name) continue;
        for (const importer of importers) {
          if (index[importer] === undefined) {
            diagnostics.push({
              message: `Импорт "${getAbstractionInstanceLabel(instance)}" в обход публичного API запрещён`,
              location: { path },
            });
          }
        }
      }
      return { diagnostics };
    },
  });
}

/** Дети инстанса не импортируют друг друга. */
export function restrictCrossImports() {
  return rule({
    name: "default/restrict-cross-imports",
    severity: "error",
    check({ root, instance, dependenciesMap }) {
      return {
        diagnostics: crossImports(instance, root, dependenciesMap).map(({ path, from, to }) => ({
          message: `Запрещённая зависимость "${getAbstractionInstanceLabel(from)}" <= "${getAbstractionInstanceLabel(to)}": соседи друг друга не импортируют`,
          location: { path },
        })),
      };
    },
  });
}

/**
 * Зависимости детей идут по порядку: левый импортирует правых, но не наоборот. Абстракции, которой
 * нет в порядке, правило не касается — ни как импортирующей, ни как импортируемой.
 */
export function dependenciesDirection(order: string[]) {
  return rule({
    name: "default/dependencies-direction",
    severity: "error",
    meta: { order },
    check({ root, instance, dependenciesMap }) {
      const diagnostics: Array<Diagnostic> = [];
      for (const { path, from, to } of crossImports(instance, root, dependenciesMap)) {
        const own = order.indexOf(from.abstraction.name);
        const their = order.indexOf(to.abstraction.name);
        if (own === -1 || their === -1) continue;
        if (their < own) {
          diagnostics.push({
            message: `Запрещённая зависимость "${from.abstraction.name}" <= "${to.abstraction.name}": порядок ${order.join(" <= ")}`,
            location: { path },
          });
        }
      }
      return { diagnostics };
    },
  });
}

/**
 * Абстракции из списка друг друга не импортируют (`model`, `adapters` и `ui` фичи — только через
 * `compose`). Разные инстансы одной абстракции — тоже.
 */
export function isolated(names: string[]) {
  return rule({
    name: "default/isolated",
    severity: "error",
    meta: { isolated: names },
    check({ root, instance, dependenciesMap }) {
      return {
        diagnostics: crossImports(instance, root, dependenciesMap)
          .filter(({ from, to }) => names.includes(from.abstraction.name) && names.includes(to.abstraction.name))
          .map(({ path, from, to }) => ({
            message: `Запрещённая зависимость "${getAbstractionInstanceLabel(from)}" <= "${getAbstractionInstanceLabel(to)}": ${names.join(", ")} друг друга не импортируют`,
            location: { path },
          })),
      };
    },
  });
}

/**
 * Кто кого может импортировать — списком: `{ server: ["core"], core: [] }`. Абстракция-ключ
 * импортирует из абстракций-ключей только названных; абстракции, которой нет среди ключей, правило
 * не касается — ни как импортирующей, ни как импортируемой. `strict` — ребёнок, которого нет среди
 * ключей, сам нарушение: новому соседу сначала пишут правило.
 */
export function allowedDependencies(allowed: Record<string, string[]>, { strict = false }: { strict?: boolean } = {}) {
  return rule({
    name: "default/allowed-dependencies",
    severity: "error",
    meta: { allowed },
    check({ root, instance, dependenciesMap }) {
      const diagnostics: Array<Diagnostic> = [];
      if (strict) {
        for (const child of instance.children) {
          if (!(child.abstraction.name in allowed)) {
            diagnostics.push({
              message: `Нет правила для "${getAbstractionInstanceLabel(child)}": допишите его в allowedDependencies`,
              location: { path: child.path },
            });
          }
        }
      }
      for (const { path, from, to } of crossImports(instance, root, dependenciesMap)) {
        const own = allowed[from.abstraction.name];
        if (own === undefined || !(to.abstraction.name in allowed)) continue;
        if (from.abstraction.name === to.abstraction.name || own.includes(to.abstraction.name)) continue;
        diagnostics.push({
          message: `Запрещённая зависимость "${from.abstraction.name}" <= "${to.abstraction.name}": ${from.abstraction.name} берёт только ${own.length ? own.join(", ") : "ничего из соседей"}`,
          location: { path },
        });
      }
      return { diagnostics };
    },
  });
}
