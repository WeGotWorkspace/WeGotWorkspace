import YAML from "yaml";
import { serializeCsv } from "./csv";
import type { YcsvFile } from "./types";

const PREFERRED_KEYS = [
  "ycsv_version",
  "name",
  "description",
  "created",
  "author",
  "header",
  "columns",
  "defs",
  "cells",
  "notes",
  "charts",
];

export function serialize(file: YcsvFile): string {
  const hasHeader = file.hasHeader !== false;
  // §4.1: writers write the flag whenever they write frontmatter.
  const front: Record<string, unknown> = { ...file.frontmatter, header: hasHeader };
  const ordered: Record<string, unknown> = {};
  for (const key of PREFERRED_KEYS) {
    if (key in front) ordered[key] = front[key];
  }
  for (const key of Object.keys(front)) {
    if (!(key in ordered)) ordered[key] = front[key];
  }

  const yamlText = YAML.stringify(ordered, {
    indent: 2,
    lineWidth: 0,
    singleQuote: false,
    nullStr: "",
  });
  const csvText = serializeCsv(hasHeader ? [file.header, ...file.rows] : file.rows);
  return `---\n${yamlText}---\n${csvText}`;
}
