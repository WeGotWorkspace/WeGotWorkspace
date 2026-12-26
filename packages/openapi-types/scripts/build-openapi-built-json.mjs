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

/**
 * Paths typegen keeps although `openapi.json` does not define them yet: operations
 * the web app already calls on an integration branch before they ship. Keep this
 * list short and remove a path once it lands in the contract. Everything else that
 * is only in the built file is a retired operation and is dropped on the next build.
 */
export const UNSHIPPED_PATHS = new Set([]);

export function mergePathsFromSource(baseDoc, sourceDoc) {
  const sourcePaths = sourceDoc.paths;
  if (!sourcePaths || typeof sourcePaths !== "object" || Array.isArray(sourcePaths)) {
    return;
  }

  const isPathItem = (item) => Boolean(item) && typeof item === "object" && !Array.isArray(item);
  const builtPaths = baseDoc.paths ?? {};
  baseDoc.paths = {};
  // Keep the built order so a regenerated file only shows real changes.
  for (const [pathKey, pathItem] of Object.entries(builtPaths)) {
    if (Object.hasOwn(sourcePaths, pathKey)) {
      if (isPathItem(sourcePaths[pathKey])) {
        // The contract source wins for every path it defines (requestBody, responses, etc.).
        baseDoc.paths[pathKey] = sourcePaths[pathKey];
      }
    } else if (UNSHIPPED_PATHS.has(pathKey)) {
      baseDoc.paths[pathKey] = pathItem;
    }
  }
  for (const [pathKey, pathItem] of Object.entries(sourcePaths)) {
    if (isPathItem(pathItem) && !Object.hasOwn(baseDoc.paths, pathKey)) {
      baseDoc.paths[pathKey] = pathItem;
    }
  }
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
 * `paths` mirror `openapi/openapi.json`, plus `UNSHIPPED_PATHS`. Laravel merges `openapi.json` and `openapi/schemas/**` the same way (OpenApiSpecSource); this file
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
