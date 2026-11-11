import { ObjectCard, useMutation, useNavigation, usePlugin, useStream } from "@mapward/component";
import type { DisplayObject, MetricProps } from "@mapward/component";
import { Canvas } from "./canvas/canvas.tsx";
import type { CanvasPort } from "./canvas/ports.ts";
import type plugin from "./index.ts";
import type { ObjectsMap } from "./model/types.ts";

type Params = { path?: string; depth?: number; root?: string };

/** Узлы архитектуры — не объекты карты: раскладку считает плагин, правка холста не сохраняется. */
const READ_ONLY = { ok: false as const, error: "раскладку архитектуры считает arch-lint: холст только для чтения" };

/**
 * Холст архитектуры кода — метрика-компонент arch-lint. Граф приходит потоком методом `graph` и
 * пересчитывается по правке кода и `evo.config.ts`. Клик по модулю или стрелке — файл, «§» у рамки —
 * её раздел доки (`meta.doc`).
 */
export default function View({ params, metric, object }: MetricProps<Params>) {
  const archLint = usePlugin<typeof plugin>(".");
  const navigate = useNavigation();
  const open = useMutation((args: { link: string; line?: number }) => archLint.open(args));
  const graph = useStream(["arch-lint.graph", metric.address, params], () =>
    archLint.graph({
      view: metric.address,
      ...(params.path === undefined ? {} : { path: params.path }),
      ...(params.depth === undefined ? {} : { depth: params.depth }),
      ...(params.root === undefined ? {} : { root: params.root }),
    }),
  );

  if (graph.status === "error") {
    return <div className="text-[var(--mw-errorForeground)]">{String(graph.error)}</div>;
  }
  if (!graph.last) {
    // `data-loading` — заглушка загрузки: скриншот метрики ждёт, пока таких не останется.
    return (
      <div data-loading="" className="text-[var(--mw-descriptionForeground)]">
        читаю код…
      </div>
    );
  }
  const value = graph.last as ObjectsMap | { error: string };
  if ("error" in value) {
    return <div className="whitespace-pre-wrap text-[var(--mw-errorForeground)]">{value.error}</div>;
  }
  if (value.nodes.length === 0) {
    return <div className="text-[var(--mw-descriptionForeground)]">в этой папке нет абстракций из evo.config.ts</div>;
  }
  const port: CanvasPort = {
    mapPath: mapRoot(object),
    edit: () => Promise.resolve(READ_ONLY),
    undo: () => Promise.resolve(READ_ONLY),
    redo: () => Promise.resolve(READ_ONLY),
    // Со строкой — в редакторе на разделе; иначе — как любая ссылка карты.
    open: (link, line) => (line === undefined ? navigate(link) : open.run({ link, line })),
    openTab: (link) => navigate(link, { tab: true }),
    Card: ObjectCard,
  };
  return <Canvas map={value} port={port} />;
}

/** Папка карты — по папке объекта метрики и его адресу: адрес — это путь папки от корня карты. */
function mapRoot(object: DisplayObject): string {
  const path = object.path.replaceAll("\\", "/");
  const inside = object.address.replace(/^mapward:\/\//, "");
  return inside && path.endsWith(`/${inside}`) ? path.slice(0, -inside.length - 1) : path;
}
