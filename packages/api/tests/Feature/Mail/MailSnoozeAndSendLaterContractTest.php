<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\MailScheduledSend;
use App\Models\MailSnooze;
use App\Models\Principal;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Jmap\Methods\EmailSubmissionSetMethod;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Later\MailDueWork;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\RateLimiter;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Snooze and send later on the server (#401), over a real IMAP server: a snooze is the same for
 * every session and every member of a Team mailbox and comes back unread when its time has
 * passed; a draft sent later goes out exactly once, also when two runs overlap or a run died
 * after the SMTP server took it, and never twice when a run died while sending.
 */
final class MailSnoozeAndSendLaterContractTest extends WgwDatabaseTestCase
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

    public function test_a_snooze_is_the_same_in_every_session_and_comes_back_unread(): void
    {
        $accountId = $this->connected();
        [$id, $threadId] = $this->inboxEmail($accountId);
        $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['keywords/$seen' => true]]]);
        $until = gmdate('Y-m-d\TH:i:s\Z', time() + 3600);

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['snoozedUntil' => $until]]]);
        $this->assertArrayHasKey($id, $set['updated'] ?? []);

        // Another session (a fresh token, as on another device) reads the same snooze on every Email of the thread.
        $this->forgetMailTokens();
        $thread = $this->mailCall('bob', 'Thread/get', ['accountId' => $accountId, 'ids' => [$threadId]])['list'][0];
        $emails = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $thread['emailIds'], 'properties' => ['snoozedUntil']])['list'];
        foreach ($emails as $email) {
            $this->assertSame($until, $email['snoozedUntil']);
        }

        // Nothing is due yet: the run leaves it alone.
        $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['id']])['state'];
        $this->assertSame(['woken' => 0, 'sent' => 0], app(MailDueWork::class)->run());

        // The time passes: the run brings it back unread and the thread's Emails change.
        MailSnooze::query()->update(['snoozed_until' => time() - 5]);
        $this->assertSame(1, app(MailDueWork::class)->run()['woken']);
        $this->assertSame(0, app(MailDueWork::class)->run()['woken'], 'Woken once.');
        $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state]);
        $this->assertContains($id, $changes['updated']);
        $email = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['keywords', 'snoozedUntil']])['list'][0];
        $this->assertArrayNotHasKey('$seen', (array) $email['keywords'], 'It comes back unread.');
        $this->assertNotNull($email['snoozedUntil'], 'The past time stays, so the app lists it as new from then.');
        $this->assertFalse($this->seenOnServer($id), 'Unread at the provider too.');

        // Unsnooze clears it.
        $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['snoozedUntil' => null]]]);
        $email = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['snoozedUntil']])['list'][0];
        $this->assertNull($email['snoozedUntil']);
        $this->assertSame(0, MailSnooze::query()->count());
    }

    public function test_a_team_member_sees_the_snooze_another_member_set(): void
    {
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $team = $this->seedWgwGroup('principals/groups/t1', 'T1');
        foreach (['bob', 'dave'] as $member) {
            $principal = Principal::forUsername($member);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($team, $principal);
        }
        app(TeamRoles::class)->appoint('t1', 'bob');
        $accountId = $this->connectMailAccount('bob', 'bob', 't1');
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        [$id] = $this->inboxEmail($accountId);
        $until = gmdate('Y-m-d\TH:i:s\Z', time() + 7200);

        $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['snoozedUntil' => $until]]]);

        $email = $this->mailCall('dave', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['snoozedUntil']])['list'][0];
        $this->assertSame($until, $email['snoozedUntil']);
    }

    public function test_a_draft_sent_later_goes_out_once_when_due(): void
    {
        $accountId = $this->connected();
        $sendAt = gmdate('Y-m-d\TH:i:s\Z', time() + 600);
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] later once', $sendAt);
        try {
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['sendAt']])['list'][0];
            $this->assertSame($sendAt, $got['sendAt']);
            $this->assertSame(['woken' => 0, 'sent' => 0], app(MailDueWork::class)->run(), 'Not before its time.');
            $this->assertCount(0, $this->smtp->sent);

            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1]);
            $this->assertSame(1, app(MailDueWork::class)->run()['sent']);
            $this->assertSame(0, app(MailDueWork::class)->run()['sent']);

            $this->assertCount(1, $this->smtp->sent, 'Sent exactly once.');
            $this->assertStringContainsString('Date: '.gmdate('D, d M Y'), $this->smtp->sent[0]['raw'], 'Dated when it went out.');
            $this->assertCount(1, $this->uidsWith('Sent', $messageId), 'One copy in Sent.');
            $this->assertCount(0, $this->uidsWith('Drafts', $messageId), 'The draft is gone.');
            $this->assertSame(0, MailScheduledSend::query()->count());
        } finally {
            $this->removeFrom('Sent', $messageId);
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_two_overlapping_runs_send_it_once(): void
    {
        $accountId = $this->connected();
        [, $messageId] = $this->draft($accountId, '[wgw-e2e] later overlap', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1]);
            $inner = null;
            $this->smtp->during = function () use (&$inner): void {
                // A second `schedule:run` starts while the first one is talking to the SMTP server.
                $inner = app(MailDueWork::class)->run();
            };

            $outer = app(MailDueWork::class)->run();

            $this->assertSame(1, $outer['sent']);
            $this->assertSame(0, $inner['sent'] ?? null);
            $this->assertCount(1, $this->smtp->sent, 'Sent exactly once.');
            $this->assertCount(1, $this->uidsWith('Sent', $messageId));
        } finally {
            $this->removeFrom('Sent', $messageId);
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_run_that_died_after_the_smtp_server_took_it_only_files_it(): void
    {
        $accountId = $this->connected();
        [, $messageId] = $this->draft($accountId, '[wgw-e2e] later crash after', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            // What a run leaves when it dies between the submit and filing the draft.
            MailScheduledSend::query()->update(['state' => MailScheduledSend::SUBMITTED, 'claimed_at' => time() - 30]);

            app(MailDueWork::class)->run();

            $this->assertCount(0, $this->smtp->sent, 'Not sent a second time.');
            $this->assertCount(1, $this->uidsWith('Sent', $messageId), 'Filed in Sent.');
            $this->assertCount(0, $this->uidsWith('Drafts', $messageId));
            $this->assertSame(0, MailScheduledSend::query()->count());
        } finally {
            $this->removeFrom('Sent', $messageId);
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_run_that_died_while_sending_never_sends_it_again(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] later crash during', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            MailScheduledSend::query()->update(['state' => MailScheduledSend::SENDING, 'claimed_at' => time() - MailDueWork::STALE_SECONDS - 5]);

            app(MailDueWork::class)->run();
            app(MailDueWork::class)->run();

            $this->assertCount(0, $this->smtp->sent);
            $this->assertSame(MailScheduledSend::FAILED, MailScheduledSend::query()->value('state'));
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId), 'The draft stays for the user.');
            $got = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['sendAt']])['list'][0];
            $this->assertNull($got['sendAt'], 'No longer shown as waiting.');
        } finally {
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_wrong_password_keeps_it_due_and_shows_on_the_account(): void
    {
        $accountId = $this->connected();
        [, $messageId] = $this->draft($accountId, '[wgw-e2e] later password', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1]);
            $password = $this->smtp->password;
            $this->smtp->password = 'changed-at-the-provider';

            $this->assertSame(0, app(MailDueWork::class)->run()['sent']);

            $row = MailScheduledSend::query()->firstOrFail();
            $this->assertSame(MailScheduledSend::PENDING, $row->state);
            $this->assertGreaterThan(time(), $row->next_attempt_at, 'Backs off.');
            $account = $this->asMailUser('bob')->getJson('/api/v1/mail/account')->assertOk()->json('account');
            $this->assertSame('needs_attention', $account['status'] ?? null);
            $this->assertSame('smtp_auth_failed', $account['lastError'] ?? null);
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId), 'Never dropped.');

            // The owner fixes it; the next due run sends it.
            $this->smtp->password = $password;
            $this->connectMailAccount('bob', 'bob');
            MailScheduledSend::query()->update(['next_attempt_at' => time() - 1]);
            $this->assertSame(1, app(MailDueWork::class)->run()['sent']);
            $this->assertCount(1, $this->smtp->sent);
        } finally {
            $this->removeFrom('Sent', $messageId);
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_clearing_the_time_or_deleting_the_draft_cancels_it(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] later cancel', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        [$other, $otherMessageId] = $this->draft($accountId, '[wgw-e2e] later deleted', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['sendAt' => null]]]);
            $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'destroy' => [$other]]);
            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1]);

            app(MailDueWork::class)->run();

            $this->assertCount(0, $this->smtp->sent);
            $this->assertSame(0, MailScheduledSend::query()->count());
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId), 'A cancelled draft stays a draft.');
        } finally {
            $this->removeFrom('Drafts', $messageId);
            $this->removeFrom('Drafts', $otherMessageId);
        }
    }

    public function test_send_at_is_refused_outside_drafts(): void
    {
        $accountId = $this->connected();
        [$id] = $this->inboxEmail($accountId);

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => ['sendAt' => gmdate('Y-m-d\TH:i:s\Z', time() + 60)]]]);

        $this->assertSame('invalidProperties', $set['notUpdated'][$id]['type'] ?? null);
        $this->assertSame(0, MailScheduledSend::query()->count());
    }

    public function test_a_send_later_create_outside_drafts_stores_nothing(): void
    {
        $accountId = $this->connected();
        $inbox = $this->mailboxId($accountId, 'inbox');
        $subject = '[wgw-e2e] later in inbox';
        $before = $this->countIn('INBOX');

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => [
            'mailboxIds' => [$inbox => true],
            'keywords' => ['$draft' => true],
            'from' => [['name' => 'Bob', 'email' => 'bob@example.test']],
            'to' => [['email' => 'alice@example.test']],
            'subject' => $subject,
            'textBody' => [['partId' => 't', 'type' => 'text/plain']],
            'bodyValues' => ['t' => ['value' => 'x']],
            'sendAt' => gmdate('Y-m-d\TH:i:s\Z', time() + 600),
        ]]]);

        $this->assertSame('invalidProperties', $set['notCreated']['d']['type'] ?? null);
        $this->assertSame($before, $this->countIn('INBOX'), 'Nothing appended.');
    }

    public function test_send_at_with_a_move_is_refused_and_changes_nothing(): void
    {
        $accountId = $this->connected();
        [$id, $messageId] = $this->draft($accountId, '[wgw-e2e] later and move', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => [
                'sendAt' => null,
                'mailboxIds' => [$this->mailboxId($accountId, 'inbox') => true],
            ]]]);

            $this->assertSame('invalidProperties', $set['notUpdated'][$id]['type'] ?? null);
            $this->assertSame(1, MailScheduledSend::query()->count());
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId));
        } finally {
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_an_invalid_patch_stores_no_snooze(): void
    {
        $accountId = $this->connected();
        [$id] = $this->inboxEmail($accountId);

        $set = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'update' => [$id => [
            'snoozedUntil' => gmdate('Y-m-d\TH:i:s\Z', time() + 600),
            'mailboxIds' => [],
        ]]]);

        $this->assertArrayHasKey($id, $set['notUpdated'] ?? []);
        $this->assertSame(0, MailSnooze::query()->count());
    }

    public function test_a_send_that_keeps_failing_gives_up_and_keeps_the_draft(): void
    {
        $accountId = $this->connected();
        [, $messageId] = $this->draft($accountId, '[wgw-e2e] later gives up', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1, 'attempts' => MailDueWork::MAX_ATTEMPTS - 1]);
            // The hourly send cap is reached: a passing refusal, tried again until it gives up.
            $rowId = (int) MailAccount::query()->where('jmap_id', $accountId)->value('id');
            for ($i = 0; $i < EmailSubmissionSetMethod::SENDS_PER_HOUR; $i++) {
                RateLimiter::hit('mail-send:'.$rowId, 3600);
            }

            app(MailDueWork::class)->run();

            $this->assertCount(0, $this->smtp->sent);
            $this->assertSame(MailScheduledSend::FAILED, MailScheduledSend::query()->value('state'));
            $this->assertSame('gaveUp', MailScheduledSend::query()->value('last_error'));
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId));
        } finally {
            $this->removeFrom('Drafts', $messageId);
        }
    }

    public function test_a_send_refused_for_its_from_stops_on_the_first_refusal(): void
    {
        $accountId = $this->connected();
        [, $messageId] = $this->draft($accountId, '[wgw-e2e] later forbidden from', gmdate('Y-m-d\TH:i:s\Z', time() + 600));
        try {
            MailScheduledSend::query()->update(['send_at' => time() - 1, 'next_attempt_at' => time() - 1]);
            MailMessage::query()->update(['from_json' => json_encode([['name' => 'Eve', 'email' => 'eve@example.test']])]);

            app(MailDueWork::class)->run();

            $this->assertCount(0, $this->smtp->sent);
            $this->assertSame(MailScheduledSend::FAILED, MailScheduledSend::query()->value('state'));
            $this->assertSame('forbiddenFrom', MailScheduledSend::query()->value('last_error'));
            $this->assertCount(1, $this->uidsWith('Drafts', $messageId));
        } finally {
            $this->removeFrom('Drafts', $messageId);
        }
    }

    /** Bob's mailbox, connected and with its folders listed. */
    private function connected(): string
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);

        return $accountId;
    }

    /** @return array{string, string} Email id and thread id of an INBOX message */
    private function inboxEmail(string $accountId): array
    {
        $inbox = $this->mailboxId($accountId, 'inbox');
        $ids = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]])['ids'];
        $this->assertNotEmpty($ids);
        $email = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$ids[0]], 'properties' => ['threadId']])['list'][0];

        return [$ids[0], $email['threadId']];
    }

    /** @return array{string, string} Email id, Message-ID */
    private function draft(string $accountId, string $subject, string $sendAt): array
    {
        $drafts = $this->mailboxId($accountId, 'drafts');
        $created = $this->mailCall('bob', 'Email/set', ['accountId' => $accountId, 'create' => ['d' => [
            'mailboxIds' => [$drafts => true],
            'keywords' => ['$draft' => true, '$seen' => true],
            'from' => [['name' => 'Bob', 'email' => 'bob@example.test']],
            'to' => [['email' => 'alice@example.test']],
            'subject' => $subject,
            'textBody' => [['partId' => 't', 'type' => 'text/plain']],
            'bodyValues' => ['t' => ['value' => 'Hello later']],
            'sendAt' => $sendAt,
        ]]]);
        $this->assertArrayHasKey('d', $created['created'] ?? [], 'Draft not created: '.json_encode($created['notCreated'] ?? null));
        $id = $created['created']['d']['id'];
        $messageId = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['messageId']])['list'][0]['messageId'][0];

        return [$id, $messageId];
    }

    private function seenOnServer(string $id): bool
    {
        $row = MailMessage::query()->findOrFail(MailJmapIds::row(MailJmapIds::EMAIL, $id));
        $mailbox = MailMailbox::query()->findOrFail($row->mailbox_id);
        $client = $this->imapClient('bob');
        $client->select($mailbox->imap_name, true);
        $seen = in_array((int) $row->uid, $client->searchUids('SEEN'), true);
        $client->logout();

        return $seen;
    }

    private function countIn(string $folder): int
    {
        $client = $this->imapClient('bob');
        $count = $client->select($folder, true)->exists;
        $client->logout();

        return $count;
    }

    /** @return list<int> */
    private function uidsWith(string $folder, string $messageId): array
    {
        $client = $this->imapClient('bob');
        $client->select($folder, true);
        $uids = $client->searchHeaderUids('Message-ID', $messageId);
        $client->logout();

        return $uids;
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

    private function imapClient(string $user): ImapClient
    {
        $server = $this->testServer();
        $account = $server->account($user);
        $client = new ImapClient(new ImapSocketTransport);
        $client->connect(new ImapEndpoint($server::CERTIFICATE_HOST, $server->connectIp, $server->tlsPort, ImapEndpoint::SECURITY_SSL, false), $account->login, $account->password);

        return $client;
    }
}
