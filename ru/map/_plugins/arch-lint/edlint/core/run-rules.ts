import type { AbstractionInstance } from "./abstraction-instance/types.ts";
import type { AugmentedDiagnostic, Rule, RuleContext } from "./rule/types.ts";

/** Все правила дерева инстансов — каждое на своём инстансе; нарушения вместе с правилом. */
export async function runRules({ root, instance, dependenciesMap }: RuleContext): Promise<AugmentedDiagnostic[]> {
  const ruleDiagnostics = (current: AbstractionInstance) => async (rule: Rule) => {
    if (rule.severity === "off") return [];
    const { diagnostics } = await rule.check({ root, instance: current, dependenciesMap });
    return diagnostics.map((d) => ({ ...d, rule }));
  };
  const collect = (current: AbstractionInstance): Promise<AugmentedDiagnostic[]>[] =>
    current.abstraction.rules.map(ruleDiagnostics(current)).concat(...current.children.flatMap(collect));
  return (await Promise.all(collect(instance))).flat();
}
