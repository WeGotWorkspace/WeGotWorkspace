// Perf re-measure (#3263): connect admin's Mail to the local test Dovecot's alice mailbox,
// after `php packages/api/scripts/seed-dev-big-mailbox.php alice@example.test alice-imap-test 5000 30`.
// Measurement only. Needs WGW_IMIP_ALLOW_PRIVATE_HOSTS=true in packages/api/.env.
import { test, expect } from "@playwright/test";
import { api, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";

const HOST = process.env.SPIKE_IMAP_HOST ?? "127.0.0.1";
test("connect admin mail to alice", async () => {
  const res = await api(OWNER, "PUT", "/mail/account", {
    name: "Alice Example",
    email: "alice@example.test",
    imap: { host: HOST, port: 1993, security: "ssl", username: "alice@example.test", password: "alice-imap-test" },
    smtp: { host: HOST, port: 1465, security: "ssl", username: null, password: null },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  const s = await api(OWNER, "GET", "/jmap/session");
  console.log("[seed-mail] primary mail account", (s.json as { primaryAccounts: Record<string, string> }).primaryAccounts["urn:ietf:params:jmap:mail"]);
});
