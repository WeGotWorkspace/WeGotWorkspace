import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(packageRoot, "../..");
const sourcePath = path.resolve(repoRoot, "packages/api/openapi/openapi.json");
const schemasDir = path.resolve(repoRoot, "packages/api/openapi/schemas");
const outputPath = path.resolve(packageRoot, "generated/openapi.built.json");

function collectSchemaJsonFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }

  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSchemaJsonFiles(entryPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(entryPath);
    }
  }

  return files.sort((a, b) => a.localeCompare(b));
}

function loadModularSchemas() {
  const merged = {};

  for (const filePath of collectSchemaJsonFiles(schemasDir)) {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Modular schema file must be a JSON object: ${filePath}`);
    }

    for (const [name, schema] of Object.entries(parsed)) {
      if (Object.prototype.hasOwnProperty.call(merged, name)) {
        throw new Error(`Duplicate schema name "${name}" in ${filePath}`);
      }
      merged[name] = schema;
    }
  }

  return merged;
}

function mergePathsFromSource(baseDoc, sourceDoc) {
  const sourcePaths = sourceDoc.paths;
  if (!sourcePaths || typeof sourcePaths !== "object" || Array.isArray(sourcePaths)) {
    return;
  }

  baseDoc.paths ??= {};
  for (const [pathKey, pathItem] of Object.entries(sourcePaths)) {
    if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) {
      continue;
    }

    // Contract source wins for every path it defines (requestBody, responses, etc.).
    baseDoc.paths[pathKey] = pathItem;
  }

  // Paths that exist only in the built file are kept. openapi.json omits unshipped
  // and retired operations (mail, legacy drive/meet) that typegen still emits.
  // Deleting every built path absent from the source would drop those on the next run.
  // When an operation leaves both contracts, delete its built path by hand, then typegen.
}

function mergeComponentsFromSource(baseDoc, sourceDoc) {
  const sourceComponents = sourceDoc.components;
  if (!sourceComponents || typeof sourceComponents !== "object" || Array.isArray(sourceComponents)) {
    return;
  }

  baseDoc.components ??= {};
  for (const section of ["parameters", "responses", "headers"]) {
    const sourceSection = sourceComponents[section];
    if (!sourceSection || typeof sourceSection !== "object" || Array.isArray(sourceSection)) {
      continue;
    }

    baseDoc.components[section] = {
      ...(baseDoc.components[section] ?? {}),
      ...sourceSection,
    };
  }
}

/**
 * Resolve the OpenAPI document used for TypeScript typegen.
 *
 * Contract-only mode: the enriched `openapi.built.json` is committed. The legacy
 * PHP `OpenApiDocument::build()` path was removed with the runtime.
 *
 * Modular schema fragments under `openapi/schemas/` are merged into
 * `components.schemas` on each build so domain types stay maintainable without
 * editing the monolithic built file by hand.
 *
 * New path entries from `openapi/openapi.json` are merged into `paths` when
 * missing from the built spec. Laravel merges `openapi.json` and `openapi/schemas/**` the same way (OpenApiSpecSource); this file
 * is the typegen input.
 */
export function buildOpenApiBuiltJson() {
  mkdirSync(path.dirname(outputPath), { recursive: true });

  let baseDoc;
  if (existsSync(outputPath)) {
    baseDoc = JSON.parse(readFileSync(outputPath, "utf8"));
  } else if (existsSync(sourcePath)) {
    copyFileSync(sourcePath, outputPath);
    baseDoc = JSON.parse(readFileSync(outputPath, "utf8"));
  } else {
    throw new Error(`Missing OpenAPI source: ${sourcePath}`);
  }

  if (existsSync(sourcePath)) {
    const sourceDoc = JSON.parse(readFileSync(sourcePath, "utf8"));
    mergePathsFromSource(baseDoc, sourceDoc);
    mergeComponentsFromSource(baseDoc, sourceDoc);
  }

  const modularSchemas = loadModularSchemas();
  if (Object.keys(modularSchemas).length === 0) {
    return outputPath;
  }

  baseDoc.components ??= {};
  baseDoc.components.schemas ??= {};
  baseDoc.components.schemas = {
    ...baseDoc.components.schemas,
    ...modularSchemas,
  };

  writeFileSync(outputPath, `${JSON.stringify(baseDoc, null, 4)}\n`, "utf8");
  return outputPath;
}

if (import.meta.url === new URL(process.argv[1], "file://").href) {
  const filePath = buildOpenApiBuiltJson();
  process.stdout.write(`Wrote ${filePath}\n`);
}
