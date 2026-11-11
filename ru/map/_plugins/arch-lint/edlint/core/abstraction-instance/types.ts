import type { Abstraction } from "../abstraction.ts";
import type { Path } from "../vfs/types.ts";

export interface AbstractionInstance {
  abstraction: Abstraction;
  children: AbstractionInstance[];
  path: Path;
  childNodes: Path[];
}

export interface AbstractionInstancePathSection {
  instance: AbstractionInstance;
  path: Path;
}
export type AbstractionInstancesPath = AbstractionInstancePathSection[];
