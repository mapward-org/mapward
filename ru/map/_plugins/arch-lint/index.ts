import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { definePlugin } from "@mapward/plugin";
import type { PluginCtx } from "@mapward/plugin";
import { defer, firstValueFrom, from, map, Observable, of, switchMap, type ObservableInput } from "rxjs";
import { Type } from "typebox";
import { collapseGraph, graphFrom, type Graph } from "./edlint/graph/index.ts";
import { useModulesFrom } from "./edlint/kit/typescript.ts";
import { violationsOf, type Violation } from "./lib/analysis.ts";
import { drift, findSection, parseDocRef, type DriftItem } from "./lib/drift.ts";
import { toMap, type DocResolver } from "./lib/layout.ts";
import { analysisOf, codeStates, watchProject, type ProjectState } from "./lib/project.ts";
import { formatViolation, validateProject, within } from "./lib/validate.ts";
import type { ObjectsMap } from "./model/types.ts";

/**
 * arch-lint — архитектурный линтер edlint (Evolution Design) в карте mapward. Границы проекта — в
 * `evo.config.ts` на его корне: абстракции (приложения, пакеты, слои) и правила между ними. Плагин
 * держит проект прочитанным вотчерами edlint и отвечает потоками: правка файла или конфига
 * перестраивает граф, нарушения и «Расхождения» сами.
 */

const DEFAULT_DECISIONS = "ru/docs/decisions";

const ROOT = Type.Optional(
  Type.String({ description: "корень проекта, где лежит evo.config.ts; по умолчанию — корень проекта карты (mapward://@)" }),
);
const METRIC = Type.Optional(
  Type.String({
    description: "адрес метрики mapward://…/_metrics/<ключ>: недостающие аргументы берутся из её params — так агент видит то же, что человек",
  }),
);
const PATH = (what: string) =>
  Type.Optional(Type.String({ description: `${what}: папка от корня проекта или абсолютный путь; пусто — весь проект` }));
const DEPTH = Type.Optional(
  Type.Number({ description: "сколько уровней вложенности рисовать: глубже — слито в предка; по умолчанию все" }),
);
const DECISIONS = Type.Optional(
  Type.String({ description: `папка лога решений от корня проекта; по умолчанию ${DEFAULT_DECISIONS}` }),
);

type GraphArgs = { metric?: string; view?: string; root?: string; path?: string; depth?: number; form?: "canvas" | "graph" };
type ViolationsArgs = { metric?: string; root?: string; path?: string };
type DriftArgs = { metric?: string; root?: string; decisions?: string };

/** Ошибка — значением, а не концом потока: поправят конфиг — придёт годный ответ. */
type Failed = { error: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Параметры метрики по её адресу: из снимка карты, уже с подстановками. */
async function metricParams(ctx: PluginCtx, address: string | undefined): Promise<Record<string, unknown>> {
  if (!address) return {};
  const owner = address.replace(/\/_metrics\/[^/]+$/, "") || "mapward://";
  const object = await firstValueFrom(ctx.tree(owner === "mapward:/" ? "mapward://" : owner, 0));
  const metric = object?.metrics.find((one) => one.address === address);
  if (!metric) throw new Error(`метрики ${address} нет`);
  const params = (metric.config as { params?: unknown }).params;
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

/** Аргументы вызова поверх params метрики: названное в вызове сильнее. */
function withMetric<T extends { metric?: string }>(ctx: PluginCtx, args: T): Observable<T> {
  return from(metricParams(ctx, args.metric)).pipe(map((params) => ({ ...params, ...stripUndefined(args) }) as T));
}

const stripUndefined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

const rootOf = (ctx: PluginCtx, root: string | undefined) => resolve(root || ctx.map.basePath);

/** Папка от корня проекта через `/`; абсолютная внутри корня — тоже. Снаружи — ошибка. */
function folderOf(root: string, path: string | undefined): string {
  if (!path) return "";
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const own = relative(root, absolute);
  if (own.startsWith("..") || isAbsolute(own)) throw new Error(`папка ${path} вне проекта ${root}`);
  return own.split(sep).join("/");
}

/** Живой ответ по проекту: на каждую правку кода — заново; неготовое и ошибки — значением. */
function live<T>(
  ctx: PluginCtx,
  root: string,
  states: (source: Observable<ProjectState>) => Observable<ProjectState>,
  answer: (state: Extract<ProjectState, { ok: true }>) => ObservableInput<T>,
): Observable<T | Failed> {
  return states(watchProject(root)).pipe(
    switchMap((state) => {
      if (!state.ok) return of<Failed>({ error: state.error });
      return defer(async () => {
        const started = Date.now();
        try {
          const value = await firstValueFrom(from(answer(state)));
          ctx.log(`${root}: ответ за ${Date.now() - started} мс`);
          return value;
        } catch (error) {
          ctx.log.error(message(error));
          return { error: message(error) } satisfies Failed;
        }
      });
    }),
  );
}

/** Куда ведёт `meta.doc`: файл от корня, строка раздела; подпись — раздел или имя файла. */
function docResolver(root: string): DocResolver {
  const texts = new Map<string, string | undefined>();
  const read = (path: string) => {
    if (!texts.has(path)) {
      try {
        texts.set(path, readFileSync(path, "utf8"));
      } catch {
        texts.set(path, undefined);
      }
    }
    return texts.get(path);
  };
  return (ref) => {
    const { file, section } = parseDocRef(ref);
    const link = resolve(root, file);
    const label = section ?? file.split("/").at(-1) ?? file;
    const text = read(link);
    const line = section && text !== undefined ? findSection(text, section)?.line : undefined;
    return { label: text === undefined ? `${label} (нет файла)` : label, link, ...(line ? { line } : {}) };
  };
}

export default definePlugin({
  description:
    "Архитектурный линтер edlint (Evolution Design) для TypeScript-проекта: границы из evo.config.ts, холст архитектуры кода " +
    "(рамки абстракций, модули, импорты, нарушения), список нарушений, проверка для экшона и «Расхождения» с доками и логом решений",
  activation: { idle: 10 * 60_000 },
  init: async (ctx) => {
    // typescript — из node_modules плагина: в сборку он не вкладывается.
    useModulesFrom(ctx.pluginDir);
  },
  templates: {
    canvas: {
      component: "view.tsx",
      description:
        "холст архитектуры кода папки: рамки инстансов абстракций, внутри модули, стрелки — импорты (красные — нарушения), " +
        "у рамки — ссылка на её раздел доки (meta.doc)",
      params: Type.Object({
        path: PATH("что показать"),
        depth: DEPTH,
        root: ROOT,
      }),
      agent: { method: "graph", params: { form: "graph" }, metric: "metric" },
    },
    violations: {
      component: "violations.tsx",
      description: "нарушения границ evo.config.ts списком; клик — файл",
      params: Type.Object({ path: PATH("чьи нарушения"), root: ROOT }),
      agent: { method: "violations", metric: "metric" },
    },
    drift: {
      component: "drift.tsx",
      description:
        "«Расхождения»: абстракция без meta.doc, ссылка на несуществующую доку или раздел, раздел без ссылки на запись лога решений, " +
        "правка evo.config.ts позже последней записи лога",
      params: Type.Object({ decisions: DECISIONS, root: ROOT }),
      agent: { method: "drift", metric: "metric" },
    },
  },
  methods: {
    graph: {
      description:
        "Граф кода папки потоком, пересчитывается по правке кода и конфига. form: canvas (по умолчанию) — вьюха холста " +
        "с раскладкой, graph — узлы (инстансы абстракций и модули) и стрелки импортов с нарушениями, без раскладки. " +
        "Ошибка (нет конфига, нет папки) — значением { error }.",
      params: Type.Object({
        metric: METRIC,
        view: Type.Optional(Type.String({ description: "чья вьюха: адрес метрики-холста; по умолчанию metric" })),
        root: ROOT,
        path: PATH("что показать"),
        depth: DEPTH,
        form: Type.Optional(Type.Union([Type.Literal("canvas"), Type.Literal("graph")])),
      }),
      run: (args, ctx) =>
        withMetric<GraphArgs>(ctx, args).pipe(
          switchMap((given) => {
            const root = rootOf(ctx, given.root);
            const view = given.view ?? given.metric ?? `arch-lint:${root}#${given.path ?? ""}`;
            return live<ObjectsMap | Graph>(ctx, root, (s) => s.pipe(codeStates()), async (state) => {
              const analysis = await analysisOf(state);
              const path = folderOf(state.project.root, given.path);
              const full = await graphFrom(analysis, {
                path,
                dependencies: analysis.dependencies,
                diagnostics: analysis.diagnostics,
                ignored: analysis.ignored,
              });
              const graph = given.depth === undefined ? full : collapseGraph(full, given.depth);
              return given.form === "graph" ? graph : toMap(graph, view, state.project.root, docResolver(state.project.root));
            });
          }),
        ),
    },

    violations: {
      description:
        "Нарушения границ потоком: { total, errors, warnings, items: [{ rule, severity, message, path, link }] }; path — только внутри папки. " +
        "Ошибка — значением { error }.",
      params: Type.Object({ metric: METRIC, root: ROOT, path: PATH("чьи нарушения") }),
      run: (args, ctx) =>
        withMetric<ViolationsArgs>(ctx, args).pipe(
          switchMap((given) => {
            const root = rootOf(ctx, given.root);
            return live(ctx, root, (s) => s.pipe(codeStates()), async (state) => {
              const items: Violation[] = within(violationsOf(await analysisOf(state)), folderOf(state.project.root, given.path));
              const errors = items.filter((v) => v.severity === "error").length;
              return { total: items.length, errors, warnings: items.length - errors, items };
            });
          }),
        ),
    },

    drift: {
      description:
        "«Расхождения» потоком: { total, items: [{ kind, message, abstraction?, doc?, link, line? }] }. kind: no-doc — у абстракции нет meta.doc; " +
        "no-file, no-section — meta.doc ведёт в несуществующий файл или раздел (заголовок markdown); no-decision — раздел без ссылки на запись " +
        "в папке лога; config-after-log — evo.config.ts изменён (коммитом или в рабочем дереве) позже последней записи лога; no-log — папки лога нет.",
      params: Type.Object({ metric: METRIC, root: ROOT, decisions: DECISIONS }),
      run: (args, ctx) =>
        withMetric<DriftArgs>(ctx, args).pipe(
          switchMap((given) => {
            const root = rootOf(ctx, given.root);
            return live(ctx, root, (s) => s, async (state) => {
              const items: DriftItem[] = await drift({
                root: state.project.root,
                config: state.project.config,
                configPath: state.project.configPath,
                decisions: given.decisions ?? DEFAULT_DECISIONS,
              });
              return { total: items.length, items };
            });
          }),
        ),
    },

    validate: {
      kind: "mutation",
      description:
        "Разовая проверка границ — для экшона и терминала: нарушения строками в вывод, итог { ok, files, errors, warnings, violations }. " +
        "Есть нарушения строгости error — вызов падает ошибкой с их числом (экшон красный, mapward action выходит с ненулевым кодом).",
      params: Type.Object({ root: ROOT, path: PATH("что проверить") }),
      run: (args, ctx) =>
        defer(async () => {
          const root = rootOf(ctx, args.root);
          ctx.step("проверка границ");
          ctx.log(`корень ${root}`);
          const result = await validateProject(root, args.path ? { path: args.path } : {});
          for (const violation of result.violations) ctx.output(formatViolation(violation));
          const summary = `${result.files} файлов, нарушений ${result.errors}, предупреждений ${result.warnings}`;
          ctx.output(summary);
          if (!result.ok) throw new Error(`arch-lint: нарушений ${result.errors} — ${summary}`);
          return result;
        }),
    },

    open: {
      kind: "mutation",
      description: "Открыть файл в редакторе на строке — раздел доки с холста. Без редактора — ошибка.",
      params: Type.Object({ link: Type.String(), line: Type.Optional(Type.Number()) }),
      run: (args, ctx) =>
        defer(async () => {
          if (!ctx.isVscode) throw new Error(`редактора нет: открыть ${args.link} некому`);
          await ctx.vscode.openFile(args.link, args.line === undefined ? {} : { line: args.line });
          return { ok: true };
        }),
    },
  },
});
