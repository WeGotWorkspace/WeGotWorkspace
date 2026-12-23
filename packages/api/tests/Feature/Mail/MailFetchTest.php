<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\Sync\MailFetcher;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The scheduled fetch (#401 chunk G) against Dovecot: new mail that another
 * program delivered shows up in Email/changes without any request from the
 * app, the next turn is calm, and an account that needs attention waits.
 */
final class MailFetchTest extends WgwDatabaseTestCase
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

    public function test_new_mail_is_fetched_on_schedule_and_shows_in_changes(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

        $client = $this->bobClient();
        $appended = $client->append('INBOX', "From: Carol <carol@example.test>\r\nTo: bob@example.test\r\nSubject: [wgw-e2e] fetch\r\nMessage-ID: <wgw-e2e-fetch@example.test>\r\n\r\nNew mail.\r\n");
        try {
            MailAccount::query()->update(['next_fetch_at' => time() - 1]);
            $this->assertSame(0, Artisan::call('wgw:mail:fetch'));

            $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state]);
            // The run also fills the folders nobody opened yet; the new message is one of them.
            $list = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => $changes['created'], 'properties' => ['subject', 'keywords']])['list'];
            $new = array_values(array_filter($list, static fn (array $email): bool => $email['subject'] === '[wgw-e2e] fetch'));
            $this->assertCount(1, $new);
            $got = $new[0];
            $this->assertSame('[wgw-e2e] fetch', $got['subject']);
            $this->assertSame([], $got['keywords']);
            $next = (int) MailAccount::query()->value('next_fetch_at');
            $this->assertGreaterThanOrEqual(time() + MailFetcher::INTERVAL_SECONDS - 5, $next);

            // Not due yet: nothing is fetched.
            $this->assertSame(0, app(MailFetcher::class)->fetchDue());
        } finally {
            $client->select('INBOX');
            $uids = $client->searchUids('SUBJECT wgw-e2e');
            if ($uids !== []) {
                $client->store(implode(',', $uids), ImapClient::FLAGS_ADD, ['\\Deleted']);
                $client->expunge(implode(',', $uids));
            }
            $client->logout();
        }
        $this->assertNotNull($appended);
    }

    public function test_an_account_that_needs_attention_is_skipped(): void
    {
        $this->connectMailAccount('bob', 'bob');
        MailAccount::query()->update(['status' => MailAccount::STATUS_NEEDS_ATTENTION, 'next_fetch_at' => time() - 1, 'last_fetched_at' => null]);

        $this->assertSame(0, app(MailFetcher::class)->fetchDue());
        $this->assertNull(MailAccount::query()->value('last_fetched_at'));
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
