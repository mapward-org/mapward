import type { AbstractionInstance } from "../abstraction-instance/types.ts";
import type { DependenciesMap } from "../dependencies-map/types.ts";
import type { Path, VfsNode } from "../vfs/types.ts";

export type RuleName = string;

export interface Rule {
  name: RuleName;
  severity: Severity;
  descriptionUrl?: string;
  /** Параметры правила для инструментов вокруг линтера — например, раскладки графа (`order`, `isolated`, `allowed`). */
  meta?: Record<string, unknown>;
  check: (context: RuleContext) => RuleResult | Promise<RuleResult>;
}

export interface RuleOptions {
  name: RuleName;
  severity?: Severity;
  descriptionUrl?: string;
  meta?: Record<string, unknown>;
  check?: (context: RuleContext) => RuleResult | Promise<RuleResult>;
}

export interface RuleContext {
  root: VfsNode;
  instance: AbstractionInstance;
  dependenciesMap: DependenciesMap;
}

export type Fix =
  | { type: "rename"; path: Path; newName: string }
  | { type: "create-file"; path: Path; content: string }
  | { type: "create-folder"; path: Path }
  | { type: "delete"; path: Path }
  | { type: "modify-file"; path: Path; content: string };

export type Severity = "off" | "warn" | "error";

export interface RuleResult {
  diagnostics: Array<Diagnostic>;
}

export interface Diagnostic {
  message: string;
  fixes?: Array<Fix>;
  location: {
    /** Абсолютный путь к папке или файлу с нарушением. */
    path: Path;
    line?: number;
    column?: number;
  };
}

/** Нарушение вместе с правилом, которое его нашло. */
export interface AugmentedDiagnostic extends Diagnostic {
  rule: Rule;
}
