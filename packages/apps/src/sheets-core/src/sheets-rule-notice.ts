import { createContext } from "react";

/** Tells the workspace a rule was deleted: it shows the toast with Undo (provided by the workspace). */
export const SheetsRuleNoticeContext = createContext<((message: string) => void) | undefined>(
  undefined,
);
