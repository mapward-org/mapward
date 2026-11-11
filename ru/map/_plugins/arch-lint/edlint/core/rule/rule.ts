import type { Rule, RuleName, RuleOptions } from "./types.ts";

const defaultCheck = () => ({ diagnostics: [] });

export function rule(name: RuleName): Rule;
export function rule(options: RuleOptions): Rule;
export function rule(config: RuleOptions | RuleName): Rule {
  if (typeof config === "string") {
    return { name: config, severity: "error", descriptionUrl: undefined, check: defaultCheck };
  }
  return {
    name: config.name,
    severity: config.severity ?? "error",
    descriptionUrl: config.descriptionUrl,
    meta: config.meta,
    check: config.check ?? defaultCheck,
  };
}
