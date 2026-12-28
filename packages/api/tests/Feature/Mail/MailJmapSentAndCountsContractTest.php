<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\MailScheduledSend;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\Later\MailDueWork;
use App\Services\Mail\Later\MailScheduledSends;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\ImapTestSeed;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Over a real IMAP server (#401): folder counts without opening the folder, exactly one copy
 * of a sent message in Sent (whether or not the provider files its own), and an upload that
 * downloads from the mail account it was made for.
 */
final class MailJmapSentAndCountsContractTest extends WgwDatabaseTestCase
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

    public function test_a_folder_never_opened_reports_its_counts(): void
    {
        $accountId = $this->connected();
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        $name = 'wgw-e2e-counts';
        $client = $this->imapClient('bob');
        $client->createFolder($name);
        $client->append($name, "From: alice@example.test\r\nTo: bob@example.test\r\nSubject: count me\r\nMessage-ID: <count-me@example.test>\r\n\r\nbody\r\n");
        $client->logout();
        $this->makeFolderListStale();
        try {
            $list = $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null])['list'];
            $folder = null;
            foreach ($list as $mailbox) {
                if ($mailbox['name'] === $name) {
                    $folder = $mailbox;
                }
            }
            $this->assertNotNull($folder);
            $this->assertSame(1, $folder['totalEmails']);
            $this->assertSame(1, $folder['unreadEmails']);
        } finally {
            $client = $this->imapClient('bob');
            $client->deleteFolder($name);
            $client->logout();
        }
    }

    public function test_a_send_with_no_move_is_appended_to_sent_once(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] appended copy');
        $before = $this->sentWith($messageId);
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]]], 'u'],
            ])->assertOk();
            $this->assertSame([], $before);
            $this->assertCount(1, $this->sentWith($messageId), 'One copy in Sent.');
            $this->assertSame(MailAccount::SENT_COPY_UNKNOWN, MailAccount::query()->where('jmap_id', $accountId)->value('sent_copy'), 'One miss is not enough: a provider may file its copy late.');
        } finally {
            $this->removeFromSent($messageId);
            $this->mailJmap('bob', [['Email/set', ['accountId' => $accountId, 'destroy' => [$id]], 'c']]);
        }
    }

    public function test_the_account_appends_only_after_several_sends_without_a_provider_copy(): void
    {
        $accountId = $this->connected();
        // Two earlier sends found no provider copy; this is the third.
        Cache::put('mail-sent-copy-misses:'.MailAccount::query()->where('jmap_id', $accountId)->value('id'), 2, 3600);
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] third miss');
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]]], 'u'],
            ])->assertOk();
            $this->assertSame(MailAccount::SENT_COPY_APPEND, MailAccount::query()->where('jmap_id', $accountId)->value('sent_copy'));
        } finally {
            $this->removeFromSent($messageId);
            $this->mailJmap('bob', [['Email/set', ['accountId' => $accountId, 'destroy' => [$id]], 'c']]);
        }
    }

    public function test_a_send_that_destroys_the_draft_still_files_one_copy_in_sent(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] destroyed draft');
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessDestroyEmail' => ['#s']], 'u'],
            ])->assertOk();
            $this->assertCount(1, $this->sentWith($messageId), 'One copy in Sent.');
            $this->assertSame(0, $this->countIn('Drafts', $messageId));
            $this->assertSame(MailAccount::SENT_COPY_UNKNOWN, MailAccount::query()->where('jmap_id', $accountId)->value('sent_copy'), 'One miss is not enough: a provider may file its copy late.');
        } finally {
            $this->removeFromSent($messageId);
        }
    }

    public function test_a_first_append_to_unsynced_folders_leaves_older_mail_to_the_first_fill(): void
    {
        // connected() only lists folders: Sent and Drafts are not synced when the draft and the copy are appended.
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] first append');
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]]], 'u'],
            ])->assertOk();

            $inbox = $this->mailboxId($accountId, 'inbox');
            $ids = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]])['ids'];
            $emails = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $ids, 'properties' => ['threadId', 'messageId']])['list'];
            $first = trim(ImapTestSeed::threadMessageId($this->testServer()->account('bob'), 1), '<>');
            $threadId = null;
            foreach ($emails as $email) {
                if (($email['messageId'][0] ?? '') === $first) {
                    $threadId = $email['threadId'];
                }
            }
            $this->assertNotNull($threadId);
            $thread = $this->mailCall('bob', 'Thread/get', ['accountId' => $accountId, 'ids' => [$threadId]])['list'][0];
            $this->assertCount(3, $thread['emailIds'], 'The seed reply in Sent is still part of the thread.');

            $drafts = $this->mailboxId($accountId, 'drafts');
            $all = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId])['ids'];
            $mailboxes = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $all, 'properties' => ['mailboxIds']])['list'];
            $seedDrafts = array_filter($mailboxes, static fn (array $e): bool => isset($e['mailboxIds'][$drafts]) && $e['id'] !== $id);
            $this->assertNotSame([], $seedDrafts, 'The seed Drafts message is in an unfiltered query.');
        } finally {
            $this->removeFromSent($messageId);
            $this->mailJmap('bob', [['Email/set', ['accountId' => $accountId, 'destroy' => [$id]], 'c']]);
        }
    }

    public function test_a_send_moved_to_sent_keeps_one_copy(): void
    {
        $accountId = $this->connected();
        $drafts = $this->mailboxId($accountId, 'drafts');
        $sent = $this->mailboxId($accountId, 'sent');
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] moved copy');
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessUpdateEmail' => ['#s' => ['mailboxIds/'.$drafts => null, 'mailboxIds/'.$sent => true, 'keywords/$draft' => null]]], 'u'],
            ])->assertOk();
            $this->assertCount(1, $this->sentWith($messageId));
        } finally {
            $this->removeFromSent($messageId);
        }
    }

    public function test_a_provider_that_files_its_own_sent_copy_gets_no_second_one(): void
    {
        $accountId = $this->connected();
        $drafts = $this->mailboxId($accountId, 'drafts');
        $sent = $this->mailboxId($accountId, 'sent');
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] provider copy');
        // The provider's own copy, as Gmail would file it.
        $client = $this->imapClient('bob');
        $client->append('Sent', "Message-ID: <{$messageId}>\r\nFrom: bob@example.test\r\nTo: alice@example.test\r\nSubject: [wgw-e2e] provider copy\r\n\r\nHello\r\n", ['\\Seen']);
        $client->logout();
        try {
            $calls = $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessUpdateEmail' => ['#s' => ['mailboxIds/'.$drafts => null, 'mailboxIds/'.$sent => true, 'keywords/$draft' => null]]], 'u'],
            ])->assertOk()->json('methodResponses');
            $this->assertSame(['EmailSubmission/set', 'Email/set'], array_column($calls, 0), json_encode($calls) ?: '');
            $this->assertSame([$id], $calls[1][1]['destroyed'] ?? null, 'Our copy goes; the provider keeps its own.');
            $this->assertSame(MailAccount::SENT_COPY_SERVER, MailAccount::query()->where('jmap_id', $accountId)->value('sent_copy'));
            $this->assertCount(1, $this->sentWith($messageId));
            $this->assertSame(0, $this->countIn('Drafts', $messageId));
        } finally {
            $this->removeFromSent($messageId);
        }
    }

    public function test_an_account_marked_as_filing_its_own_copy_keeps_ours_when_that_copy_is_missing(): void
    {
        $accountId = $this->connected();
        $drafts = $this->mailboxId($accountId, 'drafts');
        $sent = $this->mailboxId($accountId, 'sent');
        // An earlier look said the provider files its own copy; this time it did not.
        MailAccount::query()->where('jmap_id', $accountId)->update(['sent_copy' => MailAccount::SENT_COPY_SERVER]);
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] no provider copy');
        try {
            $calls = $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessUpdateEmail' => ['#s' => ['mailboxIds/'.$drafts => null, 'mailboxIds/'.$sent => true, 'keywords/$draft' => null]]], 'u'],
            ])->assertOk()->json('methodResponses');
            $this->assertArrayHasKey($id, $calls[1][1]['updated'] ?? [], json_encode($calls) ?: '');
            $this->assertCount(1, $this->sentWith($messageId), 'Our copy is moved, never destroyed on a guess.');
            $this->assertSame(0, $this->countIn('Drafts', $messageId));
            $this->assertSame(MailAccount::SENT_COPY_UNKNOWN, MailAccount::query()->where('jmap_id', $accountId)->value('sent_copy'), 'The next send looks again.');
        } finally {
            $this->removeFromSent($messageId);
        }
    }

    public function test_a_sent_message_whose_move_to_sent_fails_is_filed_by_the_per_minute_task(): void
    {
        $accountId = $this->connected();
        $drafts = $this->mailboxId($accountId, 'drafts');
        $sent = $this->mailboxId($accountId, 'sent');
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] move fails');
        // Sent is gone at the server (the index still has it), so the move fails.
        $client = $this->imapClient('bob');
        $client->renameFolder('Sent', 'Sent-away');
        $client->logout();
        try {
            $calls = $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessUpdateEmail' => ['#s' => ['mailboxIds/'.$drafts => null, 'mailboxIds/'.$sent => true, 'keywords/$draft' => null]]], 'u'],
            ])->assertOk()->json('methodResponses');
            $this->assertNotNull($calls[0][1]['created']['s'] ?? null, 'The message went out.');
            $this->assertArrayHasKey($id, $calls[1][1]['notUpdated'] ?? [], 'The client hears that Sent has no copy.');
            $this->assertSame(1, $this->countIn('Drafts', $messageId));
            $this->assertSame(MailScheduledSend::SUBMITTED, MailScheduledSend::query()->where('message_id', $messageId)->value('state'));
        } finally {
            $client = $this->imapClient('bob');
            $client->renameFolder('Sent-away', 'Sent');
            $client->logout();
        }
        try {
            app(MailDueWork::class)->run();
            $this->assertCount(1, $this->sentWith($messageId), 'Filed once the folder is back.');
            $this->assertSame(0, $this->countIn('Drafts', $messageId));
            $this->assertNull(MailScheduledSend::query()->where('message_id', $messageId)->first());
            app(MailDueWork::class)->run();
            $this->assertCount(1, $this->sentWith($messageId), 'Never twice.');
        } finally {
            $this->removeFromSent($messageId);
        }
    }

    public function test_a_sent_message_whose_append_to_sent_fails_is_kept_not_destroyed(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] append fails');
        $client = $this->imapClient('bob');
        $client->renameFolder('Sent', 'Sent-away');
        $client->logout();
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessDestroyEmail' => ['#s']], 'u'],
            ])->assertOk();
            $this->assertSame(1, $this->countIn('Drafts', $messageId), 'The only copy is kept.');
            $this->assertNotContains('$draft', $this->keywordsOf($accountId, $id), 'It reads as sent, so it is not sent again.');
        } finally {
            $client = $this->imapClient('bob');
            $client->renameFolder('Sent-away', 'Sent');
            $client->logout();
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_scheduled_send_on_an_account_without_sent_keeps_its_copy_marked_sent(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] no sent folder');
        $account = MailAccount::query()->where('jmap_id', $accountId)->firstOrFail();
        $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->firstOrFail();
        $sent->role = null;
        $sent->save();
        try {
            $row = MailMessage::query()->where('account_id', $account->id)->where('message_id', $messageId)->firstOrFail();
            $this->assertTrue(app(MailScheduledSends::class)->fileLater($account, 'bob', $row));
            app(MailDueWork::class)->run();
            $this->assertSame(1, $this->countIn('Drafts', $messageId));
            $this->assertNotContains('$draft', $this->keywordsOf($accountId, $id));
            $this->assertNull(MailScheduledSend::query()->where('message_id', $messageId)->first());
        } finally {
            $sent->role = 'sent';
            $sent->save();
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_send_on_an_account_without_sent_keeps_the_draft_it_was_told_to_destroy(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] no sent, destroy');
        $account = MailAccount::query()->where('jmap_id', $accountId)->firstOrFail();
        $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->firstOrFail();
        $sent->role = null;
        $sent->save();
        try {
            $this->mailJmap('bob', [
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => 'i1', 'emailId' => $id]],
                    'onSuccessDestroyEmail' => ['#s']], 'u'],
            ])->assertOk();
            $this->assertSame(1, $this->countIn('Drafts', $messageId), 'The only copy is kept.');
            $this->assertNotContains('$draft', $this->keywordsOf($accountId, $id));
        } finally {
            $sent->role = 'sent';
            $sent->save();
            $this->removeFrom('Drafts', $messageId);
        }
    }

    /** @return list<string> */
    private function keywordsOf(string $accountId, string $id): array
    {
        $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['keywords']]);

        return array_keys(array_filter((array) ($got['list'][0]['keywords'] ?? [])));
    }

    private function removeFrom(string $folder, string $messageId): void
    {
        $client = $this->imapClient('bob');
        $client->select($folder);
        $uids = $client->searchHeaderUids('Message-ID', $messageId);
        if ($uids !== []) {
            $set = implode(',', $uids);
            $client->store($set, ImapClient::FLAGS_ADD, ['\\Deleted']);
            $client->expunge($set);
        }
        $client->logout();
    }

    public function test_an_upload_downloads_from_the_mail_account(): void
    {
        $accountId = $this->connected();
        $mailUser = $this->asMailUser('bob');
        $upload = $mailUser->call('POST', '/api/v1/jmap/upload/'.$accountId, [], [], [], $mailUser->transformHeadersToServerVars(['Content-Type' => 'text/plain']), "attachment body\n");
        $upload->assertCreated();
        $blobId = (string) $upload->json('blobId');
        $download = $this->asMailUser('bob')->get('/api/v1/jmap/download/'.$accountId.'/'.$blobId.'/notes.txt');
        $download->assertOk();
        $this->assertSame("attachment body\n", $download->streamedContent());
    }

    /** Bob's mailbox, connected and with its folders listed. */
    private function connected(): string
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);

        return $accountId;
    }

    /** @return array{string, string} Email id, Message-ID */
    private function draft(string $accountId, string $subject): array
    {
        $drafts = $this->mailboxId($accountId, 'drafts');
        $created = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => [
            'mailboxIds' => [$drafts => true],
            'keywords' => ['$draft' => true, '$seen' => true],
            'from' => [['name' => 'Bob', 'email' => 'bob@example.test']],
            'to' => [['email' => 'alice@example.test']],
            'subject' => $subject,
            'textBody' => [['partId' => 't', 'type' => 'text/plain']],
            'bodyValues' => ['t' => ['value' => 'Hello']],
        ]]]);
        $id = $created['created']['d']['id'];
        $messageId = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['messageId']])['list'][0]['messageId'][0];

        return [$id, $messageId];
    }

    /** @return list<int> UIDs in Sent with this Message-ID */
    private function sentWith(string $messageId): array
    {
        $client = $this->imapClient('bob');
        $client->select('Sent', true);
        $uids = $client->searchHeaderUids('Message-ID', $messageId);
        $client->logout();

        return $uids;
    }

    private function countIn(string $folder, string $messageId): int
    {
        $client = $this->imapClient('bob');
        $client->select($folder, true);
        $count = count($client->searchHeaderUids('Message-ID', $messageId));
        $client->logout();

        return $count;
    }

    private function removeFromSent(string $messageId): void
    {
        $client = $this->imapClient('bob');
        $client->select('Sent');
        $uids = $client->searchHeaderUids('Message-ID', $messageId);
        if ($uids !== []) {
            $set = implode(',', $uids);
            $client->store($set, ImapClient::FLAGS_ADD, ['\\Deleted']);
            $client->expunge($set);
        }
        $client->logout();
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
