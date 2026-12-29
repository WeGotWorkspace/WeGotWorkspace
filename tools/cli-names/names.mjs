/**
 * Command names for the `wegot` CLI, derived from what the server describes (#3088).
 *
 * The CLI keeps no list of endpoints. Every OpenAPI operation and every JMAP method
 * becomes a command by the rules below. The server's description says otherwise
 * only where a derived name reads badly:
 *
 *   OpenAPI operation  x-wgw-cli: false              not a command (sign-in plumbing, protocols)
 *                      x-wgw-cli: { name: "a b" }    this exact command path
 *                      x-wgw-cli: { columns, rows }  table hints, no effect on the name
 *   JMAP type          session capability https://wegotworkspace.org/jmap/methods, `cli`:
 *                      { name: "calendars events" }, { hidden: true }
 *
 * This module only names commands. Flags and running a command belong to the CLI
 * package, which imports these rules so they exist once.
 */

const METHODS = ["get", "post", "put", "patch", "delete"];

/** Words that are noise in a command name: the main collection of an app. */
const DROP_SEGMENTS = new Set(["items"]);

/** JMAP verbs with a command of their own; any other verb is called by name. */
const JMAP_STANDARD_VERBS = new Set([
  "query",
  "get",
  "set",
  "changes",
  "queryChanges",
]);

/** @param {string} s */
export function kebab(s) {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s.]+/g, "-")
    .toLowerCase();
}

/** @param {string} s */
function plural(s) {
  if (s.endsWith("y")) return `${s.slice(0, -1)}ies`;
  if (s.endsWith("s")) return s;
  return `${s}s`;
}

/**
 * @param {any} doc
 * @param {any} schema
 * @param {number} [depth]
 * @returns {any}
 */
function resolveRef(doc, schema, depth = 0) {
  if (!schema || depth > 8) return schema;
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.replace("#/components/schemas/", "");
    return resolveRef(doc, doc.components?.schemas?.[name], depth + 1);
  }
  return schema;
}

/** @param {any} schema */
function typeOf(schema) {
  return Array.isArray(schema?.type)
    ? schema.type.find((t) => t !== "null")
    : schema?.type;
}

/** A 200/201 answer that is an array, or an object whose one array holds objects, is a list. */
function returnsList(doc, op) {
  const ok = op?.responses?.["200"] ?? op?.responses?.["201"];
  const schema = resolveRef(doc, ok?.content?.["application/json"]?.schema);
  if (!schema) return false;
  if (typeOf(schema) === "array") return true;
  const arrays = Object.values(schema.properties ?? {}).filter((p) => {
    const r = resolveRef(doc, p);
    return (
      typeOf(r) === "array" && typeOf(resolveRef(doc, r?.items)) === "object"
    );
  });
  return arrays.length === 1;
}

/**
 * @param {string} url
 * @param {string} method
 * @param {any} doc
 * @returns {string[]}
 */
export function restName(url, method, doc) {
  const segs = url.split("/").filter(Boolean);
  const isParam = (/** @type {string} */ s) => s.startsWith("{");
  const statics = segs.filter((s) => !isParam(s)).map(kebab);
  const last = segs[segs.length - 1] ?? "";
  const methods = Object.keys(doc.paths[url] ?? {});
  const depth = url.split("/").length;
  const hasItemChild = Object.keys(doc.paths).some(
    (p) => p.startsWith(`${url}/{`) && p.split("/").length === depth + 1,
  );

  let noun = statics;
  let verb;
  if (isParam(last)) {
    verb = {
      get: "get",
      patch: "update",
      put: "set",
      delete: "delete",
      post: "create",
    }[method];
  } else if (method === "get") {
    verb =
      hasItemChild || returnsList(doc, doc.paths[url].get) ? "list" : "get";
  } else if (method === "post") {
    if (hasItemChild || methods.includes("get")) verb = "create";
    else {
      // A POST to a path nobody GETs is an action: /projects/{projectId}/archive -> projects archive.
      verb = statics[statics.length - 1];
      noun = statics.slice(0, -1);
    }
  } else {
    verb = { put: "set", patch: "update", delete: "delete" }[method];
  }
  noun = noun.filter((s, i) => !(DROP_SEGMENTS.has(s) && i > 0));
  return [...noun, verb];
}

/**
 * Every OpenAPI operation that is a command, with its name.
 *
 * @param {any} doc
 * @returns {{ commands: { name: string, source: string, named: boolean }[], skipped: { source: string, why: string }[] }}
 */
export function restCommands(doc) {
  const commands = [];
  const skipped = [];
  for (const [url, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const source = `${method.toUpperCase()} ${url}`;
      const cli = op["x-wgw-cli"];
      const access = op["x-wgw-access"] ?? "user";
      if (cli === false) {
        skipped.push({ source, why: "x-wgw-cli: false" });
        continue;
      }
      if (!cli?.name && (access === "guest" || access === "guest-only")) {
        skipped.push({ source, why: `x-wgw-access: ${access}` });
        continue;
      }
      const named = typeof cli?.name === "string";
      const path = named
        ? cli.name.trim().split(/\s+/)
        : restName(url, method, doc);
      commands.push({ name: path.join(" "), source, named });
    }
  }
  return { commands, skipped };
}

/**
 * Every JMAP method that is a command, from the session's method list and hints.
 *
 * @param {{ methods: Record<string, string>, cli?: Record<string, { name?: string, hidden?: boolean }> }} list
 * @returns {{ commands: { name: string, source: string }[], skipped: string[] }}
 */
export function jmapCommands(list) {
  /** @type {Map<string, Set<string>>} */
  const byType = new Map();
  for (const name of Object.keys(list.methods ?? {})) {
    const [type, verb] = name.split("/");
    if (!byType.has(type)) byType.set(type, new Set());
    byType.get(type)?.add(verb);
  }
  const commands = [];
  const skipped = [];
  for (const [type, verbs] of byType) {
    const hint = list.cli?.[type] ?? {};
    if (hint.hidden) {
      skipped.push(`${type}/* (hidden by server hint)`);
      continue;
    }
    const group = hint.name
      ? hint.name.trim().split(/\s+/)
      : [plural(kebab(type))];
    const add = (/** @type {string} */ verb, /** @type {string} */ method) =>
      commands.push({
        name: [...group, verb].join(" "),
        source: `${type}/${method}`,
      });
    if (verbs.has("query") || verbs.has("get"))
      add("list", verbs.has("query") ? "query" : "get");
    if (verbs.has("get")) add("get", "get");
    if (verbs.has("set")) {
      add("create", "set");
      add("update", "set");
      add("delete", "set");
    }
    if (verbs.has("changes")) add("changes", "changes");
    for (const verb of verbs) {
      if (!JMAP_STANDARD_VERBS.has(verb)) add(kebab(verb), verb);
    }
    if (verbs.has("queryChanges"))
      skipped.push(`${type}/queryChanges (sync plumbing)`);
  }
  return { commands, skipped };
}

/**
 * The schema at a dotted path inside `schema`, or why there is none: a missing
 * field, or one marked deprecated (it goes away, so a hint may not lean on it).
 *
 * @param {any} doc
 * @param {any} schema
 * @param {string} path
 * @returns {{ schema?: any, why?: string }}
 */
function schemaAt(doc, schema, path) {
  let here = schema;
  for (const key of path.split(".")) {
    const prop = properties(doc, here)[key];
    if (!prop) return { why: `the answer has no "${path}"` };
    if (prop.deprecated) return { why: `"${path}" is deprecated` };
    here = resolveRef(doc, prop);
  }
  return { schema: here };
}

/** Properties of an object schema, allOf parts merged. */
function properties(doc, schema) {
  const s = resolveRef(doc, schema);
  if (!s) return {};
  return Object.assign(
    {},
    ...(s.allOf ?? []).map((/** @type {any} */ part) => properties(doc, part)),
    s.properties ?? {},
  );
}

/** The row schema of a list answer: its items, or the items of its one array field. */
function rowSchema(doc, schema) {
  const s = resolveRef(doc, schema);
  if (typeOf(s) === "array") return resolveRef(doc, s.items);
  const arrays = Object.values(properties(doc, s))
    .filter((p) => !p.deprecated)
    .map((p) => resolveRef(doc, p))
    .filter((p) => typeOf(p) === "array");
  return arrays.length === 1 ? resolveRef(doc, arrays[0].items) : undefined;
}

/**
 * Table hints that name fields the answer does not have (#3088): `rows` must reach
 * a field that is there and not deprecated, `columns` must be properties of the row.
 * JMAP column hints are checked where the spec has a schema for the type.
 *
 * @param {any} doc
 * @param {{ cli?: Record<string, any> }} jmap
 */
function hintProblems(doc, jmap) {
  const problems = [];
  const missingColumns = (
    /** @type {any} */ row,
    /** @type {string[]} */ cols,
  ) => {
    const props = properties(doc, row);
    return cols.filter((c) => !(c in props));
  };
  for (const [url, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const cli = item?.[method]?.["x-wgw-cli"];
      if (!cli || typeof cli !== "object") continue;
      if (!cli.rows && !cli.columns) continue;
      const source = `${method.toUpperCase()} ${url}`;
      const ok =
        item[method].responses?.["200"] ?? item[method].responses?.["201"];
      const answer = ok?.content?.["application/json"]?.schema;
      let row;
      if (cli.rows) {
        const at = schemaAt(doc, answer, cli.rows);
        if (at.why) {
          problems.push({
            rule: "hint-rows",
            name: source,
            detail: `x-wgw-cli rows: ${at.why}`,
          });
          continue;
        }
        row = resolveRef(doc, at.schema?.items);
      } else {
        row = rowSchema(doc, answer);
      }
      if (!row || !cli.columns) continue;
      const missing = missingColumns(row, cli.columns);
      if (missing.length > 0) {
        problems.push({
          rule: "hint-columns",
          name: source,
          detail: `x-wgw-cli columns the row does not have: ${missing.join(", ")}`,
        });
      }
    }
  }
  for (const [type, hint] of Object.entries(jmap.cli ?? {})) {
    const schema = doc.components?.schemas?.[type];
    if (!schema || !hint?.columns) continue;
    const missing = missingColumns(schema, hint.columns);
    if (missing.length > 0) {
      problems.push({
        rule: "hint-columns",
        name: type,
        detail: `JmapCliHints columns ${type} does not have: ${missing.join(", ")}`,
      });
    }
  }
  return problems;
}

/**
 * Names that clash, and table hints that point at nothing. REST and JMAP are
 * checked apart: a JMAP command whose name REST already has is not an error,
 * REST wins and the overlap is listed.
 *
 * @param {any} doc
 * @param {{ methods: Record<string, string>, cli?: Record<string, any> }} jmap
 */
export function lint(doc, jmap) {
  const rest = restCommands(doc);
  const j = jmapCommands(jmap);
  const problems = [];

  for (const [label, commands] of [
    ["REST", rest.commands],
    ["JMAP", j.commands],
  ]) {
    /** @type {Map<string, string[]>} */
    const byName = new Map();
    for (const c of commands)
      byName.set(c.name, [...(byName.get(c.name) ?? []), c.source]);
    for (const [name, sources] of byName) {
      if (sources.length > 1) {
        problems.push({
          rule: "one-name",
          name,
          detail: `${label}: ${sources.join(", ")}`,
        });
      }
      const child = [...byName.keys()].find((k) => k.startsWith(`${name} `));
      if (child) {
        problems.push({
          rule: "not-a-group",
          name,
          detail: `${label} ${sources[0]} is a command, and also the group of "${child}"`,
        });
      }
    }
  }

  // Either way round: the same name, a JMAP command that is a REST group, or a REST
  // command that is a JMAP group.
  const restNames = rest.commands.map((c) => c.name);
  const overlaps = j.commands
    .filter((c) =>
      restNames.some(
        (n) =>
          n === c.name ||
          n.startsWith(`${c.name} `) ||
          c.name.startsWith(`${n} `),
      ),
    )
    .map((c) => ({ name: c.name, source: c.source }));

  problems.push(...hintProblems(doc, jmap));

  return { rest, jmap: j, problems, overlaps };
}
