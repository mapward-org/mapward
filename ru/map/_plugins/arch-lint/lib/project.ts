import { resolve } from "node:path";
import { defer, filter, map, Observable, of, ReplaySubject, share, switchMap, timer } from "rxjs";
import { isFailure, watchConfig } from "../edlint/core/config/load.ts";
import { DependencyParser } from "../edlint/core/dependencies-map/parse-dependencies-map.ts";
import type { VfsEvents } from "../edlint/core/vfs/types.ts";
import { watchFs } from "../edlint/core/vfs/watch-fs.ts";
import { graphRoot } from "../edlint/graph/index.ts";
import { analyze, type Analysis, type Project } from "./analysis.ts";

/**
 * Живой проект: конфиг и файлы вотчерами edlint. Значение — `{ ok: true, project, event }` на
 * каждую правку или `{ ok: false, error }`, когда конфиг не читается. Один на корень на процесс:
 * сколько бы метрик ни смотрело, проект читается один раз; без подписчиков держится минуту — метрика,
 * вернувшаяся на экран, не ждёт перечитывания.
 */
export type ProjectState =
  | { ok: true; project: Project; event: VfsEvents["type"]; paths: string[] }
  | { ok: false; error: string; configPath?: string };

const projects = new Map<string, Observable<ProjectState>>();

export function watchProject(cwd: string, { keep = 60_000 }: { keep?: number } = {}): Observable<ProjectState> {
  const key = resolve(cwd);
  const known = projects.get(key);
  if (known) return known;
  const live = watchConfig({ cwd: key }).pipe(
    switchMap((state): Observable<ProjectState> => {
      if (isFailure(state)) return of({ ok: false, error: state.error, ...(state.configPath ? { configPath: state.configPath } : {}) });
      return defer(() => {
        const root = graphRoot(state);
        const parser = new DependencyParser(root);
        let last: unknown;
        return watchFs(root).pipe(
          map((event): ProjectState => {
            // Набор файлов поменялся — куда ведут импорты, считается заново.
            if (event.vfs !== last) parser.forget();
            last = event.vfs;
            return {
              ok: true,
              project: { root, config: state.config, configPath: state.configPath, vfs: event.vfs, parser },
              event: event.type,
              paths: event.paths ?? [],
            };
          }),
        );
      });
    }),
    share({
      connector: () => new ReplaySubject<ProjectState>(1),
      resetOnError: true,
      resetOnComplete: true,
      resetOnRefCountZero: () => timer(keep),
    }),
  );
  projects.set(key, live);
  return live;
}

/** Разбор проекта — один на состояние: граф, нарушения и «Расхождения» берут один и тот же. */
const analyses = new WeakMap<object, Promise<Analysis>>();

export function analysisOf(state: Extract<ProjectState, { ok: true }>): Promise<Analysis> {
  let found = analyses.get(state);
  if (!found) {
    found = analyze(state.project);
    analyses.set(state, found);
  }
  return found;
}

/** Состояния, от которых меняется код: правка содержимого или набора файлов, не только git. */
export const codeStates = () => filter((state: ProjectState) => !state.ok || state.event !== "git");
