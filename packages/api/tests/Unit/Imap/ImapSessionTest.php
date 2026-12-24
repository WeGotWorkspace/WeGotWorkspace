<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakeImapServer;

final class ImapSessionTest extends TestCase
{
    use ImapTestEndpoint;

    public function test_capabilities_are_asked_after_login_never_taken_from_the_greeting(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);

        $this->assertTrue($client->hasCapability('condstore'));
        $this->assertFalse($client->hasCapability('AUTH=PLAIN'), 'greeting-only capabilities are not kept');
        $client->capabilities();
        $this->assertSame(['LOGIN "organizer@example.test" "***"', 'CAPABILITY'], $server->verbs(), 'asked once');
    }

    public function test_capabilities_in_the_login_reply_save_a_round_trip(): void
    {
        $server = $this->dovecot();
        $server->capabilitiesOnLogin = true;
        $client = $this->loggedIn($server);

        $this->assertTrue($client->hasCapability('MOVE'));
        $this->assertSame(['LOGIN "organizer@example.test" "***"'], $server->verbs());
    }

    public function test_capabilities_before_login_are_refused(): void
    {
        $this->expectException(ImapException::class);

        (new ImapClient(new FakeImapServer))->capabilities();
    }

    public function test_logindisabled_after_login_does_not_undo_the_login(): void
    {
        $server = $this->cyrus();
        $client = $this->loggedIn($server);

        $this->assertTrue($client->hasCapability('LOGINDISABLED'));
        $this->assertSame(1, $client->select('INBOX')->uidValidity);
    }

    public function test_enable_qresync_when_offered(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);

        $this->assertTrue($client->enableQresync());
        $this->assertTrue($client->isEnabled('qresync'));
        $this->assertSame('ENABLE QRESYNC', $server->verbs()[2]);
    }

    public function test_enable_after_a_folder_is_open_is_refused(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $this->expectExceptionMessage('ENABLE must come before a folder is opened.');
        $client->enableQresync();
    }

    public function test_enable_sends_nothing_when_the_extension_or_enable_is_missing(): void
    {
        $server = new FakeImapServer;
        $server->capabilities = 'IMAP4rev1 ENABLE CONDSTORE';
        $client = $this->loggedIn($server);
        $this->assertFalse($client->enableQresync());

        $server = new FakeImapServer;
        $server->capabilities = 'IMAP4rev1 QRESYNC';
        $client = $this->loggedIn($server);
        $this->assertFalse($client->enableQresync());

        $this->assertNotContains('ENABLE QRESYNC', $server->verbs());
    }

    public function test_enable_counts_only_what_the_server_confirms(): void
    {
        $server = $this->dovecot();
        $server->capabilities = 'IMAP4rev1 ENABLE QRESYNC';
        $client = $this->loggedIn($server);
        $client->capabilities();
        $server->capabilities = 'IMAP4rev1 ENABLE'; // listed QRESYNC, then does not enable it

        $this->assertSame([], $client->enable(['QRESYNC']));
        $this->assertContains('ENABLE QRESYNC', $server->verbs());
        $this->assertFalse($client->isEnabled('QRESYNC'));
    }

    public function test_a_refusal_carries_the_response_code(): void
    {
        $server = $this->cyrus();
        $client = $this->loggedIn($server);

        try {
            $client->createFolder('Projects');
            $this->fail('top-level CREATE should be refused');
        } catch (ImapException $exception) {
            $this->assertSame(ImapException::COMMAND_FAILED, $exception->errorCode);
            $this->assertSame('CANNOT', $exception->responseCode);
        }
    }
}
