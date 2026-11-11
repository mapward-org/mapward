import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  ConnectionMode,
  BaseEdge,
  type Edge,
  type EdgeChange,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  MarkerType,
  type Node,
  NodeResizer,
  NodeToolbar,
  type ResizeParams,
  type NodeChange,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useInternalNode,
  useReactFlow,
  useViewport,
  type Viewport,
} from "@xyflow/react";
// Стили холста едут вместе с компонентом: сборщик метрики кладёт css импортов рядом с tailwind.
import "@xyflow/react/dist/style.css";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { MapOp } from "../model/ops.ts";
import type {
  ArrowStyle,
  LineEnd,
  LinePattern,
  ObjectsMap,
  Point,
  Side,
  ViewNode,
  ViewRelation,
  ViewShape,
} from "../model/types.ts";
import { facing, layout, ROOM, SIMPLE, type NodeBox } from "./layout.ts";
import { cardClasses, type CardItem } from "./ports.ts";
import { draws, type Deletable, type Popover, type Tool } from "./tools.ts";
import { dropOp, dropTarget, type Rect } from "./drop.ts";
import { clipText, freeCopyId, pasteOps, readClip, topsOf } from "./copy.ts";
import { DRAFT_ID, drawnBox, lineEnd, type Draft } from "./edit.ts";
import {
  curve,
  draw,
  handles,
  orthogonal,
  routePath,
  sideMiddle,
  sideOf,
  type Route,
} from "./route.ts";
import { center as middle, endPoint, snapToFrame, type Anchor, type Frame } from "./anchors.ts";

/**
 * Связка вьюхи карты с `@xyflow/react`: у холста своё состояние узлов, и библиотека ведёт его
 * сама. Всё, что знает карта, приходит сюда пропсами и уходит обратно колбэками — операциями
 * правки (решение 0044).
 */

/**
 * Подчёркивание узла под ctrl — ссылка, которая откроется табом (решение 0026). Строкой целиком,
 * а не склейкой: tailwind находит классы по тексту исходника.
 */
const TAB_ONLY = "in-data-[tab-mod]:hover:underline in-data-[tab-mod]:hover:cursor-pointer";

type Handlers = {
  /** Подпись поправлена на месте; пустая или та же — правки нет. */
  commit: (id: string, text: string) => void;
  cancel: () => void;
  preview: (id: string) => void;
  /** Фигуру потянули за ручку: новые угол и размер. */
  resize: (id: string, box: ResizeParams) => void;
  /**
   * Узел объекта потянули за ручку: новый размер и, если тянули за левый или верхний край, место.
   * С `scale` — это ручка масштаба: содержимое растёт вместе с узлом.
   */
  resizeNode: (id: string, box: ResizeParams, scale?: number) => void;
  /** Открыть ссылку узла: раздел доки у рамки. */
  open: (link: string, line?: number) => void;
};

type ObjectData = {
  node: ViewNode;
  renaming: boolean;
  connecting: boolean;
  handlers: Handlers;
  content?: ReactNode;
};

type NoteData = { shape: ViewShape; renaming: boolean; handlers: Handlers };

const frame = "var(--mw-panel-border, #8884)";

/** Точки связей видны, только когда выбрана стрелка: иначе они мешают тащить узел. */
function Ends(props: { connecting: boolean }) {
  const style = props.connecting
    ? { width: 8, height: 8, background: "var(--mw-focus-border, #3794ff)" }
    : { opacity: 0 };
  // Связь тянется с любой стороны: холст в свободном режиме, любая точка — и начало, и конец.
  // Сторона точки, за которую тянули, и точки, на которую отпустили, закрепляет концы стрелки.
  return (
    <>
      {SIDES.map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={side}
          style={style}
          isConnectable={props.connecting}
        />
      ))}
    </>
  );
}

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

/** Точка связи узла и есть его сторона: `id` у неё — имя стороны. */
const sideOfHandle = (handle: string | null | undefined): Side | undefined =>
  (["top", "right", "bottom", "left"] as const).find((side) => side === handle);

/**
 * Фокус в поле подписи, как только его видно. `autoFocus` не годится: новый узел холст держит
 * скрытым, пока не измерит, и скрытое поле фокус не берёт — брошенную карточку приходилось
 * кликать ещё раз. Поэтому попытка повторяется по кадрам, пока фокус не встанет.
 */
function focusWhenShown(field: HTMLTextAreaElement | null): void {
  if (!field) return;
  let frames = 30;
  const attempt = () => {
    if (!field.isConnected || document.activeElement === field) return;
    field.focus();
    if (document.activeElement === field) {
      field.select();
      return;
    }
    if (--frames > 0) requestAnimationFrame(attempt);
  };
  attempt();
}

/**
 * Подпись, которую правят на месте: поле без состояния React, значение берётся на Enter, а
 * Shift+Enter переносит строку — подпись бывает в несколько строк. Выравнивание и шрифт — от
 * подписи: поле ввода по умолчанию прижимает текст влево, и подпись на время правки прыгала бы.
 */
function Label(props: {
  text: string;
  renaming: boolean;
  id: string;
  handlers: Pick<Handlers, "commit" | "cancel">;
}) {
  if (!props.renaming) {
    return <span className="block whitespace-pre-wrap break-words">{props.text}</span>;
  }
  const done = (value: string) => props.handlers.commit(props.id, value);
  return (
    <textarea
      className="nodrag nowheel block w-full resize-none bg-transparent text-inherit outline-none"
      style={{
        textAlign: "inherit",
        font: "inherit",
        letterSpacing: "inherit",
        fieldSizing: "content",
      }}
      rows={1}
      ref={focusWhenShown}
      defaultValue={props.text}
      onBlur={(event) => done(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          done(event.currentTarget.value);
        }
        if (event.key === "Escape") props.handlers.cancel();
      }}
    />
  );
}

const SHAPES: Record<ViewNode["shape"], CSSProperties> = {
  rect: { borderRadius: 2 },
  round: { borderRadius: 12 },
  ellipse: { borderRadius: "50%" },
  diamond: { clipPath: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)", padding: "6px 24px" },
  note: { borderRadius: 2, boxShadow: "2px 2px 0 rgba(0,0,0,.25)" },
};

/**
 * Содержимое в масштабе: раскладывается в узле, уменьшенном на масштаб, и растягивается
 * transform-ом обратно — узел больше, и всё в нём крупнее, а не просто больше места.
 */
function Scaled(props: {
  scale: number;
  fill?: boolean;
  /** Подмена токенов редактора для содержимого — цвет прототипа у полного превью. */
  tokens?: CSSProperties | undefined;
  children: ReactNode;
}) {
  const share = `${100 / props.scale}%`;
  return (
    <div
      className={`h-full w-full ${props.fill ? "[&>[data-card-frame]]:h-full [&>[data-card-frame]]:max-h-none" : ""}`}
      style={{
        ...props.tokens,
        ...(props.scale === 1
          ? {}
          : {
              width: share,
              height: share,
              transform: `scale(${props.scale})`,
              transformOrigin: "0 0",
            }),
      }}
    >
      {props.children}
    </div>
  );
}

/**
 * Ручка масштаба ⤡ у правого нижнего угла выделенного узла, вынесенная наружу по диагонали: на
 * самом углу стоит ручка растяжения, и они не должны перекрываться. Тянешь — узел и его
 * содержимое растут вместе, пропорционально. Отпускание — одна правка размера с масштабом.
 */
function ScaleHandle(props: {
  id: string;
  scale: number;
  onLive: (scale: number | undefined) => void;
  onDone: (box: ResizeParams, scale: number) => void;
}) {
  const flow = useReactFlow();
  const begin = (event: ReactPointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    const internal = flow.getInternalNode(props.id);
    const width = internal?.measured.width ?? 0;
    const height = internal?.measured.height ?? 0;
    const origin = internal?.position ?? { x: 0, y: 0 };
    if (!width || !height) return;
    const startX = event.clientX;
    let factor = 1;
    const move = (next: PointerEvent) => {
      const zoom = flow.getZoom();
      factor = Math.max(0.25, (width + (next.clientX - startX) / zoom) / width);
      flow.updateNode(props.id, (node) => ({
        style: { ...node.style, width: width * factor, height: height * factor },
      }));
      props.onLive(props.scale * factor);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      props.onLive(undefined);
      const box = { x: origin.x, y: origin.y, width: width * factor, height: height * factor };
      props.onDone(box, Number((props.scale * factor).toFixed(3)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <button
      type="button"
      title="Масштаб: тяни — узел и его содержимое растут вместе"
      className="nodrag nopan absolute -right-8 -bottom-8 z-10 h-4 w-4 cursor-nwse-resize rounded-sm border text-[9px] leading-none"
      style={{
        background: "var(--mw-editor-background)",
        color: "var(--mw-focus-border, #3794ff)",
      }}
      onPointerDown={begin}
    >
      ⤡
    </button>
  );
}

/** Рамка узла: ссылка — пунктиром, копия — точками, чтобы отличалась от оригинала. */
const BORDER: Record<ViewNode["kind"], string> = { object: "solid", ref: "dashed", copy: "dotted" };

/** Простая карточка — фигура нужной формы и цвета с подписью. Ссылка обведена пунктиром. */
function SimpleNode(props: NodeProps<Node<ObjectData>>) {
  const { node, handlers } = props.data;
  const [live, setLive] = useState<number | undefined>(undefined);
  const scale = live ?? node.size?.scale ?? 1;
  return (
    <div
      className="relative h-full w-full"
      title={node.hint}
      style={{
        ...SHAPES[node.shape],
        background: node.color ?? "var(--mw-editor-background)",
        color: "var(--mw-foreground)",
        border: `1px ${BORDER[node.kind]} ${
          props.selected ? "var(--mw-focus-border, #3794ff)" : frame
        }`,
        outline: props.selected ? "1px solid var(--mw-focus-border, #3794ff)" : "none",
      }}
    >
      <NodeResizer
        isVisible={props.selected}
        minWidth={40}
        minHeight={24}
        color="var(--mw-focus-border, #3794ff)"
        onResizeEnd={(_, box) => handlers.resizeNode(node.id, box)}
      />
      <Ends connecting={props.data.connecting} />
      <Scaled scale={scale}>
        <div
          className="flex h-full w-full items-center gap-1 px-2 text-[11px]"
          style={node.textColor ? { color: node.textColor } : {}}
        >
          {node.kind === "ref" && <span title="Ссылка на чужой объект">↗</span>}
          {node.kind === "copy" && <span title="Копия: тот же объект ещё раз на холсте">⧉</span>}
          <div
            className={`min-w-0 flex-1 ${TAB_ONLY}`}
            style={{ textAlign: node.align ?? "center" }}
          >
            <Label
              text={node.label}
              renaming={props.data.renaming}
              id={node.id}
              handlers={handlers}
            />
          </div>
        </div>
      </Scaled>
      {props.selected && (
        <ScaleHandle
          id={node.id}
          scale={node.size?.scale ?? 1}
          onLive={setLive}
          onDone={(box, next) => handlers.resizeNode(node.id, box, next)}
        />
      )}
    </div>
  );
}

/**
 * Цвет прототипа для полного превью. Карточку рисует своя фича на токенах редактора, поэтому
 * цвет приходит подменой токенов: фон — цвет узла, текст — тот же читаемый цвет, что у простой
 * карточки. Подмена действует на всё внутри, и метрики в теле читаются на том же фоне.
 */
function tinted(node: ViewNode): CSSProperties | undefined {
  if (!node.color) return undefined;
  return {
    "--mw-editor-background": node.color,
    ...(node.textColor
      ? { "--mw-foreground": node.textColor, "--mw-descriptionForeground": node.textColor }
      : {}),
  } as CSSProperties;
}

/** Полное превью — карточка объекта; её рисует своя фича, сюда она приходит готовой. */
function CardNode(props: NodeProps<Node<ObjectData>>) {
  const { node, handlers } = props.data;
  const [live, setLive] = useState<number | undefined>(undefined);
  const scale = live ?? node.size?.scale ?? 1;
  return (
    <div
      className="relative h-full"
      style={
        props.selected
          ? { outline: "2px solid var(--mw-focus-border, #3794ff)", outlineOffset: 1 }
          : node.kind === "object"
            ? {}
            : { outline: `1px ${BORDER[node.kind]} ${frame}` }
      }
    >
      <NodeResizer
        isVisible={props.selected}
        minWidth={160}
        minHeight={60}
        color="var(--mw-focus-border, #3794ff)"
        onResizeEnd={(_, box) => handlers.resizeNode(node.id, box)}
      />
      <Ends connecting={props.data.connecting} />
      {/* Растянутое руками превью заполняет узел целиком: область метрик тянется и прокручивается. */}
      <Scaled scale={scale} fill={node.size !== undefined} tokens={tinted(node)}>
        {props.data.content}
      </Scaled>
      {props.selected && (
        <ScaleHandle
          id={node.id}
          scale={node.size?.scale ?? 1}
          onLive={setLive}
          onDone={(box, next) => handlers.resizeNode(node.id, box, next)}
        />
      )}
    </div>
  );
}

/**
 * Группа — фрейм, как в Miro: рамка с заливкой цвета прототипа, название — над рамкой. Пустое
 * место фрейма — поверхность: по нему двигают холст и рисуют, а сам фрейм тащат, когда его
 * выбрали кликом. Двойной клик по названию — правка имени, «⋯» — превью группы. Не сворачивается:
 * группой объект делает конфиг вьюхи. Растягивается ручками, и жильцы при этом стоят на месте.
 */
function GroupNode(props: NodeProps<Node<ObjectData>>) {
  const { node, handlers } = props.data;
  const accent = props.selected ? "var(--mw-focus-border, #3794ff)" : frame;
  return (
    <div
      className="relative h-full w-full rounded-sm text-[11px]"
      title={node.hint}
      style={{
        border: `1px ${BORDER[node.kind]} ${accent}`,
        background: node.color ?? "transparent",
        color: "var(--mw-foreground)",
      }}
    >
      <NodeResizer
        isVisible={props.selected}
        minWidth={120}
        minHeight={60}
        color="var(--mw-focus-border, #3794ff)"
        onResizeEnd={(_, box) => handlers.resizeNode(node.id, box)}
      />
      <Ends connecting={props.data.connecting} />
      <div
        className="absolute bottom-full left-0 mb-1 flex max-w-full items-center gap-1 whitespace-nowrap"
        style={{ color: props.selected ? accent : "var(--mw-foreground)" }}
      >
        <div className="min-w-0 truncate font-semibold opacity-80">
          <Label
            text={node.label}
            renaming={props.data.renaming}
            id={node.id}
            handlers={handlers}
          />
        </div>
        {node.doc && (
          <button
            type="button"
            title={`Раздел доки: ${node.doc.label}`}
            className="nodrag nopan rounded px-1 underline opacity-70 hover:opacity-100"
            style={{ color: "var(--mw-textLink-foreground)" }}
            onClick={(event) => {
              event.stopPropagation();
              handlers.open(node.doc!.link, node.doc!.line);
            }}
          >
            § {node.doc.label}
          </button>
        )}
        <button
          type="button"
          title="Превью группы"
          className="nodrag rounded px-1 opacity-60 hover:opacity-100"
          onClick={(event) => {
            event.stopPropagation();
            handlers.preview(node.id);
          }}
        >
          ⋯
        </button>
      </div>
    </div>
  );
}

const JUSTIFY = { left: "flex-start", center: "center", right: "flex-end" } as const;

/** Фигура — пометка на холсте, не объект: прямоугольник, круг или текст. */
function NoteNode(props: NodeProps<Node<NoteData>>) {
  const { shape, handlers } = props.data;
  const text = shape.kind === "text";
  const line = props.selected ? "var(--mw-focus-border, #3794ff)" : (shape.stroke ?? frame);
  return (
    <>
      <NodeResizer
        isVisible={props.selected}
        minWidth={24}
        minHeight={16}
        color="var(--mw-focus-border, #3794ff)"
        onResizeEnd={(_, box) => handlers.resize(shape.id, box)}
      />
      <Ends connecting={false} />
      {/* Ровняет и flex, и text-align: поле правки во всю ширину иначе прижало бы текст влево. */}
      <div
        className="flex h-full w-full items-center p-1"
        style={{
          justifyContent: JUSTIFY[shape.align ?? "center"],
          textAlign: shape.align ?? "center",
          border: text && !props.selected ? "none" : `1px ${text ? "dashed" : "solid"} ${line}`,
          borderRadius: shape.kind === "ellipse" ? "50%" : 2,
          background: shape.color ?? "transparent",
          color: shape.textColor ?? "var(--mw-foreground)",
          fontSize: shape.fontSize ?? 11,
        }}
      >
        <Label
          text={shape.text ?? ""}
          renaming={props.data.renaming}
          id={shape.id}
          handlers={handlers}
        />
      </div>
    </>
  );
}

/** Свободный конец линии — точка на холсте; её тащат, и конец переезжает. */
function AnchorNode(props: NodeProps<Node<{ line: string }>>) {
  return (
    <div
      className="h-2 w-2 rounded-full"
      style={{
        background: props.selected ? "var(--mw-focus-border, #3794ff)" : "var(--mw-foreground)",
        opacity: 0.6,
      }}
    >
      <Ends connecting={false} />
    </div>
  );
}

const NODE_TYPES = {
  simple: SimpleNode,
  card: CardNode,
  // Не «group»: под этим именем у библиотеки холста свой стиль узла — толстая рамка, поля и тень.
  frame: GroupNode,
  note: NoteNode,
  anchor: AnchorNode,
};

/** Id узла холста для того, к чему прицеплен конец линии: фигура живёт под своим префиксом. */
function endNode(map: ObjectsMap, end: LineEnd | undefined): string | undefined {
  if (!end || !("node" in end)) return undefined;
  if (map.shapes.some((shape) => shape.id === end.node)) return `shape:${end.node}`;
  return map.nodes.some((node) => node.id === end.node) ? end.node : undefined;
}

const anchorId = (line: string, side: "from" | "to") => `anchor:${line}:${side}`;

/** Префикс двойника: он держит место оригинала, пока копию тянут с Alt. */
const GHOST = "ghost:";

const css = (size: CardItem["width"]) => (typeof size === "number" ? `${size}px` : size);

type Build = {
  map: ObjectsMap;
  renaming: string | undefined;
  connecting: boolean;
  handlers: Handlers;
  renderCard: (item: CardItem) => ReactNode;
};

/**
 * Фрейм — поверхность, как в Miro: невыбранный не тащится, и по его пустому месту двигают холст
 * и рисуют. Двигается он, только когда его сперва выбрали кликом. Библиотека холста не даёт
 * двигать вид по узлу, который можно тащить, поэтому «тащится» снимается с невыбранного фрейма.
 */
function grip(nodes: Node[]): Node[] {
  return nodes.map((node) => {
    if (node.type !== "frame" || node.id.startsWith(GHOST)) return node;
    const draggable = node.selected === true;
    return node.draggable === draggable ? node : { ...node, draggable };
  });
}

function build(params: Build): { nodes: Node[]; boxes: NodeBox[] } {
  const boxes = layout(params.map);
  const byId = new Map(params.map.nodes.map((node) => [node.id, node]));
  const nodes: Node[] = boxes.map((box) => {
    const node = byId.get(box.id) as ViewNode;
    const data: ObjectData = {
      node,
      // Черновик брошенной карточки сразу с полем подписи: Enter создаёт, Esc убирает.
      renaming: params.renaming === node.id || node.id === DRAFT_ID,
      connecting: params.connecting,
      handlers: params.handlers,
    };
    const common = {
      id: node.id,
      position: box.position,
      ...(box.parent === undefined ? {} : { parentId: box.parent }),
    };
    if (node.expanded) {
      return {
        ...common,
        type: "frame",
        data,
        style: { width: box.width, height: box.height },
      };
    }
    if (node.view === "preview") {
      // Размер, растянутый руками, перекрывает ширину и потолок из стиля вьюхи.
      const width = node.size?.width ?? node.width;
      const height = node.size?.height ?? node.maxHeight;
      // Растянутая карточка занимает весь узел, а не свою высоту: размер задаёт узел.
      const item: CardItem = {
        object: node.object,
        ...(node.group === undefined ? {} : { group: node.group }),
        ...(node.size ? { width: "100%" } : width === undefined ? {} : { width }),
        ...(node.size || height === undefined ? {} : { maxHeight: height }),
      };
      return {
        ...common,
        type: "card",
        dragHandle: `.${cardClasses.dragHandle}`,
        data: { ...data, content: params.renderCard(item) },
        style: {
          width: css(width) ?? `${box.width}px`,
          ...(node.size ? { height: node.size.height } : {}),
        },
      };
    }
    return { ...common, type: "simple", data, style: { width: box.width, height: box.height } };
  });

  const frames = new Set(params.map.nodes.filter((node) => node.expanded).map((node) => node.id));
  for (const shape of params.map.shapes) {
    if (shape.kind === "line") {
      // Свободный конец — точка-узел, за которую его тащат; прицепленный едет за своим узлом.
      for (const side of ["from", "to"] as const) {
        const end = shape[side];
        if (!end || "node" in end) continue;
        nodes.push({
          id: anchorId(shape.id, side),
          type: "anchor",
          position: { x: end.x, y: end.y },
          data: { line: shape.id },
          style: { width: 8, height: 8 },
        });
      }
      continue;
    }
    // Пометка на группе лежит в ней, как жилец, и ездит с ней; группы, которой на вьюхе нет,
    // ей не на чем стоять.
    const parent = shape.parent;
    if (parent !== undefined && !frames.has(parent)) continue;
    nodes.push({
      id: `shape:${shape.id}`,
      type: "note",
      position: { x: shape.x, y: shape.y },
      ...(parent === undefined ? {} : { parentId: parent }),
      data: { shape, renaming: params.renaming === shape.id, handlers: params.handlers },
      style: { width: shape.width ?? 160, height: shape.height ?? 80 },
      zIndex: -1,
    });
  }
  return { nodes: grip(nodes), boxes };
}

const MARK = { type: MarkerType.ArrowClosed };

/** Конец линии как узел холста: прицепленный — его узел, свободный — точка; нет — `undefined`. */
function lineSide(map: ObjectsMap, line: string, end: LineEnd | undefined, side: "from" | "to") {
  if (!end) return undefined;
  return "node" in end ? endNode(map, end) : anchorId(line, side);
}

function lineEdges(map: ObjectsMap, edit: EdgeEdit): Edge[] {
  const out: Edge[] = [];
  for (const shape of map.shapes) {
    if (shape.kind !== "line") continue;
    const source = lineSide(map, shape.id, shape.from, "from");
    const target = lineSide(map, shape.id, shape.to, "to");
    // Конец прицеплен к узлу, которого на холсте больше нет, — линии не к чему идти.
    if (!source || !target) continue;
    const arrow = shape.arrow ?? "end";
    const color = shape.stroke ?? "var(--mw-foreground)";
    const head = { ...MARK, color };
    out.push({
      id: `line:${shape.id}`,
      source,
      target,
      type: "line",
      ...(shape.text ? { label: shape.text } : {}),
      ...(arrow === "none" ? {} : { markerEnd: head }),
      ...(arrow === "both" ? { markerStart: head } : {}),
      data: {
        route: shape.route ?? "straight",
        textColor: shape.textColor,
        fontSize: shape.fontSize,
        shape: shape.id,
        edit,
      },
      style: { stroke: color, strokeWidth: shape.strokeWidth ?? 1.5 },
    });
  }
  return out;
}

/**
 * Правка подписей стрелок и линий: какая подпись сейчас правится, чем её сохранить и как начать
 * правку двойным кликом по тексту.
 */
type EdgeEdit = Pick<Handlers, "commit" | "cancel"> & {
  renaming: string | undefined;
  start: (id: string) => void;
};

/**
 * Подпись стрелки — текст в разрыве линии, как в Miro: под ним фон холста, линия обрывается у
 * текста и продолжается за ним. Рамки и плашки нет. С `edit` подпись правится: двойной клик по
 * тексту — поле на месте подписи, Enter сохраняет.
 */
function EdgeText(props: {
  at: Point;
  text: string;
  color?: string | undefined;
  size?: number | undefined;
  edit?: { id: string; renaming: boolean; data: EdgeEdit } | undefined;
}) {
  const edit = props.edit;
  return (
    <div
      className={`nodrag nopan text-center ${edit?.renaming ? "min-w-16" : "whitespace-nowrap"}`}
      title={edit && !edit.renaming ? "Двойной клик — править подпись" : undefined}
      style={{
        ...placed(props.at),
        pointerEvents: edit ? "all" : "none",
        cursor: edit ? "text" : undefined,
        color: props.color ?? "var(--mw-foreground)",
        fontSize: props.size ?? 10,
        lineHeight: 1.25,
        padding: "1px 4px",
        background: "var(--mw-editor-background)",
      }}
      onDoubleClick={(event) => {
        if (!edit) return;
        event.stopPropagation();
        edit.data.start(edit.id);
      }}
    >
      {edit ? (
        <Label text={props.text} renaming={edit.renaming} id={edit.id} handlers={edit.data} />
      ) : (
        props.text
      )}
    </div>
  );
}

/** Узор линии стрелки: у прототипов связей он свой, чтобы стрелки различались на глаз. */
const DASH: Record<LinePattern, string | undefined> = {
  solid: undefined,
  dashed: "8 5",
  dotted: "1.5 4",
};

type BentData = {
  relation: ViewRelation;
  edit: EdgeEdit;
  onBends: (id: string, bends: Point[]) => void;
  /** Стиль стрелки поверх прежнего — так переносят и отпускают концы. */
  onStyle: (id: string, patch: Partial<ArrowStyle>) => void;
};

/** Рамка узла на холсте целиком — из того, как его измерила библиотека. */
function frameOf(node: ReturnType<typeof useInternalNode>): Frame | undefined {
  if (!node) return undefined;
  const at = node.internals.positionAbsolute;
  return {
    x: at.x,
    y: at.y,
    width: node.measured.width ?? 0,
    height: node.measured.height ?? 0,
  };
}

/**
 * Конец пути с прямыми углами: закреплённый — в своей точке рамки, плавающий — посередине
 * стороны, обращённой к соседней точке пути. Из середины стороны стрелка выходит ровно.
 */
function squareEnd(box: Frame, anchor: Anchor | undefined, toward: Point): Point {
  if (anchor) return endPoint(box, anchor, toward);
  return sideMiddle(box, facing(box, toward));
}

const placed = (point: Point): CSSProperties => ({
  position: "absolute",
  transform: `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)`,
  pointerEvents: "all",
});

/**
 * Связь с изломами: путь идёт отрезками через точки излома. У выделенной стрелки видны точки и
 * середины отрезков: середину тянут — появляется новая точка, точку тянут — она едет, двойной
 * клик по точке её убирает. Отпускание — одна операция «изломы стрелки».
 */
function BentEdge(props: EdgeProps<Edge<BentData>>) {
  const flow = useReactFlow();
  const [drag, setDrag] = useState<Point[] | undefined>(undefined);
  const [pull, setPull] = useState<{ side: "from" | "to"; point: Point } | undefined>(undefined);
  const relation = props.data?.relation;
  const bends = drag ?? relation?.bends ?? [];
  const style = relation?.style;
  // Концы — по рамкам узлов: плавающие смотрят на соседнюю точку пути, закреплённые — в свою долю.
  const sourceFrame = frameOf(useInternalNode(props.source));
  const targetFrame = frameOf(useInternalNode(props.target));
  const fallbackFrom = { x: props.sourceX, y: props.sourceY };
  const fallbackTo = { x: props.targetX, y: props.targetY };
  const towardTo = bends[0] ?? (targetFrame ? middle(targetFrame) : fallbackTo);
  const towardFrom = bends.at(-1) ?? (sourceFrame ? middle(sourceFrame) : fallbackFrom);
  const square = style?.route === "orthogonal";
  const from =
    pull?.side === "from"
      ? pull.point
      : sourceFrame
        ? square
          ? squareEnd(sourceFrame, style?.fromAnchor, towardTo)
          : endPoint(sourceFrame, style?.fromAnchor, towardTo)
        : fallbackFrom;
  const to =
    pull?.side === "to"
      ? pull.point
      : targetFrame
        ? square
          ? squareEnd(targetFrame, style?.toAnchor, towardFrom)
          : endPoint(targetFrame, style?.toAnchor, towardFrom)
        : fallbackTo;
  const points = [from, ...bends, to];
  // Прямые углы выходят из стороны узла перпендикулярно ей и огибают свои узлы.
  const vertices = square
    ? orthogonal(
        { point: from, box: sourceFrame, side: sourceFrame && sideOf(sourceFrame, from) },
        { point: to, box: targetFrame, side: targetFrame && sideOf(targetFrame, to) },
        bends,
      )
    : points;

  /** Конец тянут по рамке своего узла; отпускание закрепляет его там. */
  const pullEnd = (event: ReactPointerEvent, side: "from" | "to") => {
    const own = side === "from" ? sourceFrame : targetFrame;
    if (!own) return;
    const box = own;
    event.stopPropagation();
    event.preventDefault();
    let anchor = snapToFrame(
      box,
      flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
    );
    const move = (next: PointerEvent) => {
      anchor = snapToFrame(box, flow.screenToFlowPosition({ x: next.clientX, y: next.clientY }));
      setPull({
        side,
        point: { x: box.x + box.width * anchor.x, y: box.y + box.height * anchor.y },
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      props.data?.onStyle(
        props.id,
        side === "from" ? { fromAnchor: anchor } : { toAnchor: anchor },
      );
      setPull(undefined);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // Скруглённая — кривая из сторон, на которых стоят концы.
  const bent =
    style?.route === "rounded"
      ? curve(
          { point: from, side: sourceFrame && sideOf(sourceFrame, from) },
          { point: to, side: targetFrame && sideOf(targetFrame, to) },
          bends,
        )
      : undefined;
  const path = bent?.path ?? (square ? draw(vertices, false) : routePath(points, style?.route));
  // Ручка «создать излом» — на трети отрезка, подпись — на середине: друг друга не закрывают.
  const inserts = bent?.inserts ?? handles(points).inserts;
  const label = bent ? bent.label : handles(vertices).label;
  // Подпись склеенной стрелки — число её связей, а не имя: такую не правят.
  const editable = relation?.count === 1 && relation.link !== undefined;
  const renaming = editable && props.data?.edit.renaming === props.id;

  const start = (event: ReactPointerEvent, index: number, insert: boolean) => {
    event.stopPropagation();
    event.preventDefault();
    const first = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    let current = insert
      ? [...bends.slice(0, index), first, ...bends.slice(index)]
      : bends.map((bend) => ({ ...bend }));
    const move = (next: PointerEvent) => {
      const point = flow.screenToFlowPosition({ x: next.clientX, y: next.clientY });
      current = current.map((bend, i) => (i === index ? point : bend));
      setDrag(current);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      props.data?.onBends(props.id, current);
      setDrag(undefined);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    setDrag(current);
  };

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        {...(props.markerEnd === undefined ? {} : { markerEnd: props.markerEnd })}
        style={{
          ...props.style,
          ...(props.selected ? { stroke: "var(--mw-focus-border, #3794ff)", opacity: 1 } : {}),
        }}
      />
      <EdgeLabelRenderer>
        {(props.label !== undefined || renaming) && label && (
          <EdgeText
            at={label}
            text={typeof props.label === "string" ? props.label : ""}
            color={style?.textColor}
            size={style?.fontSize}
            edit={
              editable && props.data ? { id: props.id, renaming, data: props.data.edit } : undefined
            }
          />
        )}
        {props.selected &&
          (["from", "to"] as const).map((side) => (
            <div
              key={side}
              title="Тяни — конец встанет в эту точку рамки; двойной клик — снова плавающий"
              className="nodrag nopan h-3 w-3 cursor-grab rounded-full border-2"
              style={{
                ...placed(side === "from" ? from : to),
                background: "var(--mw-editor-background)",
                borderColor: "var(--mw-focus-border, #3794ff)",
              }}
              onPointerDown={(event) => pullEnd(event, side)}
              onDoubleClick={() =>
                props.data?.onStyle(
                  props.id,
                  side === "from" ? { fromAnchor: undefined } : { toAnchor: undefined },
                )
              }
            />
          ))}
        {props.selected &&
          bends.map((bend, i) => (
            <div
              key={`b${i}`}
              title="Тяни — точка едет; двойной клик — убрать"
              className="nodrag nopan h-2.5 w-2.5 cursor-move rounded-full border"
              style={{ ...placed(bend), background: "var(--mw-focus-border, #3794ff)" }}
              onPointerDown={(event) => start(event, i, false)}
              onDoubleClick={() =>
                props.data?.onBends(
                  props.id,
                  bends.filter((_, k) => k !== i),
                )
              }
            />
          ))}
        {props.selected &&
          inserts.map((insert, i) => (
            <div
              key={`m${i}`}
              title="Тяни — стрелка изломится здесь"
              className="nodrag nopan h-2 w-2 cursor-crosshair border opacity-70"
              style={{ ...placed(insert), background: "var(--mw-editor-background)" }}
              onPointerDown={(event) => start(event, i, true)}
            />
          ))}
      </EdgeLabelRenderer>
    </>
  );
}

type LineData = {
  route: Route;
  textColor?: string | undefined;
  fontSize?: number | undefined;
  /** Фигура-линия: её подпись правится как текст фигуры. */
  shape: string;
  edit: EdgeEdit;
};

/** Линия-пометка: выделенная толще и цветом фокуса, на концах — точки. */
function LineEdge(props: EdgeProps<Edge<LineData>>) {
  const source = useInternalNode(props.source);
  const target = useInternalNode(props.target);
  const square = props.data?.route === "orthogonal";
  const round = props.data?.route === "rounded";
  // Свободный конец — точка-узел без рамки; прицепленный к узлу у прямых углов и у кривой выходит
  // из середины стороны, обращённой к другому концу, как у стрелки связи.
  const box = (node: typeof source) => (node && node.type !== "anchor" ? frameOf(node) : undefined);
  const sourceBox = square || round ? box(source) : undefined;
  const targetBox = square || round ? box(target) : undefined;
  const plainFrom = { x: props.sourceX, y: props.sourceY };
  const plainTo = { x: props.targetX, y: props.targetY };
  const fromSide = sourceBox && facing(sourceBox, targetBox ? middle(targetBox) : plainTo);
  const toSide = targetBox && facing(targetBox, sourceBox ? middle(sourceBox) : plainFrom);
  const ends = [
    sourceBox && fromSide ? sideMiddle(sourceBox, fromSide) : plainFrom,
    targetBox && toSide ? sideMiddle(targetBox, toSide) : plainTo,
  ];
  const vertices = square
    ? orthogonal(
        { point: ends[0] ?? plainFrom, box: sourceBox, side: fromSide },
        { point: ends[1] ?? plainTo, box: targetBox, side: toSide },
      )
    : ends;
  const bent = round
    ? curve(
        { point: ends[0] ?? plainFrom, side: fromSide },
        { point: ends[1] ?? plainTo, side: toSide },
      )
    : undefined;
  const path = bent?.path ?? (square ? draw(vertices, false) : routePath(ends));
  const label = bent ? bent.label : handles(vertices).label;
  const width = Number(props.style?.strokeWidth ?? 1.5);
  const data = props.data;
  const renaming = data !== undefined && data.edit.renaming === data.shape;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        {...(props.markerEnd === undefined ? {} : { markerEnd: props.markerEnd })}
        {...(props.markerStart === undefined ? {} : { markerStart: props.markerStart })}
        interactionWidth={16}
        style={{
          ...props.style,
          ...(props.selected
            ? { stroke: "var(--mw-focus-border, #3794ff)", strokeWidth: width + 1.5 }
            : {}),
        }}
      />
      <EdgeLabelRenderer>
        {(props.label !== undefined || renaming) && label && (
          <EdgeText
            at={label}
            text={typeof props.label === "string" ? props.label : ""}
            color={data?.textColor}
            size={data?.fontSize}
            edit={data ? { id: data.shape, renaming, data: data.edit } : undefined}
          />
        )}
        {props.selected &&
          ends.map((end, i) => (
            <div
              key={i}
              className="nodrag nopan h-2.5 w-2.5 rounded-full border"
              style={{
                ...placed(end),
                pointerEvents: "none",
                background: "var(--mw-focus-border, #3794ff)",
              }}
            />
          ))}
      </EdgeLabelRenderer>
    </>
  );
}

const EDGE_TYPES = { bent: BentEdge, line: LineEdge };

/** Направление связи видно издалека: крупный закрытый наконечник цвета стрелки. */
const HEAD = { type: MarkerType.ArrowClosed, width: 18, height: 18, color: "var(--mw-foreground)" };

function edges(
  map: ObjectsMap,
  onBends: BentData["onBends"],
  onStyle: BentData["onStyle"],
  edit: EdgeEdit,
): Edge[] {
  return [
    ...map.relations.map((relation): Edge => {
      // Цвет — сперва стиль стрелки на этой вьюхе, потом цвет прототипа связи.
      const color = relation.style?.stroke ?? relation.color ?? "var(--mw-foreground)";
      const dash = relation.line && DASH[relation.line];
      return {
        id: relation.id,
        type: "bent",
        source: relation.from,
        target: relation.to,
        ...(relation.label === undefined ? {} : { label: relation.label }),
        data: { relation, onBends, onStyle, edit },
        markerEnd: { ...HEAD, color },
        style: {
          stroke: color,
          strokeWidth: relation.style?.strokeWidth ?? (relation.count > 1 ? 2 : 1.5),
          opacity: 0.85,
          ...(dash ? { strokeDasharray: dash, strokeLinecap: "round" } : {}),
        },
      };
    }),
    ...lineEdges(map, edit),
  ];
}

/**
 * Меню у стрелки — у середины её пути, над ней. Слой подписей стрелок масштабируется вместе с
 * холстом, поэтому меню сжато обратно на масштаб: остаётся своего размера, как у узлов.
 */
function EdgePin(props: { at: Point; side: "top" | "right"; children: ReactNode }) {
  const { zoom } = useViewport();
  const shift =
    props.side === "top" ? "translate(-50%, calc(-100% - 12px))" : "translate(16px, -50%)";
  return (
    <EdgeLabelRenderer>
      <div
        className="nodrag nopan"
        style={{
          position: "absolute",
          transform: `translate(${props.at.x}px, ${props.at.y}px) scale(${1 / zoom}) ${shift}`,
          transformOrigin: "0 0",
          pointerEvents: "all",
          zIndex: 1000,
        }}
      >
        {props.children}
      </div>
    </EdgeLabelRenderer>
  );
}

/**
 * Слой рисования протяжкой — поверх холста, пока выбран инструмент фигуры, линии или фрейма:
 * нажал, протянул, отпустил. Пока тянешь — пунктирная рамка или линия; решение — на отпускание,
 * в экранных координатах, а в координаты холста их переводит холст.
 */
/** Экранная точка внутри слоя: от его левого верхнего угла. */
const local = (point: Point, box: DOMRect) => ({ x: point.x - box.left, y: point.y - box.top });

function DrawLayer(props: { line: boolean; onDrawn: (a: Point, b: Point) => void }) {
  const [drag, setDrag] = useState<{ a: Point; b: Point; box: DOMRect } | undefined>(undefined);
  return (
    <div
      className="nodrag nopan absolute inset-0 z-[5] cursor-crosshair"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const at = { x: event.clientX, y: event.clientY };
        setDrag({ a: at, b: at, box: event.currentTarget.getBoundingClientRect() });
      }}
      onPointerMove={(event) =>
        drag && setDrag({ ...drag, b: { x: event.clientX, y: event.clientY } })
      }
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        if (drag) props.onDrawn(drag.a, { x: event.clientX, y: event.clientY });
        setDrag(undefined);
      }}
    >
      {drag && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          {props.line ? (
            <line
              {...{ x1: local(drag.a, drag.box).x, y1: local(drag.a, drag.box).y }}
              {...{ x2: local(drag.b, drag.box).x, y2: local(drag.b, drag.box).y }}
              stroke="var(--mw-focus-border, #3794ff)"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          ) : (
            <rect
              x={Math.min(local(drag.a, drag.box).x, local(drag.b, drag.box).x)}
              y={Math.min(local(drag.a, drag.box).y, local(drag.b, drag.box).y)}
              width={Math.abs(drag.b.x - drag.a.x)}
              height={Math.abs(drag.b.y - drag.a.y)}
              fill="rgba(55,148,255,.06)"
              stroke="var(--mw-focus-border, #3794ff)"
              strokeDasharray="4 3"
            />
          )}
        </svg>
      )}
    </div>
  );
}

/** Подсказка у курсора: что сделает клик выбранным инструментом. */
function CursorHint(props: { at: Point; text: string }) {
  return (
    <div
      className="pointer-events-none absolute z-20 rounded-md border px-1.5 py-0.5 text-[10px] whitespace-nowrap"
      style={{
        left: props.at.x + 14,
        top: props.at.y + 14,
        background: "var(--mw-editor-background)",
        borderColor: "var(--mw-panel-border, #8884)",
        color: "var(--mw-foreground)",
      }}
    >
      {props.text}
    </div>
  );
}

/** Выделение живёт в холсте: пересобранные узлы и стрелки его не теряют. */
function keepSelected<T extends { id: string; selected?: boolean }>(built: T[], now: T[]): T[] {
  const chosen = new Set(now.filter((item) => item.selected).map((item) => item.id));
  return chosen.size === 0
    ? built
    : built.map((item) => (chosen.has(item.id) ? { ...item, selected: true } : item));
}

export type GraphProps = {
  map: ObjectsMap;
  /** Карта, которой принадлежит вьюха: копия вставляется только в свою карту. */
  mapPath: string;
  viewport?: Viewport | undefined;
  tool: Tool;
  renaming: string | undefined;
  onOpenTab?: ((link: string) => void) | undefined;
  /** Открыть файл или ссылку, не объект карты: раздел доки у рамки. */
  onOpenLink?: ((link: string, line?: number) => void) | undefined;
  onViewport: (viewport: Viewport) => void;
  /** Операция на отпускание узла; `false` — плагин отказал, и узел возвращается на место. */
  onEdit: (ops: MapOp[]) => Promise<boolean>;
  onPopover: (popover: Popover | undefined) => void;
  onRename: (id: string | undefined) => void;
  onDelete: (target: Deletable) => void;
  onSay: (message: string) => void;
  onToolDone: () => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Карточка брошена: черновик с полем подписи, операции ещё нет. */
  onPlace: (draft: Draft) => void;
  /** Enter в подписи черновика — имя; пустое — как Esc. */
  onDraft: (name: string) => void;
  onDraftCancel: () => void;
  /** Выделена одна фигура или линия — над ней панель стиля; иначе ничего. */
  onSelect: (chosen: { kind: "shape" | "arrow" | "object"; id: string } | undefined) => void;
  /** Esc на холсте: закрыть выпадашку, потом поповер. */
  onEscape: () => void;
  /** Подсказка у курсора, пока выбран инструмент, который ставит кликом. */
  hint?: string | undefined;
  /** Клик с инструментом «линия»: её начало или конец. */
  onLine: (end: LineEnd) => void;
  /** Линия протянута мышью: оба конца сразу. */
  onDrawLine: (from: LineEnd, to: LineEnd) => void;
  /** Фигура нарисована: стор оденет её в последний стиль её вида. */
  onDrawShape: (shape: ViewShape) => void;
  /** Связь проведена: стор создаст её в последнем стиле связей. */
  /** Стороны — за какую точку узла тянули и на какую отпустили: концы встанут туда. */
  onRelate: (
    from: string,
    to: string,
    prototype: string,
    sides: { from?: Side | undefined; to?: Side | undefined },
  ) => void;
  /**
   * Меню, пристёгнутые к узлам холста: контекстная панель стоит рядом с объектом и едет за
   * зумом и сдвигом. Что положить, решает compose; поповер с превью живёт в углу, не здесь.
   */
  pinned?:
    | {
        node?: string | undefined;
        edge?: string | undefined;
        side: "top" | "right";
        content: ReactNode;
      }[]
    | undefined;
  renderCard: (item: CardItem) => ReactNode;
};

/** Уникальный номер фигуры: пометки живут в файле вьюхи и должны различаться между собой. */
const shapeId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Фигура узла холста; у линии узлов нет — только её свободные концы. */
const shapeOf = (map: ObjectsMap, flowId: string) =>
  flowId.startsWith("shape:")
    ? map.shapes.find((shape) => `shape:${shape.id}` === flowId)
    : undefined;

/** Выделена ровно одна фигура или одна линия — её id для панели стиля. */
function picked(
  map: ObjectsMap,
  nodes: Node[],
  lines: Edge[],
): { kind: "shape" | "arrow" | "object"; id: string } | undefined {
  if (nodes.length === 1 && lines.length === 0) {
    const id = nodes[0]?.id ?? "";
    const shape = shapeOf(map, id);
    if (shape) return { kind: "shape", id: shape.id };
    return map.nodes.some((node) => node.id === id) ? { kind: "object", id } : undefined;
  }
  const edge = nodes.length === 0 && lines.length === 1 ? lines[0]?.id : undefined;
  if (edge === undefined) return undefined;
  if (edge.startsWith("line:")) return { kind: "shape", id: edge.slice("line:".length) };
  return map.relations.some((arrow) => arrow.id === edge) ? { kind: "arrow", id: edge } : undefined;
}

function Canvas(props: GraphProps) {
  const flow = useReactFlow();
  const [cursor, setCursor] = useState<Point | undefined>(undefined);

  /**
   * Середина пути стрелки или линии — туда встаёт её панель и поповер. Считается так же, как
   * рисуется путь: концы по рамкам узлов (плавающие или закреплённые), изломы между ними.
   */
  const middleOf = (edge: string): Point => {
    const boxOf = (id: string) => {
      const node = flow.getInternalNode(id);
      return node
        ? {
            x: node.internals.positionAbsolute.x,
            y: node.internals.positionAbsolute.y,
            width: node.measured.width ?? 0,
            height: node.measured.height ?? 0,
          }
        : undefined;
    };
    const line = edge.startsWith("line:")
      ? props.map.shapes.find((shape) => `line:${shape.id}` === edge)
      : undefined;
    if (line) {
      const end = (value: LineEnd | undefined) => {
        if (!value) return { x: 0, y: 0 };
        if (!("node" in value)) return value;
        const box = boxOf(value.node) ?? boxOf(`shape:${value.node}`);
        return box ? middle(box) : { x: 0, y: 0 };
      };
      const a = end(line.from);
      const b = end(line.to);
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    const arrow = props.map.relations.find((item) => item.id === edge);
    const from = arrow && boxOf(arrow.from);
    const to = arrow && boxOf(arrow.to);
    if (!arrow || !from || !to) return { x: 0, y: 0 };
    const bends = arrow.bends ?? [];
    if (arrow.style?.route === "orthogonal") {
      const start = squareEnd(from, arrow.style.fromAnchor, bends[0] ?? middle(to));
      const finish = squareEnd(to, arrow.style.toAnchor, bends.at(-1) ?? middle(from));
      const path = orthogonal(
        { point: start, box: from, side: sideOf(from, start) },
        { point: finish, box: to, side: sideOf(to, finish) },
        bends,
      );
      return handles(path).label ?? start;
    }
    const start = endPoint(from, arrow.style?.fromAnchor, bends[0] ?? middle(to));
    const finish = endPoint(to, arrow.style?.toAnchor, bends.at(-1) ?? middle(from));
    if (arrow.style?.route === "rounded") {
      const bent = curve(
        { point: start, side: sideOf(from, start) },
        { point: finish, side: sideOf(to, finish) },
        bends,
      );
      return bent.label ?? start;
    }
    return handles([start, ...bends, finish]).label ?? start;
  };
  const view = props.map.view;

  const handlers: Handlers = {
    open: (link, line) => props.onOpenLink?.(link, line),
    commit: (id, text) => {
      if (id === DRAFT_ID) {
        props.onDraft(text);
        return;
      }
      props.onRename(undefined);
      const value = text.trim();
      const shape = props.map.shapes.find((item) => item.id === id);
      if (shape) {
        if (value !== (shape.text ?? ""))
          void props.onEdit([{ op: "put-shape", view, shape: { ...shape, text: value } }]);
        return;
      }
      const arrow = props.map.relations.find((item) => item.id === id);
      if (arrow) {
        if (arrow.link && value && value !== arrow.label)
          void props.onEdit([{ op: "rename", object: arrow.link, label: value, view }]);
        return;
      }
      const node = props.map.nodes.find((item) => item.id === id);
      if (node && value && value !== node.label) {
        void props.onEdit([{ op: "rename", object: node.object, label: value, view }]);
      }
    },
    cancel: () => {
      props.onRename(undefined);
      props.onDraftCancel();
    },
    preview: (id) =>
      props.onPopover({
        kind: "object",
        address: props.map.nodes.find((item) => item.id === id)?.object ?? id,
      }),
    resize: (id, box) => {
      const shape = props.map.shapes.find((item) => item.id === id);
      if (!shape) return;
      const next = { ...shape, x: box.x, y: box.y, width: box.width, height: box.height };
      void props.onEdit([{ op: "put-shape", view, shape: next }]);
    },
    resizeNode: (id, box, scale) => {
      const kept = scale ?? props.map.nodes.find((item) => item.id === id)?.size?.scale;
      const size = {
        width: Math.round(box.width),
        height: Math.round(box.height),
        ...(kept === undefined || kept === 1 ? {} : { scale: kept }),
      };
      const ops: MapOp[] = [{ op: "resize-nodes", view, sizes: { [id]: size } }];
      // Прежнее место — из картинки, а не из холста: холст во время протяжки уже сдвинул узел, и
      // сравнение с ним теряло сдвиг — растянутое вверх или влево отскакивало вниз и вправо.
      const before = layout(props.map);
      const old = before.find((item) => item.id === id)?.position;
      if (old && (Math.abs(old.x - box.x) > 0.5 || Math.abs(old.y - box.y) > 0.5)) {
        // Фрейм тянули за левый или верхний край: он сдвинулся, а жильцы, чьи позиции
        // отсчитаны от него, сдвигаются обратно — на холсте они стоят где стояли.
        const dx = box.x - old.x;
        const dy = box.y - old.y;
        const positions: Record<string, Point> = { [id]: { x: box.x, y: box.y } };
        for (const child of before.filter((item) => item.parent === id)) {
          positions[child.id] = { x: child.position.x - dx, y: child.position.y - dy };
        }
        ops.push({ op: "move-nodes", view, positions });
        for (const shape of props.map.shapes.filter((item) => item.parent === id)) {
          ops.push({
            op: "put-shape",
            view,
            shape: { ...shape, x: shape.x - dx, y: shape.y - dy },
          });
        }
      }
      void props.onEdit(ops);
    },
  };

  const edgeEdit: EdgeEdit = {
    renaming: props.renaming,
    commit: handlers.commit,
    cancel: handlers.cancel,
    start: (id) => props.onRename(id),
  };

  const bend = (id: string, bends: Point[]) =>
    void props.onEdit([{ op: "set-bends", view, arrow: id, bends }]);

  /** Стиль стрелки целиком: прежний, поверх него правка; пустое поле снимается. */
  const restyle = (id: string, patch: Partial<ArrowStyle>) => {
    const arrow = props.map.relations.find((item) => item.id === id);
    const next: Record<string, unknown> = { ...arrow?.style, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key];
    void props.onEdit([{ op: "style-arrow", view, arrow: id, style: next as ArrowStyle }]);
  };

  const params = (): Build => ({
    map: props.map,
    renaming: props.renaming,
    connecting: props.tool.kind === "relation",
    handlers,
    renderCard: props.renderCard,
  });

  const [nodes, setNodes] = useState<Node[]>(() => build(params()).nodes);
  const [lines, setLines] = useState<Edge[]>(() => edges(props.map, bend, restyle, edgeEdit));
  const restore = () => setNodes((now) => grip(keepSelected(build(params()).nodes, now)));

  // Новая картинка — новые узлы. Картинка приходит тем же объектом, пока по содержимому ничего
  // не поменялось (стор сводит снимки подписки к одному), поэтому пересборки без дела нет и
  // выделение с ручками ресайза не слетает посреди жеста.
  useEffect(() => {
    setNodes((now) => grip(keepSelected(build(params()).nodes, now)));
    // oxlint-disable-next-line exhaustive-deps
  }, [props.map, props.renaming, props.tool.kind]);

  useEffect(() => {
    setLines((now) => keepSelected(edges(props.map, bend, restyle, edgeEdit), now));
    // oxlint-disable-next-line exhaustive-deps
  }, [props.map, props.renaming]);

  /** Развёрнутые группы прямоугольниками на холсте целиком — для «куда падает узел». */
  const groups = (): Rect[] =>
    props.map.nodes
      .filter((node) => node.expanded)
      .map((node) => {
        const internal = flow.getInternalNode(node.id);
        const at = internal?.internals.positionAbsolute ?? { x: 0, y: 0 };
        return {
          id: node.id,
          x: at.x,
          y: at.y,
          width: internal?.measured.width ?? 0,
          height: internal?.measured.height ?? 0,
        };
      });

  const where = (node: Node) => {
    const internal = flow.getInternalNode(node.id);
    const at = internal?.internals.positionAbsolute ?? node.position;
    const center = {
      x: at.x + (internal?.measured.width ?? 0) / 2,
      y: at.y + (internal?.measured.height ?? 0) / 2,
    };
    const target = dropTarget({ node: node.id, center, groups: groups() });
    return { at, target };
  };

  const relativeTo = (target: string | undefined, point: Point): Point => {
    if (target === undefined) return point;
    const base = flow.getInternalNode(target)?.internals.positionAbsolute ?? { x: 0, y: 0 };
    return { x: point.x - base.x, y: point.y - base.y };
  };

  /** Пометка там, где её отпустили: на фрейме под центром — его, с местом от него; иначе на холсте. */
  const landed = (node: Node): ViewShape => {
    const { at, target } = where(node);
    const { parent: _old, ...shape } = (node.data as NoteData).shape;
    return {
      ...shape,
      ...relativeTo(target, at),
      ...(target === undefined ? {} : { parent: target }),
    };
  };

  /**
   * Перенос считается один раз, на отпускание: во время перетаскивания холст ничего не
   * пересобирает. Ожидаемый результат ложится на холст сразу, отказ возвращает узел.
   */
  const send = async (ops: MapOp[]) => {
    if (!(await props.onEdit(ops))) restore();
  };

  /** Адрес объекта узла: у копии-отображения он свой, не её `id`. */
  const objectOf = (node: Node) => (node.data as ObjectData).node.object;

  /** Перетаскивание начали с зажатым Alt — на отпускание это копия, а не перенос. */
  const copying = useRef(false);
  /** Начали с Alt+Shift — копия-отображение: ещё один узел того же объекта, без новой папки. */
  const showing = useRef(false);

  /**
   * Alt+перетаскивание видно сразу: на месте тянутых узлов встают их двойники, и оригинал
   * остаётся стоять, а под курсором едет копия. Двойники — только картинка: их не выделяют и
   * не тянут, а пересборка на отпускание их убирает. Жильцы фрейма получают двойников тоже.
   */
  const ghosts = (dragged: Node[]) => {
    setNodes((now) => {
      const taken = new Set(dragged.filter((node) => node.type !== "anchor").map((n) => n.id));
      for (const node of now) {
        if (node.parentId !== undefined && taken.has(node.parentId)) taken.add(node.id);
      }
      const twin = (node: Node): Node => ({
        ...node,
        id: `${GHOST}${node.id}`,
        ...(node.parentId === undefined
          ? {}
          : { parentId: taken.has(node.parentId) ? `${GHOST}${node.parentId}` : node.parentId }),
        data: { ...node.data, renaming: false },
        selected: false,
        draggable: false,
        selectable: false,
        connectable: false,
        dragging: false,
      });
      // Двойник — прямо перед своим оригиналом: под тянутым, и фрейм, на котором лежит стикер,
      // идёт раньше его двойника. Двойники в начале списка опережали свой фрейм, холст не находил
      // им родителя, и на фрейме оригинал пропадал из виду — Alt выглядел переносом.
      return now.flatMap((node) => (taken.has(node.id) ? [twin(node), node] : [node]));
    });
  };

  /**
   * Alt+перетаскивание: оригиналы возвращаются на место, копии встают туда, где отпустили. Куда
   * падает пачка, решает узел под курсором — как при переносе.
   */
  const dropCopy = async (dragged: Node, all: Node[]) => {
    const objects = all.filter(
      (node) => node.type !== "note" && node.type !== "anchor" && node.id !== DRAFT_ID,
    );
    // Пометки скопированного фрейма копирует плагин вместе с ним — отдельно их не ставят.
    const taken = (parent: string) =>
      objects.some((node) => parent === node.id || parent.startsWith(`${node.id}/`));
    const shapes: MapOp[] = all
      .filter((node) => node.type === "note")
      .filter((node) => node.parentId === undefined || !taken(node.parentId))
      .map((node) => ({ op: "put-shape", view, shape: { ...landed(node), id: shapeId() } }));
    const tops = topsOf(objects.map((node) => ({ address: objectOf(node), node }))).map(
      (item) => item.node,
    );
    const lead = tops.find((node) => node.id === dragged.id) ?? tops[0];
    const aims = new Map<string | undefined, Node[]>();
    if (lead) {
      const { target } = where(lead);
      for (const node of tops) {
        const inside =
          target !== undefined && (target === node.id || target.startsWith(`${node.id}/`));
        const aim = inside ? node.parentId : target;
        aims.set(aim, [...(aims.get(aim) ?? []), node]);
      }
    }
    const copies = [...aims].map(([aim, group]): MapOp => ({
      op: "copy-objects",
      view,
      // Копия-отображение копируется своим объектом: папки у неё нет.
      objects: group.map(objectOf),
      ...(aim === undefined ? {} : { parent: aim }),
      positions: Object.fromEntries(
        group.map((node) => [
          objectOf(node),
          relativeTo(
            aim,
            flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position,
          ),
        ]),
      ),
    }));
    restore();
    if (shapes.length + copies.length > 0) await send([...shapes, ...copies]);
  };

  /**
   * Alt+Shift+перетаскивание: оригиналы на месте, а там, где отпустили, встают копии-отображения
   * тех же объектов. Фрейм не копируется; пометки и линии — тоже: у них нет объекта.
   */
  const dropShow = async (dragged: Node, all: Node[]) => {
    const cards = all.filter(
      (node) =>
        node.type !== "note" &&
        node.type !== "anchor" &&
        node.id !== DRAFT_ID &&
        !(node.data as ObjectData).node.expanded,
    );
    restore();
    if (cards.length === 0) {
      props.onSay("Копию фрейма не делают — Alt+Shift копирует карточки");
      return;
    }
    const lead = cards.find((node) => node.id === dragged.id) ?? cards[0];
    const { target } = lead ? where(lead) : { target: undefined };
    const taken = new Set(props.map.nodes.map((node) => node.id));
    const ops = cards.map((node): MapOp => {
      const at = flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;
      // Тянули фрейм вместе с жильцом — копия жильца не может лечь на свой же тянутый фрейм.
      const aim =
        target !== undefined && cards.some((card) => card.id === target) ? undefined : target;
      return {
        op: "put-copy",
        view,
        copy: freeCopyId((node.data as ObjectData).node.object, taken),
        ...(aim === undefined ? {} : { parent: aim }),
        position: relativeTo(aim, at),
      };
    });
    await send(ops);
  };

  const dragStop = async (dragged: Node, all: Node[]) => {
    if (dragged.type === "anchor") {
      const line = props.map.shapes.find((shape) => dragged.id.startsWith(`anchor:${shape.id}:`));
      if (!line) return;
      const side = dragged.id.endsWith(":from") ? "from" : "to";
      const shape = { ...line, [side]: { x: dragged.position.x, y: dragged.position.y } };
      await send([{ op: "put-shape", view, shape }]);
      return;
    }
    if (showing.current) {
      showing.current = false;
      copying.current = false;
      await dropShow(dragged, all);
      return;
    }
    if (copying.current) {
      copying.current = false;
      await dropCopy(dragged, all);
      return;
    }
    const objects = all.filter((node) => node.type !== "note" && node.type !== "anchor");
    // Жилец выделенного фрейма едет вместе с фреймом — отдельно его не двигают.
    const chosen = new Set(objects.map((node) => node.id));
    // Пометка падает, как узел, на фрейм под своим центром и становится его; вынесенная на
    // пустое место — снова лежит на холсте. Пометка выделенного фрейма едет с ним сама.
    const shapes: MapOp[] = all
      .filter((node) => node.type === "note")
      .filter((node) => node.parentId === undefined || !chosen.has(node.parentId))
      .map((node) => ({ op: "put-shape", view, shape: landed(node) }));
    const tops = objects.filter(
      (node) => node.parentId === undefined || !chosen.has(node.parentId),
    );
    const lead = tops.find((node) => node.id === dragged.id) ?? tops[0];
    if (!lead) {
      await send(shapes);
      return;
    }
    // Куда падает пачка, решает узел под курсором, и падает вся: брошенные в фрейм разом
    // становятся его жильцами, вынесенные из него — уходят из него все.
    const { target } = where(lead);
    const moves = tops.map((node) => {
      const inside =
        target !== undefined && (target === node.id || target.startsWith(`${node.id}/`));
      const aim = inside ? node.parentId : target;
      const at = flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;
      return dropOp({
        view,
        node: node.id,
        kind: (node.data as ObjectData).node.kind,
        parent: node.parentId,
        target: aim,
        position: relativeTo(aim, at),
        stay: node.position,
      });
    });
    await send([...shapes, ...moves]);
  };

  const place = (event: { clientX: number; clientY: number }) => {
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const parent = dropTarget({ node: "", center: point, groups: groups() });
    const tool = props.tool;
    if (tool.kind === "object") {
      if (parent === undefined && !props.map.canPlaceObjects) {
        props.onSay(
          "Здесь создавать нельзя: у вьюхи не названо место для новых объектов — брось на группу",
        );
        return;
      }
      // Карточка встаёт центром под курсор, а не углом: так её кладут туда, куда смотрят.
      const corner = { x: point.x - SIMPLE.width / 2, y: point.y - SIMPLE.height / 2 };
      props.onPlace({
        prototype: tool.prototype,
        ...(parent === undefined ? {} : { parent }),
        position: relativeTo(parent, corner),
      });
      return;
    }
    props.onPopover(undefined);
  };

  /** Узел или фигура под точкой холста — самый маленький, то есть самый глубокий. */
  const hitAt = (point: Point): string | undefined => {
    const hit = flow
      .getIntersectingNodes({ x: point.x, y: point.y, width: 1, height: 1 }, true)
      .filter((node) => node.type !== "anchor")
      .toSorted(
        (a, b) =>
          (a.measured?.width ?? 0) * (a.measured?.height ?? 0) -
          (b.measured?.width ?? 0) * (b.measured?.height ?? 0),
      )[0];
    if (!hit) return undefined;
    return hit.type === "note" ? hit.id.slice("shape:".length) : hit.id;
  };

  /** Протяжка отпущена: фигура, линия или фрейм по двум точкам; короткая — как клик. */
  const drawn = (a: Point, b: Point) => {
    const from = flow.screenToFlowPosition(a);
    const to = flow.screenToFlowPosition(b);
    const moved = Math.hypot(b.x - a.x, b.y - a.y) > 6;
    const tool = props.tool;
    if (tool.kind === "line") {
      // Без протяжки — по-старому: клик в начало, клик в конец.
      if (!moved) props.onLine(lineEnd(from, hitAt(from)));
      else props.onDrawLine(lineEnd(from, hitAt(from)), lineEnd(to, hitAt(to)));
      return;
    }
    if (tool.kind === "shape") {
      const fallback =
        tool.shape === "text" ? { width: 160, height: 32 } : { width: 160, height: 80 };
      const box = drawnBox(from, moved ? to : from, fallback);
      // Нарисованная на фрейме пометка принадлежит ему: место — от фрейма, ездит вместе с ним.
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const parent = dropTarget({ node: "", center, groups: groups() });
      props.onDrawShape({
        id: shapeId(),
        kind: tool.shape,
        ...box,
        ...(parent === undefined ? {} : { parent, ...relativeTo(parent, box) }),
        text: tool.shape === "text" ? "текст" : "",
      });
      return;
    }
    if (tool.kind === "object") {
      const box = drawnBox(from, moved ? to : from, ROOM, { width: 120, height: 60 });
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const parent = dropTarget({ node: "", center, groups: groups() });
      if (parent === undefined && !props.map.canPlaceObjects) {
        props.onSay(
          "Здесь создавать нельзя: у вьюхи не названо место для новых объектов — рисуй в группе",
        );
        return;
      }
      props.onPlace({
        prototype: tool.prototype,
        ...(parent === undefined ? {} : { parent }),
        position: relativeTo(parent, { x: box.x, y: box.y }),
        size: { width: Math.round(box.width), height: Math.round(box.height) },
      });
    }
  };

  /** Последнее место курсора над холстом — туда встаёт вставка. */
  const pointer = useRef<Point | undefined>(undefined);
  const wrapper = useRef<HTMLDivElement>(null);

  /** Ctrl+C: адреса выделенных объектов с их местом на холсте и фигуры — в системный буфер. */
  const copy = (event: ClipboardEvent) => {
    const chosen = nodes.filter(
      (node) => node.selected && node.type !== "anchor" && node.id !== DRAFT_ID,
    );
    if (chosen.length === 0) return;
    const objects = chosen
      .filter((node) => node.type !== "note")
      .map((node) => ({
        address: objectOf(node),
        at: flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position,
      }));
    // Пометки — местом на холсте целиком: вставка кладёт их в свой фрейм. Пометку скопированного
    // фрейма копирует плагин вместе с ним, в буфер она не идёт.
    const copied = (parent: string) =>
      objects.some((item) => parent === item.address || parent.startsWith(`${item.address}/`));
    const shapes = chosen
      .filter((node) => node.type === "note")
      .filter((node) => node.parentId === undefined || !copied(node.parentId))
      .map((node): ViewShape => {
        const { parent: _old, ...shape } = (node.data as NoteData).shape;
        const at = flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;
        return { ...shape, x: at.x, y: at.y };
      });
    event.clipboardData?.setData(
      "text/plain",
      clipText({ map: props.mapPath, objects: topsOf(objects), shapes }),
    );
    event.preventDefault();
  };

  /** Ctrl+V: копия встаёт под курсор, в группу под ним; чужой текст в буфере холст не трогает. */
  const paste = (event: ClipboardEvent) => {
    const clip = readClip(event.clipboardData?.getData("text/plain") ?? "");
    if (!clip) return;
    event.preventDefault();
    if (clip.map !== props.mapPath) {
      props.onSay("Копия из другой карты сюда не вставляется: копировать можно в пределах карты");
      return;
    }
    const at = pointer.current;
    const point = at ? flow.screenToFlowPosition(at) : undefined;
    const target = point ? dropTarget({ node: "", center: point, groups: groups() }) : undefined;
    const ops = pasteOps({ view, clip, point, target, relative: relativeTo, newShapeId: shapeId });
    if (ops.length > 0) void send(ops);
  };

  // Буфер слушается на документе: событие копирования у элемента без выделенного текста уходит в
  // body, а не в холст. Холст отвечает, только когда фокус у него и не в поле ввода.
  const clipboard = useRef({ copy, paste });
  clipboard.current = { copy, paste };
  useEffect(() => {
    const mine = () => {
      const active = document.activeElement as HTMLElement | null;
      return (
        active !== null &&
        wrapper.current?.contains(active) === true &&
        active.tagName !== "INPUT" &&
        active.tagName !== "TEXTAREA" &&
        !active.isContentEditable
      );
    };
    const onCopy = (event: ClipboardEvent) => {
      if (mine()) clipboard.current.copy(event);
    };
    const onPaste = (event: ClipboardEvent) => {
      if (mine()) clipboard.current.paste(event);
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, []);

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      props.onEscape();
      return;
    }
    if ((event.target as HTMLElement).tagName === "INPUT") return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) props.onRedo();
      else props.onUndo();
      return;
    }
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    const line = lines.find((edge) => edge.selected && edge.id.startsWith("line:"));
    if (line) {
      event.preventDefault();
      props.onDelete({ kind: "shape", id: line.id.slice("line:".length), label: "линия" });
      return;
    }
    const selected = nodes.find((node) => node.selected && node.type !== "anchor");
    if (!selected) return;
    event.preventDefault();
    if (selected.type === "note") {
      const shape = (selected.data as NoteData).shape;
      props.onDelete({ kind: "shape", id: shape.id, label: shape.text || "фигура" });
      return;
    }
    const node = (selected.data as ObjectData).node;
    props.onDelete({ kind: node.kind, id: node.id, label: node.label });
  };

  return (
    // Клавиши ловит обёртка: холсту нужен фокус, чтобы Delete и Ctrl+Z не ушли в редактор.
    // oxlint-disable-next-line no-noninteractive-tabindex
    <div
      ref={wrapper}
      className="relative h-full min-h-40 w-full outline-none"
      tabIndex={0}
      onKeyDown={key}
      // Shift у холста — клавиша рамки выделения: нажатие с ним забирает себе подложка, и узел
      // не тянется. Alt+Shift по узлу — копия-отображение, поэтому узел на это нажатие помечается
      // `nokey`, и подложка его пропускает. Обёртка ловит нажатие раньше подложки.
      onPointerDownCapture={(event) => {
        if (!event.altKey || !event.shiftKey) return;
        const node = (event.target as Element).closest(".react-flow__node");
        if (!node || node.classList.contains("nokey")) return;
        node.classList.add("nokey");
        setTimeout(() => node.classList.remove("nokey"));
      }}
      onPointerMove={(event) => {
        pointer.current = { x: event.clientX, y: event.clientY };
        if (!props.hint) return;
        const box = event.currentTarget.getBoundingClientRect();
        setCursor({ x: event.clientX - box.left, y: event.clientY - box.top });
      }}
      onPointerLeave={() => {
        pointer.current = undefined;
        setCursor(undefined);
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={lines}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        connectionMode={ConnectionMode.Loose}
        // Выбранная стрелка — поверх остальных стрелок и узлов: иначе её прячет то, что под ней.
        elevateEdgesOnSelect
        onEdgesChange={(changes: EdgeChange[]) => setLines((now) => applyEdgeChanges(changes, now))}
        // Узел за краем холста не рисуется — и его карточка не подписана на метрики.
        onlyRenderVisibleElements
        deleteKeyCode={null}
        onNodesChange={(changes: NodeChange[]) =>
          setNodes((now) => grip(applyNodeChanges(changes, now)))
        }
        onNodeDragStart={(event, _, dragged) => {
          copying.current = event.altKey;
          showing.current = event.altKey && event.shiftKey;
          if (event.altKey) ghosts(dragged);
        }}
        onNodeDragStop={(_, node, all) => void dragStop(node, all)}
        onConnect={(connection) => {
          if (props.tool.kind !== "relation") return;
          if (!props.map.canPlaceRelations) {
            props.onSay("Стрелку провести нельзя: у вьюхи не названо место для новых связей");
            return;
          }
          // Как фигура и линия: провёл связь — снова выбор, следующая связь — снова кнопкой.
          props.onRelate(connection.source, connection.target, props.tool.prototype, {
            from: sideOfHandle(connection.sourceHandle),
            to: sideOfHandle(connection.targetHandle),
          });
        }}
        onPaneClick={place}
        onSelectionChange={({ nodes: chosen, edges: picks }) =>
          props.onSelect(picked(props.map, chosen, picks))
        }
        onNodeClick={(event, node) => {
          if (props.tool.kind === "line") {
            const hit = node.type === "note" ? node.id.slice("shape:".length) : node.id;
            if (node.type !== "anchor") props.onLine(lineEnd({ x: 0, y: 0 }, hit));
            return;
          }
          // Фрейм — поверхность: клик по нему инструментом карточки ставит её на фрейм.
          if (node.type === "frame" && props.tool.kind === "object") {
            place(event);
            return;
          }
          if (node.type === "note" || node.type === "anchor") return;
          const data = node.data as ObjectData;
          if ((event.ctrlKey || event.metaKey) && props.onOpenTab) {
            props.onOpenTab(data.node.object);
            return;
          }
          // У полного превью метрики и так на холсте, а «провалиться» — имя в его шапке.
          if (node.type === "simple")
            props.onPopover({ kind: "object", address: data.node.object });
        }}
        onNodeDoubleClick={(_, node) => {
          if (node.type === "note") props.onRename((node.data as NoteData).shape.id);
          else if (node.type !== "card" && node.type !== "anchor") props.onRename(node.id);
        }}
        onEdgeDoubleClick={(_, edge) => {
          if (edge.id.startsWith("line:")) {
            props.onRename(edge.id.slice("line:".length));
            return;
          }
          const relation = (edge.data as BentData).relation;
          if (relation.count === 1 && relation.link) props.onRename(edge.id);
          else props.onSay("У склеенной стрелки подпись — число связей; правь связь из списка");
        }}
        onEdgeClick={(_, edge) => {
          if (edge.id.startsWith("line:")) return;
          const relation = (edge.data as { relation: ObjectsMap["relations"][number] }).relation;
          if (relation.count > 1) {
            props.onPopover({ kind: "relations", items: relation.relations, edge: edge.id });
          } else if (relation.link) {
            props.onPopover({ kind: "object", address: relation.link, edge: edge.id });
          }
        }}
        defaultViewport={props.viewport}
        fitView={!props.viewport}
        // Умолчание xyflow — 0.5: большая карта целиком не помещается.
        minZoom={0.05}
        proOptions={{ hideAttribution: true }}
        onMoveEnd={(_, viewport) => props.onViewport(viewport)}
      >
        <Background gap={16} size={1} color="var(--mw-panel-border, #8883)" />
        {(props.pinned ?? []).map((pin, index) =>
          pin.node !== undefined ? (
            <NodeToolbar
              key={index}
              nodeId={pin.node}
              isVisible
              position={pin.side === "top" ? Position.Top : Position.Right}
              offset={8}
            >
              {pin.content}
            </NodeToolbar>
          ) : pin.edge !== undefined ? (
            <EdgePin key={index} at={middleOf(pin.edge)} side={pin.side}>
              {pin.content}
            </EdgePin>
          ) : null,
        )}
      </ReactFlow>
      {draws(props.tool) && <DrawLayer line={props.tool.kind === "line"} onDrawn={drawn} />}
      {props.hint && cursor && <CursorHint at={cursor} text={props.hint} />}
    </div>
  );
}

export function Graph(props: GraphProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
