import type { LayoutProps } from "@mapward/component";
import { Grid } from "../_plugins/views/bricks/grid.tsx";

/**
 * Вкладка на всю высоту: метрики друг под другом, последняя — холст, дерево, граф — забирает остаток
 * окна, но не ниже 420px. Остальные — своей высотой. Так стоят холсты карты, карта фич и деревья доков.
 */
export default function Fill({ list, metrics }: LayoutProps) {
  const rows = list.map((metric, i) => (i === list.length - 1 ? "minmax(420px, 1fr)" : "auto"));
  return (
    <Grid areas={list.map((metric) => [metric.key])} style={{ height: "100%", gridTemplateRows: rows.join(" "), gap: "8px" }}>
      {metrics}
    </Grid>
  );
}
