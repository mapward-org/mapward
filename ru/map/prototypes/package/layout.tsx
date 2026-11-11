import type { LayoutProps } from "@mapward/component";
import { Grid } from "../../_plugins/views/bricks/grid.tsx";

/** Вкладка «Код» пакета: в сайдбаре — столбцом, в широком табе код и проверки сверху, файлы под ними. */
export default function Layout({ metrics }: LayoutProps) {
  return (
    <Grid
      variants={{
        "min-width: 0px": {
          areas: [["code"], ["tests"], ["lint"], ["files"]],
          style: { gap: "8px" },
        },
        "min-width: 600px": {
          areas: [
            ["code", "code"],
            ["tests", "lint"],
            ["files", "files"],
          ],
          style: { gap: "8px" },
        },
      }}
    >
      {metrics}
    </Grid>
  );
}
