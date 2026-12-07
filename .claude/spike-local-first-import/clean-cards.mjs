// usage: node clean-cards.mjs <user> [base] — destroys every contact card of a test user on the own e2e stack.
const user = process.argv[2]; const BASE = process.argv[3] ?? "http://127.0.0.1:5490";
const r = await fetch(`${BASE}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "storybook-dev" }) });
const { access_token } = await r.json();
const H = { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" };
const s = await (await fetch(`${BASE}/api/v1/jmap/session`, { headers: H })).json();
const accountId = Object.values(s.primaryAccounts)[0];
const api = (calls) => fetch(s.apiUrl.startsWith("http") ? s.apiUrl : `${BASE}${s.apiUrl}`, { method: "POST", headers: H, body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:contacts"], methodCalls: calls }) }).then((x) => x.json());
let total = 0;
for (;;) {
  const q = (await api([["ContactCard/query", { accountId, limit: 200 }, "q"]])).methodResponses[0][1];
  if (!q.ids?.length) break;
  await api([["ContactCard/set", { accountId, destroy: q.ids }, "d"]]);
  total += q.ids.length;
}
console.log(`destroyed ${total} cards for ${user}`);
