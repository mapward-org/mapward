import { existsSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Observable } from "rxjs";
import { loadTsModule } from "../../kit/load-module.ts";
import type { EvolutionConfig } from "./define-config.ts";
import { configErrors } from "./schema.ts";

export const CONFIG_FILES = ["evo.config.ts", "evo.config.mts", "evo.config.js", "evo.config.mjs", "evo.config.cjs"];

export interface ConfigResult {
  config: EvolutionConfig;
  configPath: string;
  /** Файлы, из которых собран конфиг: он сам и его относительные импорты. */
  files: string[];
}

/** Конфиг не прочитался: его нет, он падает или не той формы. */
export interface ConfigFailure {
  error: string;
  configPath?: string;
}

export type ConfigState = ConfigResult | ConfigFailure;

export const isFailure = (state: ConfigState): state is ConfigFailure => "error" in state;

export function findConfig(cwd: string): string | undefined {
  return CONFIG_FILES.map((name) => join(cwd, name)).find((path) => existsSync(path));
}

/** Прочитать конфиг из папки один раз. */
export function loadConfig(cwd: string): ConfigState {
  const configPath = findConfig(cwd);
  if (!configPath) return { error: `конфига нет: ни одного из ${CONFIG_FILES.join(", ")} в ${cwd}` };
  let loaded;
  try {
    loaded = loadTsModule(configPath);
  } catch (error) {
    return { error: `${basename(configPath)} не загрузился: ${message(error)}`, configPath };
  }
  const config = (loaded.exports.default ?? loaded.exports) as unknown;
  const errors = configErrors(config);
  if (errors.length > 0) {
    return { error: `${basename(configPath)} не той формы:\n${errors.join("\n")}`, configPath };
  }
  return { config: config as EvolutionConfig, configPath, files: loaded.files };
}

/**
 * Конфиг потоком: первое значение — сразу, дальше — по правке самого конфига или файлов, которые он
 * импортирует. Ошибка — тоже значение (`{ error }`): поправят — придёт годный конфиг.
 */
export function watchConfig({ cwd, onlyOne, debounce = 150 }: { cwd: string; onlyOne?: boolean; debounce?: number }) {
  return new Observable<ConfigState>((observer) => {
    let watchers: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const rewatch = (state: ConfigState) => {
      for (const one of watchers) one.close();
      watchers = [];
      // Нет конфига — ждём его появления в папке; есть — следим за его файлами.
      const targets = "files" in state ? state.files : [cwd];
      for (const target of targets) {
        try {
          const one = watch(target, () => {
            clearTimeout(timer);
            timer = setTimeout(emit, debounce);
          });
          one.on("error", () => {});
          watchers.push(one);
        } catch {
          // файл пропал между чтением и слежением — следующая правка папки вернёт его
        }
      }
      // Конфиг перезаписали заменой файла — слежение за старым кончилось; папка увидит новый.
      if ("files" in state) {
        try {
          const folder = watch(dirname(state.configPath), (_event, name) => {
            if (name && CONFIG_FILES.includes(String(name))) {
              clearTimeout(timer);
              timer = setTimeout(emit, debounce);
            }
          });
          folder.on("error", () => {});
          watchers.push(folder);
        } catch {
          // без слежения за папкой
        }
      }
    };

    const emit = () => {
      if (closed) return;
      const state = loadConfig(cwd);
      observer.next(state);
      // Подписчик мог уйти прямо на этом значении — тогда следить уже не за чем.
      if (closed) return;
      if (onlyOne) {
        observer.complete();
        return;
      }
      rewatch(state);
    };

    emit();
    return () => {
      closed = true;
      clearTimeout(timer);
      for (const one of watchers) one.close();
    };
  });
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
