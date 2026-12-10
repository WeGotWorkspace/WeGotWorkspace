#!/usr/bin/env node
// Seed the perf-baseline demo content on the local stack (admin + member, dev-install users).
// Drive: 40 files in 4 folders; Docs: a medium Markdown doc (~2,500 words); Sheets: a 400×10 .ycsv
// with formulas; Chat: 150 messages in the Team channel from admin and member.
import { randomBytes } from "node:crypto";

const API = process.env.API ?? "http://127.0.0.1:9871";
const PW = "storybook-dev";
const basic = (u) => `Basic ${Buffer.from(`${u}:${PW}`).toString("base64")}`;

async function token(u) {
  const r = await fetch(`${API}/api/v1/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: u, password: PW }),
  });
  return (await r.json()).access_token;
}
const enc = (p) => p.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
async function dav(method, p, body, type) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${API}/files/${enc(p)}`, {
      method,
      headers: { Authorization: basic("admin"), ...(type ? { "Content-Type": type } : {}) },
      body,
    });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, 1500)); continue; }
    if (!r.ok && !(method === "MKCOL" && r.status === 405)) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
    return r;
  }
  throw new Error(`${method} ${p}: still rate-limited (429) after 10 tries`);
}

const words = "team budget review quarter plan launch design customer feedback release offline sync calendar meeting notes draft roadmap metrics hiring office travel invoice partner contract support".split(" ");
const w = (n, s = 0) => Array.from({ length: n }, (_, i) => words[(i * 7 + s) % words.length]).join(" ");

function mediumDoc() {
  const parts = ["# Quarterly planning — perf baseline document\n"];
  for (let s = 1; s <= 12; s++) {
    parts.push(`## Section ${s}: ${w(3, s)}\n`);
    for (let p = 0; p < 3; p++) parts.push(`${w(60, s * 3 + p)}.\n`);
    parts.push(`- ${w(6, s)}\n- ${w(8, s + 1)}\n- ${w(5, s + 2)}\n`);
    if (s % 4 === 0) {
      parts.push("| Item | Owner | Status |\n|---|---|---|");
      for (let r = 0; r < 6; r++) parts.push(`| ${w(2, r + s)} | ${w(1, r)} | ${r % 2 ? "done" : "open"} |`);
      parts.push("");
    }
  }
  return parts.join("\n");
}

function mediumSheet() {
  const cols = ["date", "region", "product", "units", "price", "revenue", "cost", "margin", "owner", "note"];
  const head = `---\nsheets:\n  - ref: Sales\n    header: true\n    columns:\n${cols.map((c) => `      - ref: ${c}`).join("\n")}\n---\n`;
  const rows = [cols.join(",")];
  for (let i = 1; i <= 400; i++) {
    const d = `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`;
    rows.push([d, words[i % 5], words[(i * 3) % words.length], (i * 13) % 97, ((i * 7) % 50) + 5,
      "=@units*@price", ((i * 11) % 400) + 10, "=@revenue-@cost", i % 2 ? "admin" : "member", w(4, i)].join(","));
  }
  return `${head}${rows.join("\n")}\n`;
}

const ulidChars = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function ulid(t) {
  let ts = "";
  for (let i = 0, n = t; i < 10; i++, n = Math.floor(n / 32)) ts = ulidChars[n % 32] + ts;
  const r = [...randomBytes(16)].map((b) => ulidChars[b % 32]).join("");
  return ts + r;
}

async function main() {
  for (const f of ["Projects", "Finance", "Photos", "Archive"]) await dav("MKCOL", `users/admin/${f}`);
  for (let i = 0; i < 40; i++) {
    const folder = ["Projects", "Finance", "Photos", "Archive"][i % 4];
    await dav("PUT", `users/admin/${folder}/file-${String(i).padStart(2, "0")}-${words[i % words.length]}.txt`, `${w(40, i)}\n`, "text/plain");
  }
  for (let i = 0; i < 12; i++) await dav("PUT", `users/admin/note-${i}-${words[i]}.md`, `# ${w(3, i)}\n\n${w(50, i)}\n`, "text/markdown");
  await dav("PUT", "users/admin/Quarterly plan.md", mediumDoc(), "text/markdown; charset=utf-8");
  await dav("PUT", "users/admin/Sales 2026.ycsv", mediumSheet(), "text/plain; charset=utf-8");

  const tok = { admin: await token("admin"), member: await token("member") };
  const list = await (await fetch(`${API}/api/v1/chat/channels`, { headers: { Authorization: `Bearer ${tok.admin}` } })).json();
  const ch = list.list.find((c) => c.isDefault) ?? list.list[0];
  const t0 = Date.now() - 150 * 60_000;
  for (let i = 0; i < 150; i++) {
    const u = i % 3 ? "admin" : "member";
    const r = await fetch(`${API}/api/v1/chat/channels/${ch.id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok[u]}`, "content-type": "application/json" },
      body: JSON.stringify({ id: ulid(t0 + i * 60_000), body: `${w(8 + (i % 20), i)} #${i}` }),
    });
    if (!r.ok) throw new Error(`message ${i}: ${r.status} ${await r.text()}`);
  }
  console.log(JSON.stringify({ channel: ch.id, doc: "users/admin/Quarterly plan.md", sheet: "users/admin/Sales 2026.ycsv" }));
}
main().catch((e) => { console.error(e); process.exit(1); });
