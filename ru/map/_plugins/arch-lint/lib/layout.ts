// Раскладка графа edlint в форму холста: рамки инстансов, модули, стрелки с портами и дорожками.
// Чистая: граф и корень проекта на входе, вьюха холста на выходе — тестируется без карты.
import { join } from "node:path";
import { isIndexFile, type Graph, type GraphNode } from "../edlint/graph/index.ts";
import type { ObjectsMap, ViewNode, ViewRelation } from "../model/types.ts";

// Размеры — как у холста: отступ рамки сбоку 16, сверху 40 (подпись), зазор 24.
const SIDE = 16;
const TOP = 40;
const GAP = 24;
// Между строками — втрое больше: там дорожки стрелок.
const ROW_GAP_FACTOR = 3;
// Холст выводит стрелку на 20 от карточки, прежде чем повернуть; дорожки — дальше, с шагом.
const STUB = 20;
// Зазор между ступенями лесенки нижних строк.
const STAIR_GAP = 48;
// Коридор между столбцом платформы слева и графом: в нём вертикальные дорожки стрелок к платформе.
const COLUMN_GAP = 200;
const TRACK_STEP = 8;
const LEAF_HEIGHT = 48;
// Слова в строке — в этом порядке, остальное — как в конфиге.
const WORD_ORDER = ["ui", "model", "adapters"];

// Буквы, слова, предложения (Evolution Design): буквы — чистое снизу, слова — части, предложения — сборка.
// Уровень берётся из `meta.level` абстракции; не размечено — по привычному имени слоя.
type Level = "letter" | "word" | "sentence";
const LEVEL: Record<string, Level> = {
  "pure-model": "letter",
  lib: "letter",
  shared: "letter",
  kernel: "letter",
  core: "letter",
  "domain-model": "letter",
  domain: "letter",
  ports: "letter",
  adapters: "word",
  model: "word",
  ui: "word",
  "use-cases": "word",
  application: "word",
  services: "word",
  compose: "sentence",
  index: "sentence",
  entry: "sentence",
  apps: "sentence",
};
const levelOf = (node: GraphNode): Level | undefined => {
  const own = node.meta?.level;
  return own === "letter" || own === "word" || own === "sentence" ? own : LEVEL[node.abstraction];
};
const COLORS = {
  letter: { color: "#7ed957", textColor: "#1f1f1f" },
  word: { color: "#ffe066", textColor: "#1f1f1f" },
  sentence: { color: "#4aa3ff", textColor: "#1f1f1f" },
  frame: { color: "#9e9e9e", textColor: "#ffffff" },
  outside: { color: "#c79bff", textColor: "#1f1f1f" },
  // Группа — не модуль, только складывает модули рядом: прозрачная.
  group: { color: "transparent", textColor: "#9e9e9e" },
  violation: { color: "#ff5252", textColor: "#ffffff" },
};

type Size = { width: number; height: number };

/** Род соседа в строке: модули — одним родом, инстансы — по абстракции. */
const group = (n: GraphNode) => (n.module ? "module" : n.abstraction);

/** С какой стороны отрезка a→b лежит точка c. */
const side = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

/** Точка рамки в долях: правая сторона — по высоте, верх и низ — по ширине. */
const anchorAt = (where: "top" | "bottom" | "right", frac: number) => (where === "right" ? { x: 1, y: frac } : { x: frac, y: where === "top" ? 0 : 1 });
type Point = { x: number; y: number };

/** Куда ведёт `meta.doc` абстракции: подпись, файл и строка раздела. Нет — у рамки нет ссылки. */
export type DocLink = { label: string; link: string; line?: number };
export type DocResolver = (ref: string) => DocLink | undefined;

export function toMap(graph: Graph, view: string, projectRoot: string, docOf: DocResolver = () => undefined): ObjectsMap {
  const children = new Map<string | undefined, GraphNode[]>();
  for (const node of graph.nodes) {
    const list = children.get(node.parent) ?? [];
    list.push(node);
    children.set(node.parent, list);
  }

  const label = (node: GraphNode) => {
    // Листу хватает имени файла; рамке — имени и абстракции («notes · feature»).
    if (node.module || node.external || !children.get(node.id)?.length) return node.label;
    const bare = node.label.replace(/\.[cm]?[jt]sx?$/, "");
    return bare === node.abstraction || bare.startsWith(`${node.abstraction}.`) ? node.label : `${node.label} · ${node.abstraction}`;
  };
  const leafSize = (node: GraphNode): Size => ({ width: Math.max(160, Math.round(label(node).length * 7.5) + 32), height: LEAF_HEIGHT });

  const sizes = new Map<string, Size>();
  const positions = new Map<string, Point>();
  // Порядок соседей одного рода в строке (модули рамки, фичи слоя, входы entries) — по возрастанию ранга.
  // Ранг подбирается ниже, чтобы стрелки меньше пересекались; уровни и порядок ui · model · adapters не трогаются.
  let rank = new Map<string, number>();

  // Раскладка сверху вниз: index и compose — предложения, ниже слова ui · model · adapters, внизу по центру
  // буквы (pure-model). Строки — по правилам родителя (`row`), каждая по центру рамки; модули рамки — одной линией.
  const placeRows = (nodes: GraphNode[], origin: Point, gap: number): Size => {
    // Без направления у родителя (фича) — по уровням: входы сверху, стороны, буквы (pure-model) снизу.
    const flat = new Set(nodes.filter((n) => !n.external).map((n) => n.row)).size === 1;
    // Подмодули (модули внутри фичи) — своей строкой между сторонами и буквами.
    const tier = (n: GraphNode) =>
      n.module ? 1 : levelOf(n) === "sentence" ? 0 : levelOf(n) === "letter" ? 3 : n.meta?.kind === "module" ? 2 : 1;
    // Внешние модули — нижней строкой: зависимости идут вниз.
    const rowOf = (n: GraphNode) => (n.external ? Number.MAX_SAFE_INTEGER : flat ? tier(n) : n.row);
    const rows = new Map<number, GraphNode[]>();
    for (const node of nodes) rows.set(rowOf(node), [...(rows.get(rowOf(node)) ?? []), node]);
    const word = (n: GraphNode) => WORD_ORDER.indexOf(n.abstraction);
    const lines = [...rows.keys()]
      .toSorted((a, b) => a - b)
      .map((row) => rows.get(row)!.toSorted((a, b) => word(a) - word(b)))
      .map((line) => {
        const slots = new Map<string, number[]>();
        line.forEach((n, i) => slots.set(group(n), [...(slots.get(group(n)) ?? []), i]));
        const out = [...line];
        for (const idx of slots.values()) {
          const members = idx.map((i) => line[i]!).toSorted((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
          idx.forEach((slot, k) => (out[slot] = members[k]!));
        }
        return out;
      });

    const measured = lines.map((line) => {
      const items = line.map((node) => ({ node, size: layout(node) }));
      const width = items.reduce((sum, i) => sum + i.size.width, 0) + gap * (items.length - 1);
      return { items, width, height: Math.max(...items.map((i) => i.size.height)) };
    });
    // Строки ниже основной (самой широкой) — лесенкой справа налево, без общих участков по x, а самая нижняя —
    // у левого края: стрелка сверху к нижней строке не проходит сквозь другую нижнюю. Выше основной — по центру.
    const main = measured.reduce((best, l, i) => (l.width > measured[best]!.width ? i : best), 0);
    const below = measured.slice(main + 1);
    const stair = below.reduce((sum, l) => sum + l.width, 0) + STAIR_GAP * Math.max(0, below.length - 1);
    const width = Math.max(stair, ...measured.map((l) => l.width));
    let y = origin.y;
    // Рамки одной строки — одной высоты: низ строки общий, стрелки уходят под строку, а не под соседнюю рамку.
    for (const line of measured) {
      for (const { node, size } of line.items) {
        if (children.get(node.id)?.length) {
          size.height = line.height;
          sizes.set(node.id, size);
        }
      }
    }
    let stairRight = origin.x + width;
    for (const [i, line] of measured.entries()) {
      let x: number;
      if (i <= main) x = origin.x + (width - line.width) / 2;
      else if (i === measured.length - 1 && below.length > 1) x = origin.x; // самая нижняя — у левого края
      else {
        x = stairRight - line.width;
        stairRight = x - STAIR_GAP;
      }
      for (const { node, size } of line.items) {
        positions.set(node.id, { x, y });
        x += size.width + gap;
      }
      y += line.height + gap * ROW_GAP_FACTOR;
    }
    return { width, height: y - gap * ROW_GAP_FACTOR - origin.y };
  };

  // Самый населённый внешний раздел (например, соседние пакеты) — столбиком у левого края: его берут
  // отовсюду, и снизу ему не место.
  const columnId = (() => {
    const sections = (children.get(undefined) ?? []).filter((n) => n.external && (children.get(n.id)?.length ?? 0) > 0);
    return sections.toSorted((a, b) => (children.get(b.id)?.length ?? 0) - (children.get(a.id)?.length ?? 0))[0]?.id;
  })();
  const isColumn = (n: GraphNode) => n.id === columnId;
  const placeColumn = (nodes: GraphNode[], origin: Point): Size => {
    let y = origin.y;
    let width = 0;
    for (const node of nodes.toSorted((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))) {
      const size = layout(node);
      // Пакет — на высоте тех, кто его берёт (ранг — средняя y соседей; столбец стоит в начале координат), но не выше соседа.
      y = Math.max(y, (rank.get(node.id) ?? 0) - size.height / 2);
      positions.set(node.id, { x: origin.x, y });
      y += size.height + GAP;
      width = Math.max(width, size.width);
    }
    return { width, height: y - GAP - origin.y };
  };

  const layout = (node: GraphNode): Size => {
    const own = children.get(node.id);
    const place = (nodes: GraphNode[], origin: Point) => (isColumn(node) ? placeColumn(nodes, origin) : placeRows(nodes, origin, GAP));
    const size = own?.length
      ? (({ width, height }) => ({ width: Math.max(160, width + 2 * SIDE), height: height + TOP + SIDE }))(place(own, { x: SIDE, y: TOP }))
      : leafSize(node);
    sizes.set(node.id, size);
    return size;
  };

  let columnRight: number | undefined;
  const run = () => {
    sizes.clear();
    positions.clear();
    const roots = children.get(undefined) ?? [];
    const column = roots.find(isColumn);
    columnRight = undefined;
    let x = 0;
    if (column) {
      const size = layout(column);
      positions.set(column.id, { x: 0, y: 0 });
      columnRight = size.width;
      x = size.width + COLUMN_GAP;
    }
    placeRows(roots.filter((n) => n !== column), { x, y: 0 }, GAP * 2);
  };

  // Меньше пересечений: барицентры по проходам (как у Сугиямы, но внутри зафиксированных строк).
  // Узел тянется к среднему x тех, с кем связан он или его потомки снаружи себя; берётся лучший проход.
  const parentOf = new Map(graph.nodes.map((n) => [n.id, n.parent]));
  const lineage = (id: string) => {
    const out = [id];
    for (let p = parentOf.get(id); p; p = parentOf.get(p)) out.push(p);
    return out;
  };
  const neighbors = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const a = lineage(edge.from);
    const b = lineage(edge.to);
    for (const id of a) if (!b.includes(id)) neighbors.set(id, [...(neighbors.get(id) ?? []), edge.to]);
    for (const id of b) if (!a.includes(id)) neighbors.set(id, [...(neighbors.get(id) ?? []), edge.from]);
  }
  const absolute = (id: string) => {
    let { x, y } = positions.get(id)!;
    for (let p = parentOf.get(id); p; p = parentOf.get(p)) {
      x += positions.get(p)!.x;
      y += positions.get(p)!.y;
    }
    return { x, y, ...sizes.get(id)! };
  };
  const centerX = (id: string) => {
    const b = absolute(id);
    return b.x + b.width / 2;
  };
  const centerY = (id: string) => {
    const b = absolute(id);
    return b.y + b.height / 2;
  };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Стрелка для подсчёта пересечений — отрезок от низа источника к верху цели.
  type Segment = { from: string; to: string; p: Point; q: Point };
  const segmentsNow = (): Segment[] =>
    graph.edges.map((e) => {
      const a = absolute(e.from);
      const b = absolute(e.to);
      return { from: e.from, to: e.to, p: { x: a.x + a.width / 2, y: a.y + a.height }, q: { x: b.x + b.width / 2, y: b.y } };
    });
  const cross = (s: Segment, t: Segment) =>
    s.from !== t.from &&
    s.from !== t.to &&
    s.to !== t.from &&
    s.to !== t.to &&
    side(s.p, s.q, t.p) * side(s.p, s.q, t.q) < 0 &&
    side(t.p, t.q, s.p) * side(t.p, t.q, s.q) < 0;
  const countAll = (segments: Segment[]) => {
    let count = 0;
    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) if (cross(segments[i]!, segments[j]!)) count++;
    return count;
  };
  const crossings = () => countAll(segmentsNow());
  /**
   * Пересечения после сдвига — от известного счёта: перестановка соседей двигает только их стрелки, и
   * перебирать заново все пары (E² на каждую из тысячи проб) незачем. Пары, где сдвинутых нет, те же;
   * у остальных вычитается старое и прибавляется новое. Счёт точный — раскладка та же, что полным перебором.
   */
  const crossingsSince = (before: Segment[], count: number, after: Segment[]) => {
    const moved: number[] = [];
    const isMoved = new Uint8Array(after.length);
    for (let i = 0; i < after.length; i++) {
      const o = before[i]!;
      const n = after[i]!;
      if (o.p.x !== n.p.x || o.p.y !== n.p.y || o.q.x !== n.q.x || o.q.y !== n.q.y) {
        moved.push(i);
        isMoved[i] = 1;
      }
    }
    let next = count;
    for (const i of moved) {
      for (let j = 0; j < after.length; j++) {
        if (j === i || (isMoved[j] && j < i)) continue; // пару двух сдвинутых считаем один раз
        if (cross(before[i]!, before[j]!)) next--;
        if (cross(after[i]!, after[j]!)) next++;
      }
    }
    return next;
  };

  run();
  const initial = crossings();
  let best = { count: initial, rank };
  for (let pass = 0; pass < 12; pass++) {
    const next = new Map<string, number>();
    for (const node of graph.nodes) {
      const around = neighbors.get(node.id);
      // В столбце порядок — по высоте: модуль встаёт на уровне тех, кто его берёт.
      const along = node.parent !== undefined && isColumn(byId.get(node.parent)!) ? centerY : centerX;
      next.set(node.id, around?.length ? around.reduce((sum, id) => sum + along(id), 0) / around.length : along(node.id));
    }
    rank = next;
    run();
    const count = crossings();
    if (count < best.count) best = { count, rank };
  }
  rank = best.rank;
  run();

  // Дожать перестановками соседей: поменять местами двух рядом стоящих одного рода, если так меньше пересечений.
  const siblingsInLine = () => {
    const lines = new Map<string, GraphNode[]>();
    for (const node of graph.nodes) {
      const key = `${node.parent}|${node.module ? "module" : node.abstraction}|${positions.get(node.id)!.y}`;
      lines.set(key, [...(lines.get(key) ?? []), node]);
    }
    return [...lines.values()].filter((l) => l.length > 1).map((l) => l.toSorted((a, b) => positions.get(a.id)!.x - positions.get(b.id)!.x));
  };
  rank = new Map(graph.nodes.map((n) => [n.id, n.parent !== undefined && isColumn(byId.get(n.parent)!) ? centerY(n.id) : centerX(n.id)]));
  run();
  // Принятая раскладка: от неё считается каждая проба.
  let accepted = segmentsNow();
  let acceptedCount = countAll(accepted);
  for (let pass = 0, improved = true; pass < 4 && improved; pass++) {
    improved = false;
    for (const line of siblingsInLine()) {
      for (let i = 0; i + 1 < line.length; i++) {
        const [a, b] = [line[i]!, line[i + 1]!];
        const swapped = new Map(rank);
        swapped.set(a.id, rank.get(b.id)!);
        swapped.set(b.id, rank.get(a.id)!);
        const previous = rank;
        rank = swapped;
        run();
        const tried = segmentsNow();
        const count = crossingsSince(accepted, acceptedCount, tried);
        if (count < best.count) {
          best = { count, rank };
          accepted = tried;
          acceptedCount = count;
          [line[i], line[i + 1]] = [b, a];
          improved = true;
        } else {
          rank = previous;
        }
      }
    }
  }
  rank = best.rank;
  run();

  const nodes = graph.nodes.map((node) => {
    const own = children.get(node.id) ?? [];
    const expanded = own.length > 0;
    // Модуль или группа — из разметки (`meta.kind` абстракции в evo.config.ts); не размечено — по тому, есть ли вход.
    const kind = node.meta?.kind ?? (own.some((child) => isIndexFile(child.label)) ? "module" : "group");
    const level = levelOf(node);
    const palette = node.diagnostics.length
      ? COLORS.violation
      : node.external
        ? expanded ? COLORS.group : COLORS.outside
        : expanded
          ? kind === "module" ? COLORS.frame : COLORS.group
          : level
            ? COLORS[level]
            : COLORS.frame;
    const doc = !node.module && typeof node.meta?.doc === "string" ? docOf(node.meta.doc) : undefined;
    const position = positions.get(node.id);
    const size = sizes.get(node.id);
    const out: ViewNode = {
      id: node.id,
      kind: "object",
      label: node.diagnostics.length ? `${label(node)} ✗` : label(node),
      link: node.path,
      object: node.path,
      ...(node.parent ? { parent: node.parent } : {}),
      shape: expanded ? "rect" : "round",
      ...palette,
      view: "simple",
      expanded,
      ...(position ? { position } : {}),
      ...(size ? { size } : {}),
      ...(node.diagnostics.length ? { hint: node.diagnostics.join("\n") } : {}),
      ...(doc ? { doc } : {}),
    };
    return out;
  });

  // Стрелки — как в послойных раскладках: порты и дорожки.
  // Порты: стрелки одной стороны карточки выходят из разных точек, по порядку x другого конца — не перекрещиваясь на выходе.
  // Дорожки: горизонтальный участок у каждой стрелки на своей высоте; перекрывающиеся по x — на разных.
  // Вниз — выход снизу, вход сверху; вверх — наоборот; в одной строке — дугой поверх.
  type Side = "top" | "bottom" | "right";
  const columnRoot = (children.get(undefined) ?? []).find(isColumn)?.id;
  // Предок `from` сразу под общим предком с `to` (или сам `from`), в абсолютных координатах.
  const outermost = (from: string, to: string) => {
    const mine = lineage(from);
    const theirs = new Set(lineage(to));
    const common = mine.findIndex((id) => theirs.has(id));
    return absolute(mine[common === -1 ? mine.length - 1 : Math.max(0, common - 1)]!);
  };
  const routes = graph.edges.map((edge) => {
    const a = absolute(edge.from);
    const b = absolute(edge.to);
    // К столбцу: вниз из источника, по дорожке под его строкой к коридору, по коридору — к модулю справа.
    const toColumn = columnRoot !== undefined && lineage(edge.to).includes(columnRoot) && !lineage(edge.from).includes(columnRoot);
    const kind = toColumn ? "down" : a.y + a.height <= b.y ? "down" : b.y + b.height <= a.y ? "up" : "same";
    const fromSide: Side = kind === "down" ? "bottom" : "top";
    const toSide: Side = toColumn ? "right" : kind === "up" ? "bottom" : "top";
    return { edge, a, b, kind, toColumn, fromSide, toSide, fromFrac: 0.5, toFrac: 0.5, laneY: 0, bends: [] as Point[] };
  });
  const ports = new Map<string, { otherX: number; set: (frac: number) => void }[]>();
  const port = (key: string, otherX: number, set: (frac: number) => void) => ports.set(key, [...(ports.get(key) ?? []), { otherX, set }]);
  for (const r of routes) {
    port(`${r.edge.from}|${r.fromSide}`, r.b.x + r.b.width / 2, (f) => (r.fromFrac = f));
    // На правой стороне модуля в столбце порты — по высоте источника.
    port(`${r.edge.to}|${r.toSide}`, r.toSide === "right" ? r.a.y + r.a.height / 2 : r.a.x + r.a.width / 2, (f) => (r.toFrac = f));
  }
  for (const list of ports.values()) {
    // oxlint-disable-next-line unicorn/no-array-sort -- порядок портов нужен и дальше, на месте
    list.sort((p, q) => p.otherX - q.otherX).forEach((p, i) => p.set((i + 1) / (list.length + 1)));
  }
  const lanes = new Map<string, { r: (typeof routes)[number]; left: number; right: number; x1: number; x2: number }[]>();
  const corridor = (columnRight ?? 0) + COLUMN_GAP / 2;
  for (const r of routes) {
    const x1 = r.a.x + r.a.width * r.fromFrac;
    const x2 = r.toColumn ? corridor : r.b.x + r.b.width * r.toFrac;
    // Горизонтальный участок — в зазоре под (над) строкой того предка источника, что стоит рядом с предком цели:
    // внутри своей рамки стрелка только спускается.
    const outer = outermost(r.edge.from, r.edge.to);
    const level = r.kind === "down" ? outer.y + outer.height : outer.y;
    const key = `${r.kind}|${Math.round(level)}`;
    lanes.set(key, [...(lanes.get(key) ?? []), { r, left: Math.min(x1, x2), right: Math.max(x1, x2), x1, x2 }]);
  }
  for (const [key, list] of lanes) {
    const [kind, level] = [key.split("|")[0], Number(key.split("|")[1])];
    const ends: number[] = []; // правый край занятого на каждой дорожке
    // oxlint-disable-next-line unicorn/no-array-sort -- дорожки ниже берутся по тому же порядку list
    const tracks = list.sort((p, q) => p.left - q.left).map((lane) => {
      let track = ends.findIndex((right) => right < lane.left - TRACK_STEP);
      if (track === -1) track = ends.push(0) - 1;
      ends[track] = lane.right;
      return track;
    });
    // Дорожки умещаются в зазор между строками: много — шаг меньше, но не меньше 4.
    const room = GAP * ROW_GAP_FACTOR - STUB - TRACK_STEP;
    const step = Math.max(4, Math.min(TRACK_STEP, room / ends.length));
    for (const [i, lane] of list.entries()) {
      const offset = STUB + step / 2 + tracks[i]! * step;
      const y = kind === "down" ? level + offset : level - offset;
      lane.r.laneY = y;
      lane.r.bends = Math.abs(lane.x1 - lane.x2) < 1 ? [] : [{ x: lane.x1, y }, { x: lane.x2, y }];
    }
  }
  // Коридор к столбцу: у каждой стрелки своя вертикальная дорожка; перекрывающиеся по y — на разных.
  const toColumn = routes
    .filter((r) => r.toColumn)
    .map((r) => {
      const y2 = r.b.y + r.b.height * r.toFrac;
      return { r, top: Math.min(r.laneY, y2), bottom: Math.max(r.laneY, y2), y2 };
    });
  const bottoms: number[] = [];
  const columnTracks = toColumn
    // oxlint-disable-next-line unicorn/no-array-sort -- toColumn ниже идёт в том же порядке
    .sort((p, q) => p.top - q.top)
    .map((lane) => {
      let track = bottoms.findIndex((bottom) => bottom < lane.top - TRACK_STEP);
      if (track === -1) track = bottoms.push(0) - 1;
      bottoms[track] = lane.bottom;
      return track;
    });
  const columnStep = Math.max(4, Math.min(TRACK_STEP, (COLUMN_GAP - 2 * STUB) / Math.max(1, bottoms.length)));
  for (const [i, lane] of toColumn.entries()) {
    const x = (columnRight ?? 0) + COLUMN_GAP - STUB - columnStep / 2 - columnTracks[i]! * columnStep;
    const x1 = lane.r.a.x + lane.r.a.width * lane.r.fromFrac;
    lane.r.bends = [{ x: x1, y: lane.r.laneY }, { x, y: lane.r.laneY }, { x, y: lane.y2 }];
  }
  const routeOf = new Map(routes.map((r) => [r.edge, r]));
  const anchors = (edge: Graph["edges"][number]) => {
    const r = routeOf.get(edge)!;
    return { style: { route: "orthogonal", fromAnchor: anchorAt(r.fromSide, r.fromFrac), toAnchor: anchorAt(r.toSide, r.toFrac) }, bends: r.bends };
  };

  const file = (path: string) => join(projectRoot!, path);
  const relations = graph.edges.map((edge): ViewRelation => {
    const violations = edge.imports.filter((i) => i.violations.length);
    return {
      id: `${edge.from}→${edge.to}`,
      from: edge.from,
      to: edge.to,
      ...(violations.length ? { label: `✗ ${violations.length}` } : {}),
      link: file(edge.imports[0]!.from),
      count: edge.imports.length,
      relations: edge.imports.map((i) => ({
        label: i.violations.length
          ? `✗ ${short(i.from, edge.from)} → ${short(i.to, edge.to)}: ${i.violations.join("; ")}`
          : `${short(i.from, edge.from)} → ${short(i.to, edge.to)}`,
        link: file(i.from),
      })),
      color: violations.length ? COLORS.violation.color : "#888888",
      line: "solid",
      ...(anchors(edge) as Pick<ViewRelation, "style" | "bends">),
    };
  });

  return { view, nodes, relations, shapes: [], palette: { objects: [], relations: [] }, canPlaceObjects: false, canPlaceRelations: false };
}

// Путь файла от его узла: `compose/notes-page.tsx` вместо полного пути.
function short(path: string, node: string) {
  const parent = node.includes("/") ? node.slice(0, node.lastIndexOf("/") + 1) : "";
  return path.startsWith(parent) ? path.slice(parent.length) : path;
}
