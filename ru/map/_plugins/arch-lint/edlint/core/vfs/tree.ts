import { join, relative, sep } from "node:path";
import { memoize } from "../../kit/memoize.ts";
import type { Path, VfsFile, VfsFolder, VfsNode } from "./types.ts";

/**
 * Дерево из списка файлов: папки — те, что лежат на их путях. Порядок детей — по имени, чтобы дерево
 * не зависело от порядка обхода диска. Пути — абсолютные, разделитель — системный.
 */
export function buildVfs(root: Path, files: Iterable<Path>): VfsFolder {
  const top: Draft = { path: root, folders: new Map(), files: [] };
  for (const file of files) {
    const parts = relative(root, file).split(sep);
    if (parts.length === 0 || parts[0] === ".." || parts[0] === "") continue;
    let at = top;
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.get(part);
      if (!next) {
        next = { path: join(at.path, part), folders: new Map(), files: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.files.push(join(root, ...parts));
  }
  return freeze(top);
}

type Draft = { path: Path; folders: Map<string, Draft>; files: Path[] };

const freeze = (draft: Draft): VfsFolder => ({
  type: "folder",
  path: draft.path,
  children: [
    ...[...draft.folders.values()].map(freeze),
    ...draft.files.map((path): VfsFile => ({ type: "file", path })),
  ].toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
});

export const createVfsRoot = (path: Path): VfsFolder => ({ type: "folder", path, children: [] });

export const getFlattenFiles = memoize((node: VfsNode): VfsFile[] => {
  const out: VfsFile[] = [];
  const walk = (at: VfsNode) => {
    if (at.type === "file") out.push(at);
    else for (const child of at.children) walk(child);
  };
  walk(node);
  return out;
});

/** Все узлы поддерева по пути, кроме самого корня (как в исходном edlint). */
export const getNodesRecord = memoize((node: VfsNode): Record<Path, VfsNode> => {
  const out: Record<Path, VfsNode> = {};
  const walk = (at: VfsNode) => {
    if (at.type === "file") return;
    for (const child of at.children) {
      out[child.path] = child;
      walk(child);
    }
  };
  if (node.type === "file") out[node.path] = node;
  else walk(node);
  return out;
});
