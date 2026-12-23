<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailMailbox;
use App\Services\Calendars\HostIpResolver;
use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapTransport;
use App\Services\Mail\MailSmtpGateway;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakeImapServer;
use Tests\Support\Mail\FakeMailSmtpGateway;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Email/set destroy on a server without UIDPLUS (#401): a bare EXPUNGE would
 * also remove mail another program only flagged \Deleted, so none is sent.
 */
final class MailDestroyWithoutUidplusTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    private FakeImapServer $imap;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        Cache::flush();
        $this->imap = new FakeImapServer(messages: [
            1 => $this->message('Flagged by another client', ['\\Deleted']),
            2 => $this->message('Destroy me', []),
        ], login: 'bob@example.test', password: 'mailbox-pass');
        $this->imap->capabilities = 'IMAP4rev1 LITERAL+ ENABLE NAMESPACE';
        $this->app->instance(ImapTransport::class, $this->imap);
        $this->app->instance(MailSmtpGateway::class, new FakeMailSmtpGateway);
        $this->app->instance(ImipEndpointResolver::class, new class(new HostIpResolver) extends ImipEndpointResolver
        {
            public function resolve(string $host, int $port, string $security): ImapEndpoint
            {
                return new ImapEndpoint($host, '192.0.2.10', $port, $security);
            }
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_destroy_does_not_expunge_mail_another_client_flagged_deleted(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $accountId = (string) $this->withBearer($token)->putJson('/api/v1/mail/account', [
            'name' => 'Bob',
            'email' => 'bob@example.test',
            'imap' => ['host' => 'imap.example.test', 'security' => 'ssl', 'username' => 'bob@example.test', 'password' => 'mailbox-pass'],
            'smtp' => ['host' => 'smtp.example.test', 'security' => 'starttls', 'username' => null, 'password' => null],
        ])->assertOk()->json('account.accountId');

        $call = fn (string $method, array $args): array => $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'],
            'methodCalls' => [[$method, ['accountId' => $accountId] + $args, 'c']],
        ])->assertOk()->json('methodResponses.0.1');

        $call('Mailbox/get', ['ids' => null]);
        $inbox = 'b'.MailMailbox::query()->where('imap_name', 'INBOX')->firstOrFail()->id;
        $ids = $call('Email/query', ['filter' => ['inMailbox' => $inbox]])['ids'];
        $this->assertCount(1, $ids, 'The \\Deleted message is not indexed.');

        $result = $call('Email/set', ['destroy' => $ids]);

        $this->assertSame($ids, $result['destroyed']);
        $this->assertArrayHasKey(1, $this->imap->messagesIn('INBOX'), 'The other client\'s \\Deleted message survives.');
        $this->assertNotContains('EXPUNGE', $this->imap->verbs());
        $this->assertSame([], $call('Email/query', ['filter' => ['inMailbox' => $inbox]])['ids']);
    }

    /**
     * @param  list<string>  $flags
     * @return array{size: int, headers: string, structure: string, sections: array<string, string>, flags: list<string>}
     */
    private function message(string $subject, array $flags): array
    {
        return [
            'size' => 100,
            'headers' => "From: Carol <carol@example.test>\r\nTo: bob@example.test\r\nSubject: {$subject}\r\nMessage-ID: <".md5($subject)."@example.test>\r\n\r\n",
            'structure' => '("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 5 1 NIL NIL NIL NIL)',
            'sections' => ['1' => "Hello\r\n"],
            'flags' => $flags,
        ];
    }
}
