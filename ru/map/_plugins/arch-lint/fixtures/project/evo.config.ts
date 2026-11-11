// Фикстура тестов: два слоя приложения, два пакета и нарушение в ui.
import {
  abstraction,
  allowedDependencies,
  defineConfig,
  dependenciesDirection,
  restrictCrossImports,
} from "../../edlint/config.ts";

const doc = (section: string) => ({ doc: `docs/architecture/app.md#${section}` });

export default defineConfig({
  ignores: ["**/*.test.ts"],
  root: abstraction({
    name: "project",
    meta: doc("Проект"),
    children: {
      apps: abstraction({
        name: "apps",
        meta: { ...doc("Приложения"), kind: "group" },
        children: {
          "*": abstraction({
            name: "app",
            meta: { ...doc("Слои"), kind: "module" },
            children: {
              compose: abstraction({ name: "compose", meta: doc("Слои") }),
              ui: abstraction({ name: "ui", meta: doc("Нет такого") }),
            },
            rules: [dependenciesDirection(["compose", "ui"])],
          }),
        },
        rules: [restrictCrossImports()],
      }),
      packages: abstraction({
        name: "packages",
        children: {
          core: abstraction({ name: "core", meta: { doc: "docs/architecture/app.md#Пакеты", kind: "module" } }),
          ui: abstraction({ name: "ui-kit", meta: { doc: "docs/architecture/missing.md", kind: "module" } }),
        },
        rules: [allowedDependencies({ core: [], "ui-kit": ["core"] })],
      }),
    },
    rules: [dependenciesDirection(["apps", "packages"])],
  }),
});
