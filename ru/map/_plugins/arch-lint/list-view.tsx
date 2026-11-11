import type { ReactNode } from "react";

/** Строка списка: значок, текст, подпись под ним и что открыть по клику. */
export type Row = { key: string; mark: string; tone: "error" | "warn" | "info"; text: string; note?: string; onOpen?: () => void };

const TONE = {
  error: "var(--mw-errorForeground)",
  warn: "var(--mw-charts-yellow)",
  info: "var(--mw-descriptionForeground)",
} as const;

/** Список строк arch-lint — свой маленький, без кирпичей `views`: плагин ставится в любую карту. */
export function RowList(props: { rows: Row[]; empty: string; head?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-[12px]">
      {props.head}
      {props.rows.length === 0 ? (
        <div className="text-[var(--mw-descriptionForeground)]">{props.empty}</div>
      ) : (
        props.rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left hover:bg-[var(--mw-list-hoverBackground)]"
            onClick={row.onOpen}
          >
            <span style={{ color: TONE[row.tone] }}>{row.mark}</span>
            <span className="min-w-0 flex-1">
              <span className="block whitespace-pre-wrap break-words">{row.text}</span>
              {row.note && <span className="block truncate text-[var(--mw-descriptionForeground)]">{row.note}</span>}
            </span>
          </button>
        ))
      )}
    </div>
  );
}

export function Message(props: { text: string; error?: boolean; loading?: boolean }) {
  return (
    <div
      {...(props.loading ? { "data-loading": "" } : {})}
      className="whitespace-pre-wrap"
      style={{ color: props.error ? "var(--mw-errorForeground)" : "var(--mw-descriptionForeground)" }}
    >
      {props.text}
    </div>
  );
}
