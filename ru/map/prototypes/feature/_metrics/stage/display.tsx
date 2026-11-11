import type { MetricProps } from "@mapward/component";
import { useNavigation, usePlugin, useStream } from "@mapward/component";
import type shell from "../../../../_plugins/shell/index.ts";

/**
 * Где фича в процессе: бар из семи этапов, пройденные и текущий закрашены. Под ним — доки фичи
 * строкой со статусами (intent, spec, design, plan и запись в логе решений) и ссылка на директиву.
 * Данные — `stage.mjs` через `shell.json`, с вотчером на папку фичи.
 */

type Doc = { label: string; link?: string; status: "approved" | "draft" | "none" };
type Data = {
  stage: number;
  stages: string[];
  docs: Doc[];
  directive?: { label: string; link: string };
};
type Params = {
  command: string;
  env?: Record<string, string>;
  watch?: { include: string[] };
};

const done = "#3fb950";
const current = "#d29922";
const ahead = "#8b949e44";
const muted = "#8b949e";

const mark = {
  approved: { sign: "✓", color: done },
  draft: { sign: "✎", color: current },
  none: { sign: "—", color: muted },
};
const link = { font: "inherit", background: "none", border: 0, padding: 0, color: "inherit", cursor: "pointer" };

export default function Stage({ params }: MetricProps<Params>) {
  const plugin = usePlugin<typeof shell>("../../../../_plugins/shell");
  const answer = useStream(["shell.json", params], () => plugin.json(params));
  const open = useNavigation();

  if (answer.status === "error") {
    return <div className="text-[var(--mw-errorForeground)]">{answer.error}</div>;
  }
  const data = answer.last as Data | undefined;
  if (!data?.stages) return <div className="text-[var(--mw-descriptionForeground)]">загружается…</div>;

  const { stage, stages, docs = [], directive } = data;
  const last = stage === stages.length;
  const color = (i: number) =>
    i < stage - 1 || (last && i === stage - 1) ? done : i === stage - 1 ? current : ahead;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-[2px]">
        {stages.map((name, i) => (
          <div key={name} title={name} className="h-[6px] flex-1 rounded-sm" style={{ background: color(i) }} />
        ))}
      </div>
      <span style={{ color: muted }}>
        {stage === 0 ? "не начата" : last ? "закрыта" : `${stages[stage - 1]} · ${stage} из ${stages.length}`}
      </span>
      <div className="flex flex-wrap gap-x-2">
        {docs.map((doc) => {
          const { sign, color: tone } = mark[doc.status];
          const text = `${doc.label} ${sign}`;
          return doc.link ? (
            <button
              key={doc.label}
              type="button"
              title={doc.status}
              className="underline decoration-dotted"
              style={{ ...link, color: tone }}
              onClick={() => open(doc.link!)}
            >
              {text}
            </button>
          ) : (
            <span key={doc.label} title={doc.status === "draft" ? "в ветке фичи" : "ещё нет"} style={{ color: tone }}>
              {text}
            </span>
          );
        })}
      </div>
      {directive && (
        <button
          type="button"
          className="truncate text-left underline decoration-dotted"
          title={directive.label}
          style={{ ...link, color: muted }}
          onClick={() => open(directive.link)}
        >
          ⧉ {directive.label}
        </button>
      )}
    </div>
  );
}
