import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import { temporalImportRule } from "./eslint-temporal-import.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: "module" },
});

const direct = [{ messageId: "direct" }];

ruleTester.run("no-polyfill-import", temporalImportRule, {
  valid: [
    'import { Temporal } from "@/lib/datetime/temporal";',
    'import type { Temporal } from "@/lib/datetime/temporal";',
    'import { Temporal } from "../lib/datetime/temporal";',
    'import { other } from "@js-temporal/polyfill-extra";',
  ],
  invalid: [
    { code: 'import { Temporal } from "@js-temporal/polyfill";', errors: direct },
    { code: 'import type { Temporal } from "@js-temporal/polyfill";', errors: direct },
    { code: 'import "@js-temporal/polyfill/dist/index.esm.js";', errors: direct },
    { code: 'export { Temporal } from "@js-temporal/polyfill";', errors: direct },
    { code: 'export * from "@js-temporal/polyfill";', errors: direct },
    { code: 'const m = await import("@js-temporal/polyfill");', errors: direct },
  ],
});
