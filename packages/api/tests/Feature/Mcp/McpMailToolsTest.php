<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Mcp\McpToolCatalog;
use App\Mcp\Servers\WorkspaceServer;
use App\Mcp\Tools\MailboxListTool;
use App\Mcp\Tools\MailReadTool;
use App\Mcp\Tools\MailSearchTool;
use App\Mcp\Tools\MailSendTool;
use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\McpAuditEvent;
use App\Services\Mail\Jmap\MailMessageSource;
use App\Services\Mail\MailSmtpGateway;
use App\Services\Mail\Search\MailProviderTextSearch;
use App\Services\Mail\Sync\MailFreshness;
use App\Services\Mcp\McpScopes;
use Laravel\Passport\Passport;
use Tests\Support\ConfiguresMcp;
use Tests\Support\Mail\FakeMailSmtpGateway;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Mail over MCP on the JMAP mail layer, without a mail server: the index rows are seeded, and
 * the services that would talk IMAP (freshness, provider search, message source) are faked.
 * The full send over IMAP is in {@see McpMailSendTest}.
 */
final class McpMailToolsTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;

    /** @var array{hits: array<string, list<int>>, complete: bool} */
    private array $providerResult = ['hits' => [], 'complete' => true];

    /** @var array<int, string> raw message per index row id */
    private array $raw = [];

    private FakeMailSmtpGateway $smtp;

    protected function setUp(): void
    {
        parent::setUp();
        $this->enableMcp();
        // Stubs answer nothing (void) and false (loadOlder): the seeded index is all there is.
        $this->app->instance(MailFreshness::class, $this->createStub(MailFreshness::class));
        $search = $this->createStub(MailProviderTextSearch::class);
        $search->method('search')->willReturnCallback(fn (): array => $this->providerResult);
        $this->app->instance(MailProviderTextSearch::class, $search);
        $source = $this->createStub(MailMessageSource::class);
        $source->method('raw')->willReturnCallback(fn (MailAccount $account, MailMessage $row): ?string => $this->raw[$row->id] ?? null);
        $this->app->instance(MailMessageSource::class, $source);
        $this->smtp = new FakeMailSmtpGateway;
        $this->app->instance(MailSmtpGateway::class, $this->smtp);
    }

    public function test_mailbox_list_lists_accounts_and_folders(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $this->mailbox($account, 'INBOX', 'inbox', 3, 1);
        $this->mailbox($account, 'Sent', 'sent');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailboxListTool::class)
            ->assertOk()
            ->assertSee('bob@example.test')
            ->assertSee($account->jmap_id)
            ->assertSee('"role":"inbox"')
            ->assertSee('"totalEmails":3')
            ->assertSee('Sent');
    }

    public function test_mailbox_list_without_an_account_is_empty(): void
    {
        $bob = $this->mcpUser('bob');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailboxListTool::class)
            ->assertOk()
            ->assertSee('"accounts":[]');
    }

    public function test_mail_search_combines_the_index_and_the_provider_search(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $indexed = $this->message($account, $inbox, 1, 'Quarterly zebra report', 'alice@example.test');
        $deep = $this->message($account, $inbox, 2, 'Minutes', 'carol@example.test');
        $this->message($account, $inbox, 3, 'Unrelated', 'dave@example.test');
        // The word is deep in the body of "Minutes": only the mail server's search finds it.
        $this->providerResult = ['hits' => ['zebra' => [$deep->id]], 'complete' => true];
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        $response = WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSearchTool::class, ['query' => 'zebra'])
            ->assertOk()
            ->assertSee('Quarterly zebra report')
            ->assertSee('Minutes')
            ->assertDontSee('Unrelated')
            ->assertDontSee('searchIncomplete');
        $response->assertSee('"e'.$indexed->id.'"');

        // Other conditions stay on the index.
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSearchTool::class, ['from' => 'dave', 'mailboxId' => 'b'.$inbox->id])
            ->assertOk()
            ->assertSee('Unrelated')
            ->assertDontSee('Minutes');
    }

    public function test_mail_search_passes_through_search_incomplete(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $this->message($account, $inbox, 1, 'Zebra in the subject', 'alice@example.test');
        $this->providerResult = ['hits' => [], 'complete' => false];
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSearchTool::class, ['query' => 'zebra'])
            ->assertOk()
            ->assertSee('Zebra in the subject')
            ->assertSee('"searchIncomplete":true');
    }

    public function test_mail_search_lists_unread_mail_and_keeps_query_out_of_the_audit_log(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $this->message($account, $inbox, 1, 'Already read', 'alice@example.test', ['$seen']);
        $this->message($account, $inbox, 2, 'Still unread', 'alice@example.test');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSearchTool::class, ['unread' => true, 'subject' => 'read'])
            ->assertOk()
            ->assertSee('Still unread')
            ->assertDontSee('Already read');

        $event = McpAuditEvent::query()->where('tool', 'mail_search')->latest('id')->firstOrFail();
        $this->assertSame('ok', $event->outcome);
        $target = (string) $event->getAttributes()['target'];
        $this->assertStringContainsString('mailboxId', $target);
        $this->assertStringNotContainsString('read', $target);
    }

    public function test_mail_read_returns_headers_text_and_attachment_names(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Contract', 'alice@example.test');
        $this->raw[$row->id] = $this->mime('Contract', "Please sign the attached contract.\r\n", 'contract.pdf');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertOk()
            ->assertSee('Contract')
            ->assertSee('alice@example.test')
            ->assertSee('Please sign the attached contract.')
            ->assertSee('contract.pdf')
            ->assertSee('"truncated":false')
            ->assertDontSee('JVBERi0'); // never the attachment content
    }

    public function test_mail_read_turns_html_only_mail_into_text(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Newsletter', 'news@example.test');
        $this->raw[$row->id] = "From: news@example.test\r\nTo: bob@example.test\r\nSubject: Newsletter\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>Hello <b>reader</b></p></body></html>\r\n";
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertOk()
            ->assertSee('Hello reader')
            ->assertDontSee('<b>');
    }

    public function test_mail_read_caps_the_text(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Long', 'alice@example.test');
        $this->raw[$row->id] = $this->mime('Long', str_repeat("A long line of text.\r\n", 5000).'THE-END');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        $response = WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertOk()
            ->assertSee('"truncated":true')
            ->assertDontSee('THE-END');
        $response->assertSee('A long line of text.');
    }

    public function test_mail_read_fails_when_the_body_cannot_be_loaded(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Unfetchable', 'alice@example.test');
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertHasErrors(['Email body is not available.']);
    }

    public function test_mail_read_succeeds_for_a_message_with_only_an_attachment(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Scan', 'alice@example.test');
        $this->raw[$row->id] = "From: alice@example.test\r\nTo: bob@example.test\r\nSubject: Scan\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: application/pdf; name=\"scan.pdf\"\r\nContent-Disposition: attachment; filename=\"scan.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--b1--\r\n";
        Passport::actingAs($bob, [McpScopes::MAIL_READ], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertOk()
            ->assertSee('scan.pdf')
            ->assertSee('"text":""')
            ->assertDontSee('bodyStructure');
    }

    public function test_mail_read_tools_need_mail_read(): void
    {
        $bob = $this->mcpUser('bob');
        $account = $this->account('bob');
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $row = $this->message($account, $inbox, 1, 'Private', 'alice@example.test');
        Passport::actingAs($bob, [McpScopes::MAIL_SEND, McpScopes::DRIVE_READ, McpScopes::DOCS], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')->tool(MailboxListTool::class)
            ->assertHasErrors(['Missing OAuth scope: mail.read']);
        WorkspaceServer::actingAs($bob, 'api')->tool(MailSearchTool::class, ['query' => 'private'])
            ->assertHasErrors(['Missing OAuth scope: mail.read']);
        WorkspaceServer::actingAs($bob, 'api')->tool(MailReadTool::class, ['emailId' => 'e'.$row->id])
            ->assertHasErrors(['Missing OAuth scope: mail.read'])
            ->assertDontSee('Private');
    }

    public function test_mail_send_needs_mail_send(): void
    {
        $bob = $this->mcpUser('bob');
        $this->account('bob');
        Passport::actingAs($bob, [McpScopes::MAIL_READ, McpScopes::DRIVE_WRITE, McpScopes::DOCS], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSendTool::class, ['to' => ['alice@example.test'], 'subject' => 'Hi', 'text' => 'Hello'])
            ->assertHasErrors(['Missing OAuth scope: mail.send']);
        $this->assertSame([], $this->smtp->sent);
        $this->assertSame(1, McpAuditEvent::query()->where('tool', 'mail_send')->where('outcome', 'denied')->count());
    }

    public function test_mail_tools_cannot_reach_another_users_mailbox(): void
    {
        $bob = $this->mcpUser('bob');
        $this->mcpUser('carol');
        $this->account('bob');
        $carols = $this->account('carol');
        $carolInbox = $this->mailbox($carols, 'INBOX', 'inbox');
        $this->mailbox($carols, 'Drafts', 'drafts');
        $secret = $this->message($carols, $carolInbox, 1, 'Carol secret', 'alice@example.test');
        $this->raw[$secret->id] = $this->mime('Carol secret', 'The safe code is 1234.');
        $this->providerResult = ['hits' => ['secret' => [$secret->id]], 'complete' => true];
        Passport::actingAs($bob, [McpScopes::MAIL_READ, McpScopes::MAIL_SEND], 'api', $this->mcpClient());
        $theirs = ['accountId' => $carols->jmap_id];

        WorkspaceServer::actingAs($bob, 'api')->tool(MailboxListTool::class, $theirs)
            ->assertHasErrors(['Mail account not found.']);
        WorkspaceServer::actingAs($bob, 'api')->tool(MailSearchTool::class, $theirs + ['query' => 'secret'])
            ->assertHasErrors(['Mail account not found.'])
            ->assertDontSee('Carol secret');
        WorkspaceServer::actingAs($bob, 'api')->tool(MailReadTool::class, $theirs + ['emailId' => 'e'.$secret->id])
            ->assertHasErrors(['Mail account not found.'])
            ->assertDontSee('1234');
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSendTool::class, $theirs + ['to' => ['alice@example.test'], 'subject' => 'Hi', 'text' => 'As Carol'])
            ->assertHasErrors(['Mail account not found.']);
        $this->assertSame([], $this->smtp->sent);

        // Carol's message id through Bob's own account: not his, so not found.
        WorkspaceServer::actingAs($bob, 'api')->tool(MailReadTool::class, ['emailId' => 'e'.$secret->id])
            ->assertHasErrors(['Email not found.'])
            ->assertDontSee('1234');
        // A search in Bob's own account never lists Carol's mail, whatever the provider answers.
        WorkspaceServer::actingAs($bob, 'api')->tool(MailSearchTool::class, ['query' => 'secret'])
            ->assertOk()
            ->assertDontSee('Carol secret');
    }

    public function test_mail_send_without_an_account_or_with_bad_recipients_sends_nothing(): void
    {
        $bob = $this->mcpUser('bob');
        Passport::actingAs($bob, [McpScopes::MAIL_SEND], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSendTool::class, ['to' => ['alice@example.test'], 'subject' => 'Hi', 'text' => 'Hello'])
            ->assertHasErrors(['No mail account is connected. Connect one in Mail first.']);

        $this->account('bob');
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSendTool::class, ['to' => ['not an address'], 'subject' => 'Hi', 'text' => 'Hello'])
            ->assertHasErrors();
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(MailSendTool::class, ['to' => [], 'subject' => 'Hi', 'text' => 'Hello'])
            ->assertHasErrors();
        $this->assertSame([], $this->smtp->sent);
    }

    public function test_catalog_lists_mail_tools(): void
    {
        $tools = app(McpToolCatalog::class)->enabledTools();
        foreach ([MailboxListTool::class, MailSearchTool::class, MailReadTool::class, MailSendTool::class] as $tool) {
            $this->assertContains($tool, $tools);
        }
    }

    private function account(string $owner): MailAccount
    {
        return MailAccount::query()->create([
            'jmap_id' => 'mail-'.$owner.'0001', 'owner_type' => MailAccount::OWNER_USER, 'owner_id' => $owner,
            'display_name' => ucfirst($owner), 'email' => $owner.'@example.test',
            'imap_host' => 'imap.example.test', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => $owner,
            'imap_password_enc' => 'sealed', 'smtp_host' => 'smtp.example.test', 'smtp_port' => 465, 'smtp_security' => 'ssl',
            'last_fetched_at' => time(), 'created_at' => time(), 'updated_at' => time(),
        ]);
    }

    private function mailbox(MailAccount $account, string $name, ?string $role, int $total = 0, int $unread = 0): MailMailbox
    {
        return MailMailbox::query()->create([
            'account_id' => $account->id, 'imap_name' => $name, 'name_hash' => sha1($name), 'name' => $name,
            'role' => $role, 'sort_order' => $role === 'inbox' ? 0 : 1, 'fully_indexed' => true,
            'total_emails' => $total, 'unread_emails' => $unread, 'synced_at' => time(),
        ]);
    }

    /** @param  list<string>  $keywords */
    private function message(MailAccount $account, MailMailbox $mailbox, int $uid, string $subject, string $from, array $keywords = []): MailMessage
    {
        return MailMessage::query()->create([
            'account_id' => $account->id, 'mailbox_id' => $mailbox->id, 'uid' => $uid, 'thread_id' => $uid,
            'message_id' => 'm'.$uid.'.'.$account->id.'@example.test', 'subject' => $subject,
            'from_json' => json_encode([['name' => null, 'email' => $from]]),
            'to_json' => json_encode([['name' => null, 'email' => $account->email]]),
            'received_at' => 1_766_000_000 + $uid, 'size' => 100, 'keywords' => json_encode($keywords),
            'preview' => $subject, 'search_text' => mb_strtolower($subject.' '.$from),
        ]);
    }

    private function mime(string $subject, string $text, ?string $attachment = null): string
    {
        $head = "From: alice@example.test\r\nTo: bob@example.test\r\nSubject: {$subject}\r\nMIME-Version: 1.0\r\n";
        if ($attachment === null) {
            return $head."Content-Type: text/plain; charset=utf-8\r\n\r\n".$text;
        }

        return $head."Content-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n"
            ."--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n".$text."\r\n"
            ."--b1\r\nContent-Type: application/pdf; name=\"{$attachment}\"\r\nContent-Disposition: attachment; filename=\"{$attachment}\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n"
            ."--b1--\r\n";
    }
}
