// Граф архитектуры — инстансы абстракций поддерева, их модули и импорты между модулями.
// Модуль — элемент верхнего уровня инстанса, не абстракция (`ui/note-form.tsx` или `ui/note-form/`), тест — часть своего.
// Раскладку на холст делает тот, кто рисует; здесь только номер строки по правилам.
import { realpathSync } from "node:fs";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import type { Abstraction } from "../core/abstraction.ts";
import { parseAbstractionInstance } from "../core/abstraction-instance/parse-abstraction-instance.ts";
import type { AbstractionInstance } from "../core/abstraction-instance/types.ts";
import type { ConfigResult } from "../core/config/load.ts";
import { CODE_EXTENSIONS } from "../core/dependencies-map/parse-dependencies-map.ts";
import type { DependenciesMap } from "../core/dependencies-map/types.ts";
import type { AugmentedDiagnostic, Diagnostic } from "../core/rule/types.ts";
import { runRules } from "../core/run-rules.ts";
import { getFlattenFiles, getNodesRecord } from "../core/vfs/tree.ts";
import type { Path, VfsNode } from "../core/vfs/types.ts";

export interface GraphNode {
  /** Путь от корня проекта, через `/`. */
  id: string;
  parent?: string;
  abstraction: string;
  label: string;
  /** Абсолютный путь. */
  path: Path;
  /** Строка среди соседей: по порядку правил родителя (`order`, `allowed`), группы `isolated` — одной строкой. */
  row: number;
  /** Снаружи поддерева: модуль, куда из поддерева импортируют, и раздел корня, в котором он лежит. */
  external?: boolean;
  /** Модуль инстанса; `abstraction` у него — абстракция инстанса. */
  module?: boolean;
  /** `meta` абстракции инстанса, как в конфиге. */
  meta?: Record<string, unknown>;
  /** Нарушения, не привязанные к импорту. */
  diagnostics: string[];
}

export interface GraphImport {
  from: string;
  to: string;
  violations: string[];
}

export interface GraphEdge {
  from: string;
  to: string;
  imports: GraphImport[];
}

export interface Graph {
  root: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Прочитанный проект: конфиг и файлы. Долгоживущий процесс держит его вотчерами и строит граф без перечитывания. */
export interface GraphSource extends Pick<ConfigResult, "config" | "configPath"> {
  vfs: VfsNode;
}

export interface GraphOptions {
  /** Папка поддерева от корня проекта; пусто — весь проект. */
  path: string;
  /** Модуль ли абстракция — до него поднимаются стрелки к чужим модулям. Без ответа (`undefined`) — модуль тот, у кого есть вход `index.*`. */
  isModule?: (abstraction: Abstraction) => boolean | undefined;
  /** Импорты всего проекта; без них граф не построить — их разбирает `DependencyParser`. */
  dependencies: DependenciesMap;
  /** Нарушения правил по всему проекту, если уже посчитаны; без них граф посчитает сам. */
  diagnostics?: AugmentedDiagnostic[];
  /** Файлы, чьи импорты правила не проверяют (`ignores` конфига): их стрелки рисуются без нарушений. */
  ignored?: (path: Path) => boolean;
}

/** Корень проекта по конфигу: от него читаются файлы и считаются id узлов. */
export const graphRoot = ({ config, configPath }: Pick<ConfigResult, "config" | "configPath">): Path =>
  realpathSync.native(resolve(dirname(configPath), config.baseUrl ?? "./"));

/** Модуль — по разметке `meta.kind` абстракции; не размечено — граф решит по входу `index.*`. */
export const isModuleByMeta = (a: { meta?: Record<string, unknown> }) =>
  a.meta?.kind === "module" ? true : a.meta?.kind === "group" ? false : undefined;

/** Вход модуля: `index.ts`, `index.tsx`, `index.<среда>.ts` (`index.client.ts`, `index.webview.ts`). */
export const isIndexFile = (path: Path) => /^index(\.[\w-]+)?\.[cm]?[jt]sx?$/.test(basename(path));

/** Импорты без тех, что правила не проверяют. */
export function checkedDependencies(dependencies: DependenciesMap, ignored?: (path: Path) => boolean): DependenciesMap {
  if (!ignored) return dependencies;
  const out: DependenciesMap = { dependencies: {}, dependencyFor: {} };
  for (const [file, deps] of Object.entries(dependencies.dependencies)) {
    out.dependencies[file] = ignored(file) ? new Set() : deps;
  }
  fillDependencyFor(out);
  return out;
}

/** Граф поддерева по уже прочитанному проекту — без чтения файлов с нуля. */
export async function graphFrom(
  { config, configPath, vfs }: GraphSource,
  { path, isModule = isModuleByMeta, dependencies, diagnostics: known, ignored }: GraphOptions,
): Promise<Graph> {
  const rootPath = graphRoot({ config, configPath });
  const root = parseAbstractionInstance(config.root)(vfs);
  const id = (p: Path) => relative(rootPath, p).split(sep).join("/");
  const nodes = getNodesRecord(vfs);
  const nodeAt = (p: Path) => (p === vfs.path ? vfs : nodes[p]);

  const targetPath = resolve(rootPath, path || ".");
  // Папка без своей абстракции (`src/` над слоями) — корень с её детьми.
  const target =
    findInstance(root, targetPath) ??
    (root.children.some((c) => c.path.startsWith(targetPath + sep))
      ? { ...root, path: targetPath, children: root.children.filter((c) => c.path.startsWith(targetPath + sep)) }
      : undefined);
  if (!target) throw new Error(`в "${path}" нет ни одного инстанса абстракции из конфига`);
  const targetNode = nodeAt(target.path);
  if (!targetNode) throw new Error(`в "${path}" нет файлов`);

  // Файл поддерева → самый глубокий инстанс. Импорты наружу рисуются связью с внешним модулем.
  const ownerInside: Record<Path, AbstractionInstance> = {};
  const assign = (instance: AbstractionInstance) => {
    const node = nodeAt(instance.path);
    if (node) for (const file of getFlattenFiles(node)) ownerInside[file.path] = instance;
    for (const child of instance.children) assign(child);
  };
  assign(target);

  const checked = checkedDependencies(dependencies, ignored);
  const diagnostics = known ?? (await runRules({ root: vfs, instance: root, dependenciesMap: checked }));
  const flagged = new Set(diagnostics.map((d) => d.location.path));

  // Нарушения по каждому импорту: правила ещё раз на карте из одного импорта.
  const violationsOf = async (file: Path, dep: Path) => {
    if (ignored?.(file)) return [];
    const single: DependenciesMap = { dependencies: {}, dependencyFor: {} };
    for (const key of Object.keys(dependencies.dependencies)) single.dependencies[key] = new Set();
    single.dependencies[file] = new Set([dep]);
    fillDependencyFor(single);
    const found = await runRules({ root: vfs, instance: root, dependenciesMap: single });
    return found.filter((d) => d.location.path === file).map(messageOf);
  };

  const graphNodes = new Map<string, GraphNode>();
  const addInstance = (instance: AbstractionInstance, parent: AbstractionInstance | undefined, row: number) => {
    // Инстанс-файл без кода (README.md, попавший под шаблон `*`) на граф не идёт.
    if (nodes[instance.path]?.type === "file" && !CODE_EXTENSIONS.has(extname(instance.path))) return;
    graphNodes.set(id(instance.path), {
      id: id(instance.path),
      ...(parent && parent !== target ? { parent: id(parent.path) } : {}),
      abstraction: instance.abstraction.name,
      ...(instance.abstraction.meta ? { meta: instance.abstraction.meta } : {}),
      label: basename(instance.path),
      path: instance.path,
      row,
      diagnostics: [],
    });
    const rows = rowsOf(instance);
    for (const child of instance.children) addInstance(child, instance, rows(child));
  };
  const targetRows = rowsOf(target);
  for (const child of target.children) addInstance(child, target, targetRows(child));

  // Модули: файл кода → элемент верхнего уровня своего инстанса.
  const moduleOf: Record<Path, string> = {};
  const addModules = (instance: AbstractionInstance) => {
    for (const child of instance.children) addModules(child);
    // Файлы самого корня конфига вне абстракций (конфиги, скрипты, тесты репозитория) — не архитектура.
    if (instance.path === root.path || nodeAt(instance.path)?.type !== "folder") return;
    for (const file of instance.childNodes) {
      if (nodes[file]?.type !== "file" || !CODE_EXTENSIONS.has(extname(file))) continue;
      // Виртуальная цель (папка над инстансами) несёт childNodes корня — только свои файлы.
      if (!file.startsWith(instance.path + sep)) continue;
      const top = relative(instance.path, file).split(sep)[0]!;
      const isFile = top === basename(file);
      const unit = isFile ? top.replace(/(\.test)?\.[cm]?[jt]sx?$/, "") : top;
      const moduleId = `${id(instance.path)}/${unit}`.replace(/^\//, "");
      moduleOf[file] = moduleId;
      const seen = graphNodes.get(moduleId);
      // Подпись — файл модуля, а не его тест; папка — со слэшем.
      const label = isFile ? (top.includes(".test.") ? seen?.label ?? top : top) : `${top}/`;
      graphNodes.set(moduleId, {
        id: moduleId,
        ...(instance === target ? {} : { parent: id(instance.path) }),
        abstraction: instance.abstraction.name,
        label,
        path: isFile ? (top.includes(".test.") && seen ? seen.path : file) : resolve(instance.path, top),
        row: 0,
        module: true,
        diagnostics: [],
      });
    }
  };
  addModules(target);
  const nodeOf = (file: Path, instance: AbstractionInstance) => moduleOf[file] ?? id(instance.path);

  const parentOf = new Map<AbstractionInstance, AbstractionInstance>();
  const walk = (instance: AbstractionInstance) => {
    for (const child of instance.children) {
      parentOf.set(child, instance);
      walk(child);
    }
  };
  walk(target);
  const outsideParents = new Map<AbstractionInstance, AbstractionInstance>();
  const walkAll = (instance: AbstractionInstance) => {
    for (const child of instance.children) {
      outsideParents.set(child, instance);
      walkAll(child);
    }
  };
  walkAll(root);
  // Ближайший модуль по разметке (isModule), внутри которого лежит инстанс; цель импорта из чужого модуля.
  const moduleAround = (instance: AbstractionInstance) => {
    for (let up: AbstractionInstance | undefined = instance; up && up !== target; up = parentOf.get(up)) {
      if (isModule(up.abstraction)) return up;
    }
    return undefined;
  };
  // Вход — `index.*`; у модуля (isModule) входом считается и любой его инстанс-файл: именованный вход пакета (`src/env.ts`).
  const entryOf = (file: Path, owner: AbstractionInstance) => {
    if (file === owner.path) {
      const parent = parentOf.get(owner) ?? outsideParents.get(owner);
      return parent && (isIndexFile(file) || isModule(parent.abstraction)) ? parent : undefined;
    }
    return isIndexFile(file) && dirname(file) === owner.path ? owner : undefined;
  };
  // Вход — файл `index.*` прямо в папке инстанса или инстанс-файл `index.*` среди детей (`src/index.ts` пакета).
  const hasEntry = (instance: AbstractionInstance) =>
    isModule(instance.abstraction) ??
    (instance.children.some((child) => nodes[child.path]?.type === "file" && isIndexFile(child.path)) ||
      (nodes[instance.path]?.type === "folder" &&
        (nodes[instance.path] as { children: VfsNode[] }).children.some(
          (child) => child.type === "file" && isIndexFile(child.path),
        )));

  // Снаружи — ближайший к корню модуль на пути к файлу (isModule); не размечено — инстанс второго уровня корня.
  const outsideOf = (p: Path) => {
    let found: AbstractionInstance | undefined;
    let level = root;
    for (let depth = 0; ; depth++) {
      const next = level.children.find((c) => contains(c, p));
      if (!next) break;
      level = next;
      if (isModule(next.abstraction)) {
        found = next;
        break;
      }
      if (depth < 2 && isModule(next.abstraction) === undefined) found = next;
    }
    return found && !contains(found, target.path) && !contains(target, found.path) ? found : undefined;
  };
  // Предок файла со своим входом — от него идёт стрелка наружу; нет такого — от модуля.
  const entryAncestor = (file: Path, from: AbstractionInstance) => {
    for (let up: AbstractionInstance | undefined = from; up && up !== target; up = parentOf.get(up)) {
      if (hasEntry(up)) return id(up.path);
    }
    return nodeOf(file, from);
  };

  const edges = new Map<string, GraphEdge>();
  const violatingImports = new Set<string>();
  const addImport = async (fromId: string, toId: string, file: Path, dep: Path) => {
    const key = `${fromId}→${toId}`;
    const edge = edges.get(key) ?? { from: fromId, to: toId, imports: [] };
    const violations = flagged.has(file) ? await violationsOf(file, dep) : [];
    if (violations.length) violatingImports.add(file);
    edge.imports.push({ from: id(file), to: id(dep), violations });
    edges.set(key, edge);
  };
  const subtreeFiles = getFlattenFiles(targetNode).map((file) => file.path);
  for (const file of subtreeFiles) {
    const from = ownerInside[file];
    if (!from || (from === target && !moduleOf[file])) continue;
    for (const dep of dependencies.dependencies[file] ?? []) {
      const to = ownerInside[dep];
      if (!to) {
        // Импорт наружу — связь модулей: от предка со входом к внешнему модулю целиком.
        const outside = outsideOf(dep);
        if (!outside) continue;
        // Внешний модуль — в рамке своего раздела корня, чтобы разделы не смешивались.
        const section = root.children.find((c) => contains(c, outside.path))!;
        if (section !== outside && !graphNodes.has(id(section.path))) {
          graphNodes.set(id(section.path), {
            id: id(section.path),
            abstraction: section.abstraction.name,
            ...(section.abstraction.meta ? { meta: section.abstraction.meta } : {}),
            label: id(section.path),
            path: section.path,
            row: 0,
            external: true,
            diagnostics: [],
          });
        }
        if (!graphNodes.has(id(outside.path))) {
          graphNodes.set(id(outside.path), {
            id: id(outside.path),
            ...(section !== outside ? { parent: id(section.path) } : {}),
            abstraction: outside.abstraction.name,
            ...(outside.abstraction.meta ? { meta: outside.abstraction.meta } : {}),
            label: section !== outside ? relative(section.path, outside.path).split(sep).join("/") : id(outside.path),
            path: outside.path,
            row: 0,
            external: true,
            diagnostics: [],
          });
        }
        // oxlint-disable-next-line no-await-in-loop
        await addImport(entryAncestor(file, from), id(outside.path), file, dep);
        continue;
      }
      if (to === target && !moduleOf[dep]) continue;
      // Импорт во вход чужого инстанса — связь инстансов: от ближайшего предка с входом, не содержащего цель.
      // Внутри одного инстанса с входом — от модуля к модулю.
      const entry: AbstractionInstance | undefined = moduleAround(to) ?? entryOf(dep, to);
      let fromId = nodeOf(file, from);
      let toId = nodeOf(dep, to);
      if (entry && entry !== target && !contains(entry, file)) {
        toId = id(entry.path);
        for (let up: AbstractionInstance | undefined = from; up && up !== target; up = parentOf.get(up)) {
          if (contains(up, entry.path)) break;
          if (hasEntry(up)) {
            fromId = id(up.path);
            break;
          }
        }
      }
      if (fromId === toId) continue;
      // oxlint-disable-next-line no-await-in-loop
      await addImport(fromId, toId, file, dep);
    }
  }

  // Нарушение без нарисованного импорта (структура, лишний файл) — на узел, которому принадлежит место.
  for (const diagnostic of diagnostics) {
    const at = diagnostic.location.path;
    if (violatingImports.has(at)) continue;
    const owner = ownerInside[at] ?? deepestInside(target, at);
    const node = owner && graphNodes.get(nodeOf(at, owner));
    if (node) node.diagnostics.push(messageOf(diagnostic));
  }

  // Модули — по имени, чтобы раскладка не зависела от порядка обхода диска.
  const all = [...graphNodes.values()];
  const modules = all.filter((n) => n.module).toSorted((a, b) => a.id.localeCompare(b.id));
  return { root: id(target.path), nodes: [...all.filter((n) => !n.module), ...modules], edges: [...edges.values()] };
}

/**
 * Граф до глубины: узлы глубже `depth` уровней (0 — верхний) сливаются в предка на последнем
 * уровне, их стрелки — в его стрелки, нарушения — в его нарушения. Так холст корня показывает
 * пакеты коробками, а не все их модули.
 */
export function collapseGraph(graph: Graph, depth: number): Graph {
  if (!Number.isFinite(depth) || depth < 1) return graph;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const levelOf = (node: GraphNode): number => (node.parent ? levelOf(byId.get(node.parent)!) + 1 : 0);
  const keeper = (nodeId: string): string => {
    let node = byId.get(nodeId)!;
    while (levelOf(node) >= depth) node = byId.get(node.parent!)!;
    return node.id;
  };
  const kept = graph.nodes.filter((node) => levelOf(node) < depth).map((node) => ({ ...node, diagnostics: [...node.diagnostics] }));
  const keptById = new Map(kept.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    if (levelOf(node) < depth) continue;
    keptById.get(keeper(node.id))!.diagnostics.push(...node.diagnostics);
  }
  const edges = new Map<string, GraphEdge>();
  for (const edge of graph.edges) {
    const from = keeper(edge.from);
    const to = keeper(edge.to);
    if (from === to) continue;
    const key = `${from}→${to}`;
    const merged = edges.get(key) ?? { from, to, imports: [] };
    merged.imports.push(...edge.imports);
    edges.set(key, merged);
  }
  return { root: graph.root, nodes: kept, edges: [...edges.values()] };
}

const contains = (outer: AbstractionInstance, p: Path) => p === outer.path || p.startsWith(outer.path + sep);

function messageOf(diagnostic: Diagnostic & { rule?: { name: string } }) {
  return diagnostic.rule ? `${diagnostic.rule.name}: ${diagnostic.message}` : diagnostic.message;
}

function findInstance(instance: AbstractionInstance, path: Path): AbstractionInstance | undefined {
  if (instance.path === path) return instance;
  for (const child of instance.children) {
    if (path === child.path || path.startsWith(child.path + sep)) return findInstance(child, path);
  }
  return undefined;
}

function deepestInside(instance: AbstractionInstance, path: Path): AbstractionInstance | undefined {
  if (path !== instance.path && !path.startsWith(instance.path + sep)) return undefined;
  for (const child of instance.children) {
    const found = deepestInside(child, path);
    if (found) return found;
  }
  return instance;
}

function fillDependencyFor(map: DependenciesMap) {
  for (const [file, deps] of Object.entries(map.dependencies)) {
    for (const dep of deps) (map.dependencyFor[dep] ??= new Set()).add(file);
  }
}

/**
 * Строки детей: по порядку `dependenciesDirection` (meta.order) или по высоте в списке
 * `allowedDependencies` (meta.allowed: кто никого не берёт — внизу); группы `isolated`
 * (meta.isolated) — одной строкой. Без порядка — все в одной строке.
 */
function rowsOf(instance: AbstractionInstance): (child: AbstractionInstance) => number {
  const rules = instance.abstraction.rules;
  const order = rules.map((r) => r.meta?.order).find((o): o is string[] => Array.isArray(o));
  const allowed = rules
    .map((r) => r.meta?.allowed)
    .find((a): a is Record<string, string[]> => typeof a === "object" && a !== null && !Array.isArray(a));
  if (!order && !allowed) return () => 0;
  const rank: Record<string, number> = order
    ? Object.fromEntries(order.map((name, i) => [name, i]))
    : rankOfAllowed(allowed!);
  for (const rule of rules) {
    const isolatedNames = rule.meta?.isolated;
    if (!Array.isArray(isolatedNames)) continue;
    const min = Math.min(...isolatedNames.map((name: string) => rank[name] ?? Number.MAX_SAFE_INTEGER));
    for (const name of isolatedNames) if (name in rank) rank[name] = min;
  }
  const distinct = [...new Set(Object.values(rank))].toSorted((a, b) => a - b);
  return (child) => {
    const r = rank[child.abstraction.name];
    return r === undefined ? distinct.length : distinct.indexOf(r);
  };
}

/** Строка по списку разрешённого: кто никого из соседей не берёт — внизу, кто берёт — выше самого высокого из взятых. */
export function rankOfAllowed(allowed: Record<string, string[]>): Record<string, number> {
  const height = new Map<string, number>();
  const visiting = new Set<string>();
  const heightOf = (name: string): number => {
    const known = height.get(name);
    if (known !== undefined) return known;
    if (visiting.has(name)) return 0;
    visiting.add(name);
    const below = (allowed[name] ?? []).filter((dep) => dep in allowed && dep !== name);
    const value = below.length ? Math.max(...below.map(heightOf)) + 1 : 0;
    visiting.delete(name);
    height.set(name, value);
    return value;
  };
  const names = Object.keys(allowed);
  const top = Math.max(0, ...names.map(heightOf));
  return Object.fromEntries(names.map((name) => [name, top - heightOf(name)]));
}
