import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { filter, Observable } from "rxjs";
import { isSkipped, listFiles } from "./list-files.ts";
import { buildVfs } from "./tree.ts";
import type { Path, VfsEvents, VfsFolder } from "./types.ts";

export interface WatchFsOptions {
  /** Только первое дерево — `ready`, без слежения. */
  onlyReady?: boolean;
  /** Сколько ждать тишины после правки, мс: сохранение файла даёт пачку событий. */
  debounce?: number;
}

/**
 * Файлы проекта потоком. Сначала `ready` с деревом, дальше — по правке: `change` с поменявшимися
 * путями и `git`, когда поменялись индекс или ветка. Слежение — `fs.watch` с `recursive`, один на
 * корень. Правка содержимого известного файла дерево не перестраивает; появление, удаление и
 * переименование перечитывают список файлов (`git ls-files`) — новое дерево приходит, только если
 * набор файлов и правда поменялся: запись в игнорируемый `dist/` ничего не будит.
 */
export function watchFs(root: Path, { onlyReady, debounce = 150 }: WatchFsOptions = {}) {
  const events$ = new Observable<VfsEvents>((observer) => {
    let closed = false;
    let vfs: VfsFolder | undefined;
    let known = new Set<Path>();
    let pending = new Set<string>();
    let gitTouched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watcher: FSWatcher | undefined;
    let running: Promise<void> = Promise.resolve();

    const relist = async () => {
      const files = await listFiles(root);
      const next = new Set(files);
      const same = next.size === known.size && files.every((file) => known.has(file));
      if (!same || !vfs) {
        known = next;
        vfs = buildVfs(root, files);
      }
      return !same;
    };

    const flush = () => {
      const paths = [...pending];
      const git = gitTouched;
      pending = new Set();
      gitTouched = false;
      running = running.then(async () => {
        if (closed || !vfs) return;
        const absolute = paths.map((path) => join(root, path));
        // Только содержимое знакомых файлов — дерево то же.
        const structural = absolute.some((path) => !known.has(path) || !isFile(path));
        const changed = structural ? await relist() : false;
        if (closed) return;
        const touched = absolute.filter((path) => known.has(path) || changed);
        if (changed || touched.some((path) => known.has(path))) {
          observer.next({ type: "change", vfs, paths: touched });
        } else if (git) {
          observer.next({ type: "git", vfs });
        }
      });
    };

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(flush, debounce);
    };

    running = (async () => {
      try {
        await relist();
      } catch (error) {
        observer.error(error);
        return;
      }
      if (closed || !vfs) return;
      observer.next({ type: "ready", vfs });
      if (closed) return;
      if (onlyReady) {
        observer.complete();
        return;
      }
      try {
        watcher = watch(root, { recursive: true }, (_event, name) => {
          if (name === null) {
            gitTouched = true;
            schedule();
            return;
          }
          const relative = String(name);
          if (/^\.git[\\/](index|HEAD|refs)/.test(relative)) {
            gitTouched = true;
            schedule();
            return;
          }
          if (isSkipped(relative)) return;
          pending.add(relative);
          schedule();
        });
        // Папку удалили из-под вотчера и т.п. — слежение молча кончается, прочитанное остаётся.
        watcher.on("error", () => {});
      } catch {
        // Без рекурсивного слежения (старый node на linux) — только первое дерево.
      }
    })();

    return () => {
      closed = true;
      clearTimeout(timer);
      watcher?.close();
    };
  });
  return onlyReady ? events$.pipe(filter((event) => event.type === "ready")) : events$;
}

function isFile(path: Path): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}
