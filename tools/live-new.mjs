#!/usr/bin/env node
/**
 * `pnpm run live:new -- <Name> --types TypeA,TypeB [--dry-run]`
 *
 * Scaffolds a live source (Epic #2525, `.agents/skills/live-source/SKILL.md`):
 * the server class, its line in the registry, the client declaration and the
 * row in the server conformance test. The new source fails the conformance
 * tests until the state, the write row and the golden timeline are real.
 * `<Name>` is PascalCase and names the source: `Dashboard` gives
 * `DashboardPushSource` on the server and `Dashboard` in `LIVE_SOURCES`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const dryRun = args.includes("--dry-run");
const typesFlag = args.indexOf("--types");
const name = args.find((arg) => !arg.startsWith("--") && args[typesFlag + 1] !== arg);
const types = typesFlag >= 0 ? (args[typesFlag + 1] ?? "").split(",").filter(Boolean) : [];

if (!name || !/^[A-Z][A-Za-z0-9]+$/.test(name) || types.length === 0) {
  console.error("Usage: pnpm run live:new -- <PascalName> --types TypeA,TypeB [--dry-run]");
  process.exit(2);
}
if (!types.every((type) => /^[A-Z][A-Za-z]+$/.test(type))) {
  console.error("Push types are PascalCase names such as `Task` or `ThreadEntry`.");
  process.exit(2);
}

const key = name.toLowerCase();
const server = join(ROOT, "packages/api/app/Services/Jmap/Push/Sources", `${name}PushSource.php`);
const provider = join(ROOT, "packages/api/app/Providers/WgwServiceProvider.php");
const sources = join(ROOT, "packages/apps/src/lib/live/sources.ts");
const conformance = join(ROOT, "packages/api/tests/Feature/Jmap/PushSourceConformanceTest.php");
const phpTypes = types.map((type) => `'${type}'`).join(", ");
const tsTypes = types.map((type) => `"${type}"`).join(", ");

const edits = [];
function edit(file, change) {
  const before = readFileSync(file, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`Could not place the change in ${file}`);
  edits.push([file, after]);
}

if (existsSync(server)) throw new Error(`${server} exists already`);
if (readFileSync(sources, "utf8").includes(`  ${name}: {`)) throw new Error(`${name} is declared already`);

const phpClass = `<?php

declare(strict_types=1);

namespace App\\Services\\Jmap\\Push\\Sources;

use App\\Services\\Jmap\\Push\\PushState;
use App\\Services\\Jmap\\Push\\PushStateContext;

/**
 * TODO: say what wakes this source and what the state is made of.
 * The state must come from the same code as the pull, and cost O(what the user can see).
 */
final class ${name}PushSource extends AbstractPushSource
{
    public function name(): string
    {
        return '${key}';
    }

    public function types(): array
    {
        return [${phpTypes}];
    }

    public function state(PushStateContext $context): PushState
    {
        throw new \\LogicException('TODO: read the state for ${key} from the same code as its pull.');
    }

    public function stateSource(): string
    {
        return 'TODO: what the state is made of';
    }

    public function note(): string
    {
        return 'TODO: what the type is and what the client does with the wake';
    }
}
`;

edit(provider, (text) =>
  text
    .replace(
      /(use App\\Services\\Jmap\\Push\\Sources\\ThreadEntriesPushSource;\n)/,
      `$1use App\\Services\\Jmap\\Push\\Sources\\${name}PushSource;\n`,
    )
    .replace(/(private const PUSH_SOURCES = \[[\s\S]*?)(\n    \];)/, `$1\n        ${name}PushSource::class,$2`),
);
edit(sources, (text) =>
  text.replace(
    /(const LIVE_PULL_SOURCES = \{[\s\S]*?)(\n\} as const)/,
    `$1\n  ${name}: { pushTypes: [${tsTypes}], coalesce: { minGapMs: 0 } },$2`,
  ),
);
edit(conformance, (text) =>
  text
    .replace(/(private const WRITES = \[\n\s+[^\]]*?,)(\n    \];)/, `$1 '${key}',$2`)
    .replace(
      /(\n        \];\n    \}\n\n    private function addCardFor)/,
      `\n            '${key}' => [fn () => throw new \\LogicException('TODO: a write that must move ${key}'), ['bob']],$1`,
    ),
);

if (dryRun) {
  console.log(`would write ${server}\n${phpClass}`);
  for (const [file] of edits) console.log(`would edit ${file}`);
} else {
  writeFileSync(server, phpClass);
  for (const [file, text] of edits) writeFileSync(file, text);
  console.log(`Created ${name}PushSource and declared ${name}. Next: fill in the TODOs, record the type in the golden timeline, run the two conformance tests, then \`php artisan wgw:jmap-push:docs\`.`);
}
