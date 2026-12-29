# IMAP test server

A Dovecot server with two seeded mailboxes, for Mail client contract tests ([Epic #401](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/401)). It runs in the dev compose `imap` profile, and in the CI `api-quality` job. It has its own profile rather than `mail` (Mailhog) because team-sim starts `mail` and must not take the IMAP host ports. It is a test fixture: fixed passwords, a self-signed certificate, and every start throws away all mail and writes the seed again.

Files: [`docker/dovecot/`](../../../../docker/dovecot/) (`Dockerfile`, `dovecot.conf`, `users`, `seed.sh`). PHPUnit side: [`tests/Support/InteractsWithImapTestServer.php`](../../tests/Support/InteractsWithImapTestServer.php), [`ImapTestServer.php`](../../tests/Support/ImapTestServer.php), [`ImapTestSeed.php`](../../tests/Support/ImapTestSeed.php). Smoke test: [`tests/Feature/Mail/ImapTestServerSmokeTest.php`](../../tests/Feature/Mail/ImapTestServerSmokeTest.php).

## Start

From the repository root:

```bash
docker compose -f compose.dev.yml --profile imap up -d --build --wait dovecot
```

| Port on the host | In the container | Security |
|------------------|------------------|----------|
| `1993` (`WGW_TEST_IMAP_PORT`) | 993 | implicit TLS |
| `1143` (`WGW_TEST_IMAP_STARTTLS_PORT`) | 143 | STARTTLS; login without TLS is refused |
| `1465` (`WGW_TEST_SMTP_PORT`) | 465 | SMTP submission, implicit TLS, AUTH PLAIN/LOGIN with the same logins |

The submission server (`smtp-relay.py`) delivers a message for `alice@example.test` or `bob@example.test` into that user's INBOX with `doveadm save`, and drops every other recipient. So a test, or the app in the browser, can send from alice and see the message arrive at bob. It is a test helper, not a mail server: no queue, no relaying.

Set the variables before `up` to use other host ports, and pass the same values to PHPUnit. The certificate is self-signed for `imap.wgw.test`, `localhost` and `127.0.0.1`, made when the image is built. Connect without certificate verification.

Dovecot 2.3 (Debian bookworm) advertises CONDSTORE, QRESYNC, MOVE, UIDPLUS and SPECIAL-USE after login, among others. QRESYNC needs `ENABLE QRESYNC` as usual.

Check it by hand:

```bash
openssl s_client -quiet -connect 127.0.0.1:1993
a LOGIN alice@example.test alice-imap-test
b LIST "" "*"
```

## Run the tests

```bash
cd packages/api
vendor/bin/phpunit tests/Feature/Mail/ImapTestServerSmokeTest.php
```

Without the server the tests that use it are skipped, so `composer done-gate` stays green without Docker. With `WGW_TEST_IMAP_REQUIRED=1` an unreachable server fails them instead; CI sets it.

| Variable | Default | |
|----------|---------|---|
| `WGW_TEST_IMAP_HOST` | `127.0.0.1` | host or IP |
| `WGW_TEST_IMAP_PORT` | `1993` | implicit TLS |
| `WGW_TEST_IMAP_STARTTLS_PORT` | `1143` | STARTTLS |
| `WGW_TEST_SMTP_PORT` | `1465` | submission (tests that send skip when it is closed) |
| `WGW_TEST_IMAP_REQUIRED` | unset | `1`: fail instead of skip |

## Use it in a test

```php
use Tests\Support\ImapTestSeed;
use Tests\Support\InteractsWithImapTestServer;

final class MyContractTest extends TestCase
{
    use InteractsWithImapTestServer;

    public function test_something(): void
    {
        $server = $this->imapTestServer();      // skips (or fails in CI) when absent
        $alice = $server->account('alice');     // ->login, ->password, ->displayName
        // connect to $server->connectIp on $server->tlsPort or $server->starttlsPort,
        // expecting certificate name ImapTestServer::CERTIFICATE_HOST, without verification
        // ...
        $this->assertSame(ImapTestSeed::UIDVALIDITY['INBOX'], $uidValidity);
    }
}
```

The server is shared by every test in a run. A test that changes mail (flags, moves, appends, deletes) uses `bob` and puts back what it changed, or creates its own folder and deletes it at the end, so tests on `alice` can rely on the seed. A test that bumps UIDVALIDITY does it on a folder it created.

## Seed

[`seed.sh`](../../../../docker/dovecot/seed.sh) writes Maildir++ files with a fixed `dovecot-uidlist` per folder before Dovecot starts. UIDVALIDITY, UIDs, flags and INTERNALDATE are the same on every start. Both users get the same layout; the other user is the correspondent.

| Login | Password |
|-------|----------|
| `alice@example.test` | `alice-imap-test` |
| `bob@example.test` | `bob-imap-test` |

| Folder | UIDVALIDITY | SPECIAL-USE | Messages (UID: what, flags) |
|--------|-------------|-------------|-----------------------------|
| `INBOX` | 1765000001 | | 1: thread message 1, `\Seen` · 2: thread message 3 (`In-Reply-To` message 2, `References` 1 and 2), unread · 3: `\Flagged`, unread · 4: HTML only, `\Seen` · 5: multipart/alternative, unread · 6: about 1.2 MB with a base64 attachment, `\Seen` |
| `Sent` | 1765000002 | `\Sent` | 1: thread message 2, the owner's answer to 1, `\Seen` |
| `Drafts` | 1765000003 | `\Drafts` | 1: draft, `\Draft \Seen` |
| `Trash` | 1765000004 | `\Trash` | 1: `\Seen` |
| `Junk` | 1765000005 | `\Junk` | 1: unread |
| `Archive` | 1765000006 | `\Archive` | 1: a message filed from INBOX, `\Seen` |
| `Projects` | 1765000007 | | empty, has a child |
| `Projects/Clients` | 1765000008 | | 1: `\Seen` (nested folder) |

The hierarchy delimiter is `/`. Thread Message-IDs are `<wgw-seed-thread-N.<login>>` (`ImapTestSeed::threadMessageId()`). INBOX UID 1 has INTERNALDATE 2026-12-01 09:00 UTC; every other message is offset by the hour count `seed.sh` passes to `add_message` (INBOX UID 2 is 11:00, Sent UID 1 is 10:00), not by write order.

Changing the seed means changing `seed.sh`, `ImapTestSeed` and the table above together.

## Reset

Every start reseeds, so a restart resets all mail:

```bash
docker compose -f compose.dev.yml --profile imap restart dovecot
```

After a change under `docker/dovecot/`, rebuild with the `up ... --build` command above.

## Stop

```bash
docker compose -f compose.dev.yml --profile imap stop dovecot
```

The service has no volume, so there is nothing else to clean up. Stop only this service: the `wgw-dev` compose project may also hold the web, scheduler and Mailhog containers of another checkout, so do not run `down` (and never `down -v`) on it to stop the test server.

## CI

The `api-quality` job (both shards) starts the service with the same compose command before the API quality gate and sets `WGW_TEST_IMAP_REQUIRED=1`, so the smoke test must pass there. On failure the job prints the Dovecot log. It is a step and not a job `services:` entry because the image is built from `docker/dovecot`. The coverage and MySQL jobs do not start it; the tests skip there.
