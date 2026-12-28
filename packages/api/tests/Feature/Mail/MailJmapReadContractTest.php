<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\ImapTestSeed;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * JMAP read over a real IMAP server (#401 chunk E): Session, Mailbox/get,
 * Email/query, Email/get with bodies, Thread/get, downloads, and the change
 * lifecycle when another program changes the mailbox. Reads use `alice` (the
 * seed); changes use `bob` and are put back.
 */
final class MailJmapReadContractTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use InteractsWithMailAccounts;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        Cache::flush();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_session_lists_the_mail_account_with_mail_capabilities_only(): void
    {
        $accountId = $this->connectMailAccount('bob', 'alice');

        $session = $this->asMailUser('bob')->getJson('/api/v1/jmap/session')->assertOk()->json();

        $this->assertArrayHasKey('urn:ietf:params:jmap:mail', $session['capabilities']);
        $this->assertArrayNotHasKey('urn:ietf:params:jmap:mail', $session['accounts']['bob']['accountCapabilities']);
        $this->assertEqualsCanonicalizing(
            ['urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission', 'https://wegotworkspace.org/jmap/mail-account'],
            array_keys($session['accounts'][$accountId]['accountCapabilities']),
        );
        $this->assertArrayNotHasKey('urn:ietf:params:jmap:submission', $session['accounts']['bob']['accountCapabilities']);
        $this->assertTrue($session['accounts'][$accountId]['isPersonal']);
        $this->assertSame($accountId, $session['primaryAccounts']['urn:ietf:params:jmap:mail']);
        $this->assertSame('bob', $session['primaryAccounts']['urn:ietf:params:jmap:core']);
        $this->assertSame('personal', $session['accounts'][$accountId]['accountCapabilities']['https://wegotworkspace.org/jmap/mail-account']['kind']);
    }

    public function test_the_api_session_state_equals_the_session_state_for_a_user_with_a_mailbox(): void
    {
        $this->connectMailAccount('bob', 'alice');

        $state = $this->asMailUser('bob')->getJson('/api/v1/jmap/session')->assertOk()->json('state');
        $response = $this->asMailUser('bob')->postJson('/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core'],
            'methodCalls' => [],
        ])->assertOk();

        $this->assertSame($state, $response->json('sessionState'));
    }

    public function test_another_users_mail_account_is_account_not_found(): void
    {
        $accountId = $this->connectMailAccount('bob', 'alice');

        $response = $this->mailJmap('alice', [['Mailbox/get', ['accountId' => $accountId], 'c']])->assertOk();
        $this->assertSame('error', $response->json('methodResponses.0.0'));
        $this->assertSame('accountNotFound', $response->json('methodResponses.0.1.type'));
    }

    public function test_mailboxes_have_roles_parents_and_counts(): void
    {
        $accountId = $this->connectMailAccount('bob', 'alice');

        $list = $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null])['list'];
        $byName = array_column($list, null, 'name');

        $this->assertSame('inbox', $byName['Inbox']['role']);
        foreach (['Sent' => 'sent', 'Drafts' => 'drafts', 'Trash' => 'trash', 'Junk' => 'junk', 'Archive' => 'archive'] as $name => $role) {
            $this->assertSame($role, $byName[$name]['role'], $name);
        }
        $this->assertNull($byName['Projects']['role']);
        $this->assertSame($byName['Projects']['id'], $byName['Clients']['parentId']);
        $this->assertSame(ImapTestSeed::EXISTS['INBOX'], $byName['Inbox']['totalEmails']);
        $this->assertSame(3, $byName['Inbox']['unreadEmails']);
    }

    public function test_query_get_bodies_threads_and_downloads(): void
    {
        $accountId = $this->connectMailAccount('bob', 'alice');
        $inbox = $this->mailboxIdAfterFolders('bob', $accountId, 'inbox');

        $query = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox], 'calculateTotal' => true]);
        $this->assertCount(ImapTestSeed::EXISTS['INBOX'], $query['ids']);
        $this->assertSame(ImapTestSeed::EXISTS['INBOX'], $query['total']);

        $emails = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $query['ids'], 'properties' => ['subject', 'threadId', 'receivedAt', 'keywords', 'preview', 'hasAttachment', 'from', 'messageId', 'size']])['list'];
        $received = array_column($emails, 'receivedAt');
        $sorted = $received;
        rsort($sorted);
        $this->assertSame($sorted, $received, 'newest first');

        $byMessageId = [];
        foreach ($emails as $email) {
            $byMessageId[$email['messageId'][0] ?? ''] = $email;
        }
        $first = $byMessageId[trim(ImapTestSeed::threadMessageId($this->imapTestServer()->account('alice'), 1), '<>')];
        $reply = $byMessageId[trim(ImapTestSeed::threadMessageId($this->imapTestServer()->account('alice'), 3), '<>')];
        $this->assertSame($first['threadId'], $reply['threadId']);
        $thread = $this->mailCall('bob', 'Thread/get', ['accountId' => $accountId, 'ids' => [$first['threadId']]])['list'][0];
        $this->assertCount(3, $thread['emailIds'], 'the answer in Sent joins the INBOX thread');

        $large = array_values(array_filter($emails, static fn (array $e): bool => $e['size'] > ImapTestSeed::LARGE_MIN_BYTES))[0];
        $this->assertTrue($large['hasAttachment']);
        $this->assertNotSame('', $large['preview']);
        $full = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$large['id']], 'properties' => ['attachments', 'textBody', 'bodyValues'], 'fetchTextBodyValues' => true])['list'][0];
        $this->assertNotEmpty($full['attachments']);
        $attachment = $full['attachments'][0];
        $download = $this->asMailUser('bob')->get('/api/v1/jmap/download/'.$accountId.'/'.$attachment['blobId'].'/file.bin');
        $download->assertOk();
        $this->assertGreaterThan(500_000, strlen((string) $download->streamedContent()));

        $html = array_values(array_filter($emails, static fn (array $e): bool => $e['size'] < ImapTestSeed::LARGE_MIN_BYTES && ! str_contains((string) $e['subject'], 'thread')));
        $withHtml = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => array_column($html, 'id'), 'properties' => ['htmlBody', 'textBody', 'bodyValues'], 'fetchHTMLBodyValues' => true])['list'];
        $htmlParts = array_filter($withHtml, static fn (array $e): bool => ($e['htmlBody'][0]['type'] ?? '') === 'text/html');
        $this->assertNotEmpty($htmlParts);
        $one = array_values($htmlParts)[0];
        $this->assertStringContainsString('<', $one['bodyValues'][$one['htmlBody'][0]['partId']]['value']);
    }

    public function test_a_reply_filed_in_sent_by_another_program_joins_the_thread_and_the_search_once_sent_is_filled(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $inbox = $this->mailboxIdAfterFolders('bob', $accountId, 'inbox');
        $query = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]]);
        $emails = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $query['ids'], 'properties' => ['threadId', 'messageId', 'subject']])['list'];
        $target = array_values(array_filter($emails, static fn (array $e): bool => ! str_contains((string) $e['subject'], 'thread')))[0];
        $messageId = $target['messageId'][0];
        // Every folder is filled once by this call.
        $before = $this->mailCall('bob', 'Thread/get', ['accountId' => $accountId, 'ids' => [$target['threadId']]])['list'][0];

        $subject = 'wgw-freshness-sent-reply';
        $reply = "From: bob@example.test\r\nTo: alice@example.test\r\nSubject: Re: {$subject}\r\nMessage-ID: <{$subject}@example.test>\r\n"
            ."In-Reply-To: <{$messageId}>\r\nReferences: <{$messageId}>\r\nDate: Tue, 01 Dec 2026 12:00:00 +0000\r\n\r\nSent from another program.\r\n";
        $client = $this->bobClient();
        $appended = $client->append('Sent', $reply, ['\\Seen']);
        try {
            $this->assertNotNull($appended);
            // Aged past the 30 s skip but still filled: makeMailboxesStale() would first-fill again and hide the bug.
            $sent = $this->mailboxId($accountId, 'sent');
            MailMailbox::query()->where('id', (int) substr($sent, 1))->update(['synced_at' => time() - 31]);

            $thread = $this->mailCall('bob', 'Thread/get', ['accountId' => $accountId, 'ids' => [$target['threadId']]])['list'][0];
            $this->assertCount(count($before['emailIds']) + 1, $thread['emailIds']);

            MailMailbox::query()->where('id', (int) substr($sent, 1))->update(['synced_at' => time() - 31]);
            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['subject' => $subject]]);
            $this->assertCount(1, $found['ids']);
            $this->assertContains($found['ids'][0], $thread['emailIds']);
        } finally {
            if ($appended !== null) {
                $client->select('Sent');
                $client->store((string) $appended->uid, ImapClient::FLAGS_ADD, ['\\Deleted']);
                $client->expunge((string) $appended->uid);
            }
            $client->logout();
        }
    }

    public function test_changes_follow_flags_moves_and_expunges_made_elsewhere(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $inbox = $this->mailboxIdAfterFolders('bob', $accountId, 'inbox');
        $archive = $this->mailboxId($accountId, 'archive');
        $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $archive]]);
        $before = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]]);
        $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

        $client = $this->bobClient();
        $client->select('INBOX');
        $client->store((string) ImapTestSeed::INBOX_FLAGGED_UNREAD, ImapClient::FLAGS_ADD, ['\\Seen']);
        // The alternative message is the newest unread, unflagged one; a run that
        // moved it back gave it a new UID, so do not rely on the seed UID.
        $unread = $client->searchUids('UNSEEN NOT FLAGGED');
        $this->assertNotSame([], $unread);
        $moved = $client->move((string) max(...$unread), 'Archive');
        try {
            $this->makeMailboxesStale();
            $after = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]]);
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $archive]]);
            $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state]);

            $this->assertCount(count($before['ids']) - 1, $after['ids']);
            $this->assertCount(1, $changes['updated'], 'the flag change');
            $this->assertCount(1, $changes['destroyed'], 'moved away from INBOX by another program');
            $this->assertCount(1, $changes['created'], 'arrived in Archive');
            $this->assertSame($changes['newState'], $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state']);
            $none = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $changes['newState']]);
            $this->assertSame([], [...$none['created'], ...$none['updated'], ...$none['destroyed']]);
        } finally {
            $client->select('INBOX');
            $client->store((string) ImapTestSeed::INBOX_FLAGGED_UNREAD, ImapClient::FLAGS_REMOVE, ['\\Seen']);
            if ($moved !== null) {
                $client->select('Archive');
                $client->move(implode(',', $moved->uids), 'INBOX');
            }
            $client->logout();
        }
    }

    public function test_an_unknown_state_cannot_calculate_changes(): void
    {
        $accountId = $this->connectMailAccount('bob', 'alice');
        $this->mailboxIdAfterFolders('bob', $accountId, 'inbox');

        $response = $this->mailJmap('bob', [['Email/changes', ['accountId' => $accountId, 'sinceState' => 's999999'], 'c']]);
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
    }

    public function test_a_new_server_for_the_account_cannot_calculate_changes_from_old_states(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->mailboxIdAfterFolders('bob', $accountId, 'inbox');
        $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

        $this->connectMailAccount('bob', 'alice');

        $response = $this->mailJmap('bob', [['Email/changes', ['accountId' => $accountId, 'sinceState' => $state], 'c']]);
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
    }

    private function mailboxIdAfterFolders(string $user, string $accountId, string $role): string
    {
        $this->mailCall($user, 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);

        return $this->mailboxId($accountId, $role);
    }

    private function bobClient(): ImapClient
    {
        $server = $this->testServer();
        $bob = $server->account('bob');
        $client = new ImapClient(new ImapSocketTransport);
        $client->connect(new ImapEndpoint($server::CERTIFICATE_HOST, $server->connectIp, $server->tlsPort, ImapEndpoint::SECURITY_SSL, false), $bob->login, $bob->password);

        return $client;
    }
}
