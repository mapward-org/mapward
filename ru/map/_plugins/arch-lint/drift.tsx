import { useMutation, useNavigation, usePlugin, useStream } from "@mapward/component";
import type { MetricProps } from "@mapward/component";
import type plugin from "./index.ts";
import type { DriftItem } from "./lib/drift.ts";
import { Message, RowList } from "./list-view.tsx";

type Params = { decisions?: string; root?: string };
type Value = { total: number; items: DriftItem[] } | { error: string };

const MARK: Record<DriftItem["kind"], string> = {
  "no-doc": "∅",
  "no-file": "✗",
  "no-section": "✗",
  "no-decision": "§",
  "config-after-log": "Δ",
  "no-log": "✗",
};

/** «Расхождения» конфига, доков и лога решений; клик — файл, раздел — на его строке. */
export default function Drift({ params }: MetricProps<Params>) {
  const archLint = usePlugin<typeof plugin>(".");
  const navigate = useNavigation();
  const open = useMutation((args: { link: string; line?: number }) => archLint.open(args));
  const stream = useStream(["arch-lint.drift", params], () =>
    archLint.drift({
      ...(params.decisions === undefined ? {} : { decisions: params.decisions }),
      ...(params.root === undefined ? {} : { root: params.root }),
    }),
  );
  if (stream.status === "error") return <Message text={String(stream.error)} error />;
  if (!stream.last) return <Message text="сверяю конфиг, доки и лог…" loading />;
  const value = stream.last as Value;
  if ("error" in value) return <Message text={value.error} error />;
  return (
    <RowList
      empty="расхождений нет: у каждой абстракции раздел доки, у каждого раздела — запись в логе"
      rows={value.items.map((item, index) => ({
        key: `${index}:${item.kind}`,
        mark: MARK[item.kind],
        tone: item.kind === "no-decision" || item.kind === "no-doc" ? "warn" : "error",
        text: item.message,
        ...(item.doc ? { note: item.doc } : item.abstraction ? { note: item.abstraction } : {}),
        ...(item.link
          ? { onOpen: () => (item.line === undefined ? navigate(item.link) : open.run({ link: item.link, line: item.line })) }
          : {}),
      }))}
    />
  );
}
