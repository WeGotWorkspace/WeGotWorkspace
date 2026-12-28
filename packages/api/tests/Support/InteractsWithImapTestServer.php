<?php

declare(strict_types=1);

namespace Tests\Support;

/**
 * For tests that talk to the Dovecot IMAP test server. Call
 * `$this->imapTestServer()` first: it skips the test when the server is not
 * reachable, so runs without the compose `imap` profile stay green. With
 * `WGW_TEST_IMAP_REQUIRED=1` (set in CI) an unreachable server fails the
 * test instead, so a broken service cannot hide as a skip.
 *
 * Every start of the server reseeds the same mailboxes ({@see ImapTestSeed});
 * a test that changes mail should use `bob` or restore what it changed.
 */
trait InteractsWithImapTestServer
{
    private static ?bool $imapTestServerReachable = null;

    protected function imapTestServer(): ImapTestServer
    {
        $server = ImapTestServer::fromEnvironment();
        self::$imapTestServerReachable ??= $server->reachable();
        if (self::$imapTestServerReachable) {
            return $server;
        }
        $where = $server->host.':'.$server->tlsPort.'/'.$server->starttlsPort;
        if (getenv('WGW_TEST_IMAP_REQUIRED') === '1') {
            $this->fail('The IMAP test server is not reachable at '.$where.' and WGW_TEST_IMAP_REQUIRED=1.');
        }
        $this->markTestSkipped('IMAP test server not reachable at '.$where.' (docker compose -f compose.dev.yml --profile imap up -d --build --wait dovecot).');
    }
}
