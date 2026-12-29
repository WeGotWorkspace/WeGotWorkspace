<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\Sync\MailFetcher;
use App\Services\Mail\Sync\MailSyncer;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The whole mailbox ends up in the index (#401 chunk H): the scheduled fetch
 * fills every folder in pages until every UID is indexed, so a query, a
 * search and Email/changes cover old mail too, not only the newest page.
 */
final class MailFullIndexTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use InteractsWithMailAccounts;

    private const BIG = 'wgw-e2e-big';

    private const SMALL = 'wgw-e2e-small';

    private const COUNT = 1150;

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

    public function test_the_scheduled_fetch_indexes_every_message_of_every_folder(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::BIG);
            $client->createFolder(self::SMALL);
            for ($n = 1; $n <= self::COUNT; $n++) {
                $client->append(self::BIG, $this->message($n), [], new \DateTimeImmutable('2020-01-01 00:00:00 UTC +'.$n.' hours'));
            }
            for ($n = 1; $n <= 3; $n++) {
                $client->append(self::SMALL, $this->message(10_000 + $n));
            }

            $accountId = $this->connectMailAccount('bob', 'bob');
            $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
            $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

            // No time left: the run reports work for a next one.
            $account = MailAccount::query()->firstOrFail();
            $this->assertTrue(app(MailSyncer::class)->backfill($account, $client, microtime(true)));

            $runs = 0;
            do {
                MailAccount::query()->update(['next_fetch_at' => time() - 1]);
                $this->assertSame(1, app(MailFetcher::class)->fetchDue());
                $runs++;
                $left = MailMailbox::query()->where(fn ($q) => $q->whereNull('synced_at')->orWhere('fully_indexed', false))->count();
            } while ($left > 0 && $runs < 20);
            $this->assertSame(0, $left, 'every folder fully indexed');

            $big = MailMailbox::query()->where('imap_name', self::BIG)->firstOrFail();
            $this->assertSame(self::COUNT, MailMessage::query()->where('mailbox_id', $big->id)->count());
            $small = MailMailbox::query()->where('imap_name', self::SMALL)->firstOrFail();
            $this->assertSame(3, MailMessage::query()->where('mailbox_id', $small->id)->count());
            // A complete index brings the normal pace back.
            $this->assertGreaterThanOrEqual(time() + MailFetcher::INTERVAL_SECONDS - 5, (int) MailAccount::query()->value('next_fetch_at'));

            $query = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => 'b'.$big->id], 'calculateTotal' => true, 'position' => 1100, 'limit' => 100]);
            $this->assertSame(self::COUNT, $query['total']);
            $this->assertCount(50, $query['ids']);

            // The oldest message is found by a search over the whole account.
            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['subject' => 'big message 1 of'], 'calculateTotal' => true]);
            $this->assertSame(1, $found['total']);

            // Every indexed message reached Email/changes, page by page.
            $created = 0;
            do {
                $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state, 'maxChanges' => 500]);
                $created += count($changes['created']);
                $state = $changes['newState'];
            } while ($changes['hasMoreChanges']);
            $this->assertGreaterThanOrEqual(self::COUNT + 3, $created);
        } finally {
            foreach ([self::BIG, self::SMALL] as $folder) {
                try {
                    $client->deleteFolder($folder);
                } catch (\Throwable) {
                }
            }
            $client->logout();
        }
    }

    public function test_inbox_is_synced_before_the_index_fill_and_a_refused_folder_is_not_retried_forever(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::SMALL);
            $client->append(self::SMALL, $this->message(10_001));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
            MailMailbox::query()->update(['synced_at' => null, 'fully_indexed' => false]);

            // A slice of zero leaves no time for the fill: INBOX is still synced, the rest waits.
            MailAccount::query()->update(['next_fetch_at' => time() - 1]);
            $this->assertSame(1, app(MailFetcher::class)->fetchDue(null, 45.0, 0.0));
            $this->assertNotNull(MailMailbox::query()->where('role', 'inbox')->value('synced_at'));
            $this->assertNull(MailMailbox::query()->where('imap_name', self::SMALL)->value('synced_at'));
            $this->assertLessThanOrEqual(time() + MailFetcher::BACKFILL_SECONDS, (int) MailAccount::query()->value('next_fetch_at'));

            // A folder the server refuses to open stops counting as unfinished.
            $client->deleteFolder(self::SMALL);
            $account = MailAccount::query()->firstOrFail();
            $this->assertFalse(app(MailSyncer::class)->backfill($account, $client, microtime(true) + 30));
            $this->assertFalse(MailMailbox::query()->where('imap_name', self::SMALL)->value('synced_at') === null);
            // The refusal must not leave a partly indexed folder looking complete: the next sync starts over.
            $this->assertNull(MailMailbox::query()->where('imap_name', self::SMALL)->value('lowest_indexed_uid'));
        } finally {
            try {
                $client->deleteFolder(self::SMALL);
            } catch (\Throwable) {
            }
            $client->logout();
        }
    }

    private function message(int $n): string
    {
        return "From: Carol <carol@example.test>\r\nTo: bob@example.test\r\nSubject: big message {$n} of the full index\r\n"
            ."Message-ID: <wgw-e2e-big-{$n}@example.test>\r\nDate: Wed, 01 Jan 2020 00:00:00 +0000\r\n\r\nBody {$n}.\r\n";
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
