import { useNavigation, usePlugin, useStream } from "@mapward/component";
import type { MetricProps } from "@mapward/component";
import type plugin from "./index.ts";
import type { Violation } from "./lib/analysis.ts";
import { Message, RowList } from "./list-view.tsx";

type Params = { path?: string; root?: string };
type Value = { total: number; errors: number; warnings: number; items: Violation[] } | { error: string };

/** Нарушения границ `evo.config.ts` списком; клик — файл с нарушением. */
export default function Violations({ params }: MetricProps<Params>) {
  const archLint = usePlugin<typeof plugin>(".");
  const navigate = useNavigation();
  const stream = useStream(["arch-lint.violations", params], () =>
    archLint.violations({
      ...(params.path === undefined ? {} : { path: params.path }),
      ...(params.root === undefined ? {} : { root: params.root }),
    }),
  );
  if (stream.status === "error") return <Message text={String(stream.error)} error />;
  if (!stream.last) return <Message text="проверяю границы…" loading />;
  const value = stream.last as Value;
  if ("error" in value) return <Message text={value.error} error />;
  return (
    <RowList
      empty="нарушений нет"
      rows={value.items.map((item, index) => ({
        key: `${index}:${item.path}`,
        mark: item.severity === "error" ? "✗" : "!",
        tone: item.severity === "error" ? "error" : "warn",
        text: item.message,
        note: `${item.path} · ${item.rule}`,
        onOpen: () => navigate(item.link),
      }))}
    />
  );
}
