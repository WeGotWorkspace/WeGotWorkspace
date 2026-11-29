export type Node =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "ref"; col: string; row: string; sheet?: string }
  | { k: "name"; path: string; sheet?: string }
  /** `@prijs`: the formula's own row (on another sheet: the row at the same place). */
  | { k: "this"; col: string; sheet?: string }
  /**
   * `from`/`to` are row ids, or a sentinel: `*` = every data row (the whole column, `prijs`
   * or `prijs:aantal`), `@` = the formula's own row (`@jan:@dec`).
   */
  | { k: "range"; col: string; from: string; to: string; col2?: string; sheet?: string }
  | { k: "call"; fn: string; args: Node[] }
  | { k: "unary"; op: "-"; arg: Node }
  | { k: "bin"; op: string; l: Node; r: Node };
