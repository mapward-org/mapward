// Этап фичи по props.stage из её _index.json, все её доки со статусами, запись в логе решений и директива.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Пути приходят относительными и с обратными слешами — ссылка из них файл не открывает.
const abs = (path) => resolve(path).replaceAll("\\", "/").replace(/\/+$/, "");
const dir = abs(process.env.MAPWARD_OBJECT_PATH);
const project = process.env.MAPWARD_PROJECT_PATH ? abs(process.env.MAPWARD_PROJECT_PATH) : undefined;
const stages = ["Intent", "Design", "Plan", "Build", "Verify", "Docs", "Закрыть"];
const files = ["intent.md", "spec.md", "design.md", "plan.md"];

const index = JSON.parse(readFileSync(`${dir}/_index.json`, "utf8"));
const stage = Math.max(0, Math.min(stages.length, Number(index.props?.stage) || 0));

const docs = files.map((file) => {
  const path = `${dir}/${file}`;
  const label = file.replace(/\.md$/, "");
  if (!existsSync(path)) return { label, status: "none" };
  const status = readFileSync(path, "utf8").match(/Status:\s*([\p{L}-]+)/u)?.[1] === "approved" ? "approved" : "draft";
  return { label, link: path, status };
});

// Запись в логе решений заводит Docs в ветке фичи: в main файл появляется со слиянием.
// Есть в main — approved, путь назван, а файла ещё нет — draft (лежит в ветке), не назван — none.
const decisionPath = typeof index.props?.decision === "string" ? index.props.decision : undefined;
if (decisionPath === undefined) docs.push({ label: "decision", status: "none" });
else {
  const path = project && !/^[a-z]:|^\//i.test(decisionPath) ? `${project}/${decisionPath}` : decisionPath;
  const label = decisionPath.match(/(\d{4})[^/]*$/)?.[1] ?? "decision";
  docs.push(existsSync(path) ? { label, link: path, status: "approved" } : { label, status: "draft" });
}

// У фичи одна директива — первая по имени.
const directives = existsSync(`${dir}/_directives`) ? readdirSync(`${dir}/_directives`).filter((f) => f.endsWith(".md")).toSorted() : [];
const directive = directives[0] && { label: directives[0].replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, "").replace(/\.md$/, "").replaceAll("-", " "), link: `${dir}/_directives/${directives[0]}` };

process.stdout.write(JSON.stringify({ stage, stages, docs, ...(directive && { directive }) }));
