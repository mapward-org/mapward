import fs from "node:fs";
import type { MapObject } from "@mapward/plugin";

/**
 * Карта фич mapward: одна область без рамок — фичи с полки «Фичи» (`features/`) и стрелки
 * «Зависит от» между ними (полка `features-links/`). Пресет `features` ставит это всё; поверх —
 * свои поля метрики. `hideClosed: true` прячет закрытые фичи: на карте корня — то, что в работе.
 */

export const FEATURE = "mapward://prototypes/feature";
export const DEPENDS = "mapward://prototypes/depends-on";
export const SHELF = "mapward://features";
export const LINKS = "mapward://features-links";
/** Этап «Закрыть» — седьмой: props.stage фичи. */
const CLOSE_STAGE = 7;

export type Preset = "features";

export function presetConfig(_preset: Preset): Record<string, unknown> {
  return {
    show: [`${SHELF}/*`],
    style: {
      all: { shape: "rect", view: "preview", width: 280 },
      prototypes: {
        [DEPENDS]: { color: "#ff9f40", line: "dashed" },
        [FEATURE]: { view: "preview", width: 280, maxHeight: "220px" },
      },
    },
    palette: { objects: [FEATURE], relations: [DEPENDS] },
    placeObjects: SHELF,
    placeRelations: LINKS,
  };
}

/** `params` метрики с `preset` — пресет и свои поля поверх; без `preset` — как есть. */
export function withPreset(spec: Record<string, unknown>): Record<string, unknown> {
  if (spec.preset !== "features") return spec;
  const { preset: _p, hideClosed: _h, ...own } = spec;
  return { ...presetConfig("features"), ...own };
}

/** Прятать ли закрытые фичи на этой доске — `hideClosed: true` в `params`. */
export const hidesClosed = (spec: Record<string, unknown>) => spec.hideClosed === true;

const prototypeOf = (object: MapObject) => object.layers[1]?.address;

/** Фича закрыта — этап «Закрыть» начат и её директивы выполнены (или их нет). */
export function isClosed(object: MapObject): boolean {
  if (prototypeOf(object) !== FEATURE) return false;
  if (!(Number((object.props as Record<string, unknown>).stage) >= CLOSE_STAGE)) return false;
  return (object.directives as { status?: string }[]).every((directive) => directive.status === "done");
}

/** Адреса закрытых фич под объектом — для `exclude` вьюхи. */
export function closedIn(root: MapObject): string[] {
  const out: string[] = [];
  const walk = (object: MapObject) => {
    if (isClosed(object)) out.push(object.address);
    for (const child of object.children) walk(child);
  };
  walk(root);
  return out;
}

// --- раскладка ---

const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

const wrap = (text: string, n: number) => {
  let lines = 1;
  let col = 0;
  for (const word of text.split(" ").filter(Boolean)) {
    if (col && col + 1 + word.length > n) {
      lines++;
      col = word.length;
    } else col += (col ? 1 : 0) + word.length;
  }
  return lines;
};

const isClosedOnDisk = (dir: string) => {
  if (!(Number(read(`${dir}/_index.json`).props?.stage) >= CLOSE_STAGE)) return false;
  const sd = `${dir}/_directives.state`;
  return !fs.existsSync(sd) || fs.readdirSync(sd).every((s) => read(`${sd}/${s}`).status === "done");
};

/** Адрес метрики-вьюхи → папка её `map-state.json` на диске. */
const metricDir = (R: string, view: string) => `${R}${view.slice("mapward://".length)}`;

/**
 * Карта фич столбиками по глубине зависимостей: слева фичи, которым ничего не нужно, правее —
 * те, что ждут левых. Внутри столбика — по имени папки. Закрытые фичи ставятся, только если
 * вьюха их показывает (`hideClosed` выключен).
 */
export function mapLayout(R: string, view: string, hideClosed: boolean) {
  const shelf = `${R}features`;
  const statePath = `${metricDir(R, view)}/map-state.json`;
  const st = fs.existsSync(statePath) ? read(statePath) : {};

  const A = (folder: string) => `${SHELF}/${folder}`;
  const all = fs.existsSync(shelf)
    ? fs.readdirSync(shelf).filter((x) => fs.existsSync(`${shelf}/${x}/_index.json`))
    : [];
  const open = hideClosed ? all.filter((x) => !isClosedOnDisk(`${shelf}/${x}`)) : all;
  const shown = new Set(open.map(A));

  const links = `${R}features-links`;
  const deps = (fs.existsSync(links) ? fs.readdirSync(links) : [])
    .map((d) => `${links}/${d}/_index.json`)
    .filter((f) => fs.existsSync(f))
    .map((f) => read(f).props as { from: string; to: string })
    .filter((d) => shown.has(d.from) && shown.has(d.to));

  // Глубина — длина самой длинной цепочки «Зависит от» вниз; цикл обрывается на повторе.
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const level = (a: string): number => {
    const known = depth.get(a);
    if (known !== undefined) return known;
    if (visiting.has(a)) return 0;
    visiting.add(a);
    const value = Math.max(-1, ...deps.filter((d) => d.from === a).map((d) => level(d.to))) + 1;
    visiting.delete(a);
    depth.set(a, value);
    return value;
  };
  const columns: string[][] = [];
  for (const a of [...shown].toSorted()) (columns[level(a)] ??= []).push(a);

  // высота карточки: имя по словам при ширине 280 (около 28 символов в строке) плюс превью этапа
  const H = (a: string) => 130 + 20 * wrap(read(`${shelf}/${a.slice(SHELF.length + 1)}/_index.json`).name, 28);
  const COL = 340;
  const GAP = 24;
  const pos: Record<string, { x: number; y: number }> = {};
  columns.forEach((items, c) => {
    let y = 0;
    for (const a of items ?? []) {
      pos[a] = { x: c * COL, y };
      y += H(a) + GAP;
    }
  });

  // изломы стрелок между видимыми фичами стоят в абсолютных координатах — после раскладки они врут
  const bendOps = Object.keys(st.bends ?? {})
    .filter((k) => k.split("→").every((a) => a in pos))
    .map((arrow) => ({ op: "set-bends", view, arrow, bends: [] }));

  const summary = `фич на карте ${Object.keys(pos).length}, столбиков ${columns.length}, спрятано закрытых ${all.length - open.length}`;
  return { view, ops: [{ op: "move-nodes", view, positions: pos }, ...bendOps], summary, count: Object.keys(pos).length };
}
