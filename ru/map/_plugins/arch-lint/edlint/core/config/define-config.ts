import type { Abstraction } from "../abstraction.ts";

export interface EvolutionConfig {
  /** Корневая абстракция. */
  root: Abstraction;
  /** Корень проекта от папки конфига; по умолчанию — она сама. */
  baseUrl?: string;
  /** Не используется: так было в исходном edlint. */
  files?: Array<string>;
  /**
   * Маски файлов от корня проекта, чьи импорты правила не проверяют (тесты собирают модуль, как
   * сборка, и вправе брать что угодно). На холсте такие импорты рисуются без нарушений.
   */
  ignores?: Array<string>;
}

export function defineConfig(config: EvolutionConfig): EvolutionConfig {
  return config;
}
