<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Mcp\Servers\WorkspaceServer;
use App\Mcp\Tools\MailboxListTool;
use App\Mcp\Tools\MailReadTool;
use App\Mcp\Tools\MailSearchTool;
use App\Mcp\Tools\MailSendTool;
use App\Models\MailMessage;
use App\Models\McpAuditEvent;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mcp\McpScopes;
use Illuminate\Support\Facades\Cache;
use Laravel\Passport\Passport;
use Tests\Support\AdminTestFixtures;
use Tests\Support\ConfiguresMcp;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * mail_send end to end over the Dovecot test server (SMTP faked): the message is stored, sent
 * from the account's own address, filed in Sent, and found again with mail_search / mail_read.
 * Skips without the server, fails without it when WGW_TEST_IMAP_REQUIRED=1 (CI).
 */
final class McpMailSendTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use ConfiguresMcp;
    use InteractsWithMailAccounts;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->enableMcp();
        Cache::flush();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_mail_send_sends_files_in_sent_and_reads_back(): void
    {
        $bob = $this->mcpUser('bob');
        $accountId = $this->connectMailAccount('bob', 'bob');
        $subject = '[wgw-e2e] mcp send '.bin2hex(random_bytes(4));
        Passport::actingAs($bob, [McpScopes::MAIL_READ, McpScopes::MAIL_SEND], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailboxListTool::class)
            ->assertOk()
            ->assertSee($accountId)
            ->assertSee('"role":"sent"');

        try {
            WorkspaceServer::actingAs($bob, 'api')
                ->tool(MailSendTool::class, [
                    'to' => ['alice@example.test'],
                    'bcc' => ['carol@example.test'],
                    'subject' => $subject,
                    'text' => 'Hello from the assistant.',
                ])
                ->assertOk()
                ->assertSee('"ok":true')
                ->assertSee('submissionId');

            $this->assertCount(1, $this->smtp->sent);
            $sent = $this->smtp->sent[0];
            $this->assertSame($this->testServer()->account('bob')->address(), $sent['from']);
            $this->assertEqualsCanonicalizing(['alice@example.test', 'carol@example.test'], $sent['to']);
            $this->assertStringContainsString($subject, $sent['raw']);
            $this->assertStringNotContainsString('carol@example.test', $sent['raw'], 'Bcc never goes out as a header.');
            $this->assertSame(1, $this->countIn('Sent', $subject), 'One copy in Sent.');
            $this->assertSame(0, $this->countIn('Drafts', $subject), 'The draft left Drafts.');

            $event = McpAuditEvent::query()->where('tool', 'mail_send')->latest('id')->firstOrFail();
            $this->assertSame(['write', 'ok'], [$event->access, $event->outcome]);
            $this->assertStringNotContainsString('Hello from the assistant', (string) $event->getAttributes()['target']);

            $found = WorkspaceServer::actingAs($bob, 'api')
                ->tool(MailSearchTool::class, ['subject' => $subject])
                ->assertOk()
                ->assertSee($subject);
            $found->assertSee('alice@example.test');
        } finally {
            $this->removeFrom('Sent', $subject);
            $this->removeFrom('Drafts', $subject);
        }
    }

    public function test_mail_read_reads_a_seeded_message(): void
    {
        $bob = $this->mcpUser('bob');
        $this->connectMailAccount('bob', 'bob');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        // Listing indexes the newest mail; read the newest message back by its id.
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSearchTool::class, ['limit' => 1])
            ->assertOk();
        $newest = MailMessage::query()->orderByDesc('received_at')->orderByDesc('id')->firstOrFail();

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$newest->id])
            ->assertOk()
            ->assertSee('"id":"e'.$newest->id.'"')
            ->assertSee('"text":')
            ->assertSee('"truncated":false');
    }

    private function countIn(string $folder, string $subject): int
    {
        $client = $this->imapClient();
        $client->select($folder, true);
        $count = count($client->searchHeaderUids('Subject', $subject));
        $client->logout();

        return $count;
    }

    private function removeFrom(string $folder, string $subject): void
    {
        $client = $this->imapClient();
        $client->select($folder);
        $uids = $client->searchHeaderUids('Subject', $subject);
        if ($uids !== []) {
            $set = implode(',', $uids);
            $client->store($set, ImapClient::FLAGS_ADD, ['\\Deleted']);
            $client->expunge($set);
        }
        $client->logout();
    }

    private function imapClient(): ImapClient
    {
        $server = $this->testServer();
        $account = $server->account('bob');
        $client = new ImapClient(new ImapSocketTransport);
        $client->connect(new ImapEndpoint($server::CERTIFICATE_HOST, $server->connectIp, $server->tlsPort, ImapEndpoint::SECURITY_SSL, false), $account->login, $account->password);

        return $client;
    }
}
