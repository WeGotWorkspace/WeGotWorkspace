#!/usr/bin/env node
/**
 * CLI name lint (#3088): no two operations or JMAP methods get one command name,
 * no command is also a group, and table hints (rows, columns) name real fields.
 * Reads the manifest from packages/api/scripts/cli-manifest.php on stdin, or from a file.
 *
 *   php packages/api/scripts/cli-manifest.php | node tools/cli-names/lint.mjs
 */
import { readFileSync } from "node:fs";
import { lint } from "./names.mjs";

const manifest = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf8"));
const { rest, jmap, problems, overlaps } = lint(
  manifest.openapi,
  manifest.jmap,
);

const named = rest.commands.filter((c) => c.named).length;
console.log(
  `cli-names: ${rest.commands.length} REST commands (${named} named in the spec), ` +
    `${rest.skipped.length} operations not commands, ${jmap.commands.length} JMAP commands.`,
);
for (const o of overlaps)
  console.log(`  IN REST  wegot ${o.name}  (${o.source}; REST wins)`);
if (problems.length > 0) {
  for (const p of problems) {
    const what = p.rule.startsWith("hint-") ? p.name : `wegot ${p.name}`;
    console.error(`  ${p.rule.toUpperCase()}  ${what}: ${p.detail}`);
  }
  console.error(
    'cli-names: FAILED. Give one of the operations x-wgw-cli: { "name": "..." } in openapi.json, ' +
      "or a JMAP type a name in JmapCliHints; point table hints at fields the answer has. See .agents/skills/api/rest-design.md#cli-names.",
  );
  process.exit(1);
}
console.log("cli-names: OK");
