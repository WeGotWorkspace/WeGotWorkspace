<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\ImapTestSeed;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * JMAP writes over a real IMAP server (#401 chunk F): keywords, moves that
 * keep the Email id, drafts with attachments, folders, and sending with the
 * Sent copy. Changes are made on `bob` and put back; the send test also uses
 * the submission relay of the test image, which delivers into Dovecot.
 */
final class MailJmapWriteContractTest extends WgwDatabaseTestCase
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

    public function test_keywords_change_on_the_server_and_in_counts(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $inbox = $this->openInbox('bob', $accountId);
        $email = $this->emailWithUid($inbox, ImapTestSeed::INBOX_FLAGGED_UNREAD);
        $unreadBefore = $this->mailbox('bob', $accountId, $inbox)['unreadEmails'];
        $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

        try {
            $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$email => ['keywords/$seen' => true, 'keywords/$flagged' => null]]]);
            $this->assertArrayHasKey($email, $set['updated'] ?? []);

            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$email], 'properties' => ['keywords']])['list'][0];
            $this->assertSame(['$seen' => true], $got['keywords']);
            $this->assertSame($unreadBefore - 1, $this->mailbox('bob', $accountId, $inbox)['unreadEmails']);
            $flags = $this->imapFlags('bob', 'INBOX', ImapTestSeed::INBOX_FLAGGED_UNREAD);
            $this->assertContains('\\Seen', $flags);
            $this->assertNotContains('\\Flagged', $flags);
            $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state]);
            $this->assertSame([$email], $changes['updated']);
        } finally {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$email => ['keywords' => ['$flagged' => true]]]]);
        }
        $this->assertNotContains('\\Seen', $this->imapFlags('bob', 'INBOX', ImapTestSeed::INBOX_FLAGGED_UNREAD));
    }

    public function test_a_move_keeps_the_email_id(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $inbox = $this->openInbox('bob', $accountId);
        $archive = $this->mailboxId($accountId, 'archive');
        $email = $this->emailWithSeedId($inbox, 'html');

        $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$email => ['mailboxIds' => [$archive => true]]]]);
        try {
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$email], 'properties' => ['mailboxIds', 'subject']]);
            $this->assertSame([$archive => true], $got['list'][0]['mailboxIds']);
            $this->assertSame(2, $this->imapCount('bob', 'Archive'));

            // Fetching both folders again finds nothing new: the index already knows where it went.
            $this->makeMailboxesStale();
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $archive]]);
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]]);
            $again = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$email], 'properties' => ['mailboxIds']]);
            $this->assertSame([$archive => true], $again['list'][0]['mailboxIds'] ?? null);
        } finally {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$email => ['mailboxIds/'.$archive => null, 'mailboxIds/'.$inbox => true]]]);
        }
        $this->assertSame(1, $this->imapCount('bob', 'Archive'));
    }

    public function test_a_draft_with_an_attachment_is_stored_read_back_and_destroyed(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $drafts = $this->mailboxId($accountId, 'drafts');
        $mailUser = $this->asMailUser('bob');
        $upload = $mailUser->call('POST', '/api/v1/jmap/upload/'.$accountId, [], [], [], $mailUser->transformHeadersToServerVars(['Content-Type' => 'text/plain']), "attachment body\n");
        $upload->assertCreated();
        $this->assertSame($accountId, $upload->json('accountId'));

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, [
            'attachments' => [['blobId' => $upload->json('blobId'), 'type' => 'text/plain', 'name' => 'notes.txt', 'disposition' => 'attachment']],
        ])]]);
        $id = $set['created']['d']['id'] ?? null;
        $this->assertIsString($id, json_encode($set) ?: '');
        try {
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'fetchHTMLBodyValues' => true,
                'properties' => ['subject', 'keywords', 'mailboxIds', 'to', 'bcc', 'htmlBody', 'textBody', 'attachments', 'bodyValues', 'messageId']])['list'][0];
            $this->assertSame('[wgw-e2e] draft', $got['subject']);
            $this->assertSame(['$draft' => true, '$seen' => true], $got['keywords']);
            $this->assertSame([$drafts => true], $got['mailboxIds']);
            $this->assertSame('alice@example.test', $got['to'][0]['email']);
            $this->assertSame('carol@example.test', $got['bcc'][0]['email']);
            $this->assertStringContainsString('<b>bold</b>', $got['bodyValues'][$got['htmlBody'][0]['partId']]['value']);
            $this->assertSame('text/plain', $got['textBody'][0]['type']);
            $this->assertSame('notes.txt', $got['attachments'][0]['name']);
            $this->assertStringEndsWith('@example.test', $got['messageId'][0]);
            $this->assertSame(2, $this->imapCount('bob', 'Drafts'));
        } finally {
            $destroy = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'destroy' => [$id]]);
        }
        $this->assertSame([$id], $destroy['destroyed']);
        $this->assertSame(1, $this->imapCount('bob', 'Drafts'));
    }

    public function test_a_create_replayed_with_the_same_message_id_is_stored_once(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $drafts = $this->mailboxId($accountId, 'drafts');
        $messageId = 'outbox-'.bin2hex(random_bytes(6)).'@example.test';

        $first = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, ['messageId' => [$messageId]])]]);
        $id = $first['created']['d']['id'] ?? null;
        $this->assertIsString($id, json_encode($first) ?: '');
        try {
            // The outbox never saw the answer and sends the same create again.
            $again = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, ['messageId' => ['<'.$messageId.'>']])]]);
            $this->assertSame($id, $again['created']['d']['id'] ?? null);
            $this->assertSame(2, $this->imapCount('bob', 'Drafts'));
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['messageId']])['list'][0];
            $this->assertSame([$messageId], $got['messageId']);

            $two = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, ['messageId' => ['a@example.test', 'b@example.test']])]]);
            $this->assertSame('invalidProperties', $two['notCreated']['d']['type']);
        } finally {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'destroy' => [$id]]);
        }
        $this->assertSame(1, $this->imapCount('bob', 'Drafts'));
    }

    public function test_a_draft_must_come_from_the_accounts_own_address(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $drafts = $this->mailboxId($accountId, 'drafts');

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, [
            'from' => [['name' => 'Alice', 'email' => 'alice@example.test']],
        ])]]);
        $this->assertSame('invalidProperties', $set['notCreated']['d']['type']);
        $this->assertSame(1, $this->imapCount('bob', 'Drafts'));
    }

    public function test_folders_are_created_renamed_with_their_ids_and_deleted(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $projects = $this->mailboxId($accountId, 'Projects');

        $created = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'create' => ['f' => ['name' => 'Q1 plans', 'parentId' => $projects]]]);
        $id = $created['created']['f']['id'];
        try {
            $this->assertContains('Projects/Q1 plans', $this->imapFolders('bob'));
            $renamed = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'update' => [$id => ['name' => 'Q2 plans', 'parentId' => null]]]);
            $this->assertArrayHasKey($id, $renamed['updated'] ?? []);
            $this->assertContains('Q2 plans', $this->imapFolders('bob'));
            $got = $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => [$id]])['list'][0];
            $this->assertSame('Q2 plans', $got['name']);
            $this->assertNull($got['parentId']);

            $inbox = $this->mailboxId($accountId, 'inbox');
            $refused = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'destroy' => [$inbox]]);
            $this->assertSame('forbidden', $refused['notDestroyed'][$inbox]['type']);
        } finally {
            $destroyed = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'destroy' => [$id]]);
        }
        $this->assertSame([$id], $destroyed['destroyed']);
        $this->assertNotContains('Q2 plans', $this->imapFolders('bob'));
    }

    public function test_a_folder_the_index_never_opened_is_not_deleted_with_its_mail(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $name = 'wgw-e2e-full';
        $client = $this->imapClient('bob');
        $client->createFolder($name);
        $client->append($name, "From: alice@example.test\r\nTo: bob@example.test\r\nSubject: keep me\r\nMessage-ID: <keep-me@example.test>\r\n\r\nbody\r\n");
        $client->logout();
        $this->makeFolderListStale();
        try {
            // Listed, never queried: the destroy must ask IMAP, not the index.
            $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
            $id = $this->mailboxId($accountId, $name);
            $refused = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'destroy' => [$id]]);
            $this->assertSame('mailboxHasEmail', $refused['notDestroyed'][$id]['type']);
            $this->assertContains($name, $this->imapFolders('bob'));
            $this->assertSame(1, $this->imapCount('bob', $name));
        } finally {
            $client = $this->imapClient('bob');
            $client->deleteFolder($name);
            $client->logout();
        }
    }

    public function test_a_search_text_with_an_underscore_matches_literally(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $drafts = $this->mailboxId($accountId, 'drafts');
        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts, ['subject' => '[wgw-e2e] first_name 50%'])]]);
        $id = $set['created']['d']['id'];
        try {
            foreach (['subject', 'text'] as $condition) {
                $hit = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => [$condition => 'first_name 50%']]);
                $this->assertSame([$id], $hit['ids'], $condition);
                $miss = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => [$condition => 'first-name']]);
                $this->assertSame([], $miss['ids'], $condition);
            }
        } finally {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'destroy' => [$id]]);
        }
    }

    public function test_send_removes_bcc_and_files_the_draft_in_sent(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $drafts = $this->mailboxId($accountId, 'drafts');
        $sent = $this->mailboxId($accountId, 'sent');

        $response = $this->mailJmap('bob', [
            ['Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->draft($drafts)]], 'a'],
            ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => '#d']],
                'onSuccessUpdateEmail' => ['#s' => ['mailboxIds' => [$sent => true], 'keywords/$draft' => null]]], 'b'],
        ])->assertOk();
        $calls = $response->json('methodResponses');
        $this->assertSame(['Email/set', 'EmailSubmission/set', 'Email/set'], array_column($calls, 0), json_encode($calls) ?: '');
        $id = $calls[0][1]['created']['d']['id'];
        try {
            $this->assertSame('final', $calls[1][1]['created']['s']['undoStatus']);
            $this->assertSame('b', $calls[2][2]);
            $this->assertCount(1, $this->smtp->sent);
            $message = $this->smtp->sent[0];
            $this->assertEqualsCanonicalizing(['alice@example.test', 'carol@example.test'], $message['to']);
            $this->assertSame('bob@example.test', $message['from']);
            $this->assertDoesNotMatchRegularExpression('/^bcc:/im', explode("\r\n\r\n", $message['raw'], 2)[0]);
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['mailboxIds', 'keywords']])['list'][0];
            $this->assertSame([$sent => true], $got['mailboxIds']);
            $this->assertSame(['$seen' => true], $got['keywords']);
            $this->assertSame(1, $this->imapCount('bob', 'Drafts'));
        } finally {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'destroy' => [$id]]);
        }
    }

    public function test_a_received_message_is_not_sent_on_as_if_from_its_sender(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $inbox = $this->openInbox('bob', $accountId);
        $received = $this->emailWithSeedId($inbox, 'html');

        $response = $this->mailCall('bob', 'EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => [
            'identityId' => 'i1',
            'emailId' => $received,
            'envelope' => ['mailFrom' => ['email' => 'bob@example.test'], 'rcptTo' => [['email' => 'carol@example.test']]],
        ]]]);

        $this->assertSame('forbiddenFrom', $response['notCreated']['s']['type'] ?? null, json_encode($response) ?: '');
        $this->assertSame([], $this->smtp->sent);
    }

    public function test_a_message_sent_by_alice_arrives_in_bobs_inbox(): void
    {
        $alice = $this->connectMailAccount('alice', 'alice', realSmtp: true);
        $this->openInbox('alice', $alice);
        $drafts = $this->mailboxId($alice, 'drafts');
        $sent = $this->mailboxId($alice, 'sent');
        $bobInboxBefore = $this->imapCount('bob', 'INBOX');

        $response = $this->mailJmap('alice', [
            ['Email/set', ['accountId' => $alice, 'create' => ['d' => $this->draft($drafts, [
                'from' => [['name' => 'Alice Example', 'email' => 'alice@example.test']],
                'to' => [['name' => 'Bob', 'email' => 'bob@example.test']],
                'bcc' => [],
            ])]], 'a'],
            ['EmailSubmission/set', ['accountId' => $alice, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => '#d']],
                'onSuccessUpdateEmail' => ['#s' => ['mailboxIds' => [$sent => true], 'keywords/$draft' => null]]], 'b'],
        ])->assertOk();
        $calls = $response->json('methodResponses');
        $this->assertArrayHasKey('s', $calls[1][1]['created'] ?? [], json_encode($calls) ?: '');
        $id = $calls[0][1]['created']['d']['id'];
        try {
            $this->assertSame($bobInboxBefore + 1, $this->imapCount('bob', 'INBOX'));
        } finally {
            $this->mailCall('alice', 'Email/set', ['accountId' => $alice, 'destroy' => [$id]]);
            $client = $this->imapClient('bob');
            $client->select('INBOX');
            $subjects = $client->searchUids('SUBJECT wgw-e2e');
            if ($subjects !== []) {
                $client->store(implode(',', $subjects), ImapClient::FLAGS_ADD, ['\\Deleted']);
                $client->expunge(implode(',', $subjects));
            }
            $client->logout();
        }
        $this->assertSame($bobInboxBefore, $this->imapCount('bob', 'INBOX'));
    }

    /**
     * @param  array<string, mixed>  $override
     * @return array<string, mixed>
     */
    private function draft(string $drafts, array $override = []): array
    {
        return $override + [
            'mailboxIds' => [$drafts => true],
            'keywords' => ['$draft' => true, '$seen' => true],
            'from' => [['name' => 'Bob Example', 'email' => 'bob@example.test']],
            'to' => [['name' => 'Alice', 'email' => 'alice@example.test']],
            'bcc' => [['name' => null, 'email' => 'carol@example.test']],
            'subject' => '[wgw-e2e] draft',
            'htmlBody' => [['partId' => 'h', 'type' => 'text/html']],
            'bodyValues' => ['h' => ['value' => '<p>Hello <b>bold</b> world</p>']],
        ];
    }

    public function test_a_new_folder_chosen_as_sent_takes_the_role_and_a_resync_keeps_it(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->openInbox('bob', $accountId);
        $sent = $this->mailboxId($accountId, 'sent');

        $created = $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'create' => ['f' => ['name' => 'Verzonden wgw', 'role' => 'sent']]]);
        $id = $created['created']['f']['id'];
        try {
            $this->assertSame('sent', $this->mailbox('bob', $accountId, $id)['role']);
            $this->assertNull($this->mailbox('bob', $accountId, $sent)['role']);
            // A folder sync from the server keeps the choice.
            $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'create' => ['g' => ['name' => 'wgw-resync']]]);
            $this->assertSame('sent', $this->mailbox('bob', $accountId, $id)['role']);
        } finally {
            $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'update' => [$id => ['role' => null]]]);
            $resync = $this->mailboxId($accountId, 'wgw-resync');
            $this->mailCall('bob', 'Mailbox/set', ['accountId' => $accountId, 'destroy' => [$id, $resync]]);
        }
        $this->assertSame('sent', $this->mailbox('bob', $accountId, $sent)['role']);
        $this->assertNotContains('Verzonden wgw', $this->imapFolders('bob'));
    }

    private function openInbox(string $user, string $accountId): string
    {
        $this->mailCall($user, 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        $inbox = $this->mailboxId($accountId, 'inbox');
        $this->mailCall($user, 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]]);

        return $inbox;
    }

    /** @return array<string, mixed> */
    private function mailbox(string $user, string $accountId, string $id): array
    {
        return $this->mailCall($user, 'Mailbox/get', ['accountId' => $accountId, 'ids' => [$id]])['list'][0];
    }

    /** The seeded message `<wgw-seed-$kind.…>`, wherever an earlier run moved it back to. */
    private function emailWithSeedId(string $mailboxId, string $kind): string
    {
        $row = MailMessage::query()->where('mailbox_id', (int) substr($mailboxId, 1))->where('message_id', 'like', 'wgw-seed-'.$kind.'.%')->firstOrFail();

        return 'e'.$row->id;
    }

    private function emailWithUid(string $mailboxId, int $uid): string
    {
        $row = MailMessage::query()->where('mailbox_id', (int) substr($mailboxId, 1))->where('uid', $uid)->firstOrFail();

        return 'e'.$row->id;
    }

    /** @return list<string> */
    private function imapFlags(string $user, string $folder, int $uid): array
    {
        $client = $this->imapClient($user);
        $client->select($folder, true);
        $flags = $client->fetchMeta((string) $uid)->messages[$uid]->flags ?? [];
        $client->logout();

        return $flags;
    }

    private function imapCount(string $user, string $folder): int
    {
        $client = $this->imapClient($user);
        $count = $client->select($folder, true)->exists;
        $client->logout();

        return $count;
    }

    /** @return list<string> */
    private function imapFolders(string $user): array
    {
        $client = $this->imapClient($user);
        $names = array_map(static fn ($folder): string => $folder->name, $client->folders());
        $client->logout();

        return $names;
    }

    private function imapClient(string $user): ImapClient
    {
        $server = $this->testServer();
        $account = $server->account($user);
        $client = new ImapClient(new ImapSocketTransport);
        $client->connect(new ImapEndpoint($server::CERTIFICATE_HOST, $server->connectIp, $server->tlsPort, ImapEndpoint::SECURITY_SSL, false), $account->login, $account->password);

        return $client;
    }
}
