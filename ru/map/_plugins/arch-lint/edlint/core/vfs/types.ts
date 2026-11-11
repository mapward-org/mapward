export type Path = string;

export type VfsNode = VfsFile | VfsFolder;

export interface VfsFile {
  type: "file";
  path: Path;
}

export interface VfsFolder {
  type: "folder";
  path: Path;
  children: Array<VfsNode>;
}

/**
 * Событие вотчера: `ready` — проект прочитан; `change` — поменялись файлы (`paths`, абсолютные), и
 * `vfs` — новое дерево, если поменялся их набор, или то же самое, если только содержимое; `git` —
 * поменялись индекс или ветка git, файлы те же.
 */
export interface VfsEvents {
  type: "ready" | "change" | "git";
  vfs: VfsFolder;
  paths?: Path[];
}
