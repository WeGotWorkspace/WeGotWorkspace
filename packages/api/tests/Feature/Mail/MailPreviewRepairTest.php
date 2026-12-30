<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\Index\MailPreviewRepair;
use App\Services\Mail\Sync\MailFetcher;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Previews that may show a sender's CSS or markup are made again (#401): marked, then made
 * again by the fetcher's index turn, which tells open apps through Email/changes.
 */
final class MailPreviewRepairTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use InteractsWithMailAccounts;

    private const FOLDER = 'wgw-e2e-previews';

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

    public function test_a_marked_css_preview_is_made_again_by_the_fetcher(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message());
            $accountId = $this->indexed();
            $state = $this->mailCall('bob', 'Email/get', ['accountId' => $accountId, 'ids' => []])['state'];

            $row = MailMessage::query()->where('subject', 'like', '%preview repair%')->firstOrFail();
            $row->update(['preview' => 'html, body { font-family: Helvetica } .x { color: red }']);

            $repair = app(MailPreviewRepair::class);
            $this->assertGreaterThanOrEqual(1, $repair->markSuspects());
            $this->assertNull(MailMessage::query()->whereKey($row->id)->value('preview'));
            $this->assertTrue($repair->pending(MailAccount::query()->firstOrFail()));

            MailAccount::query()->update(['next_fetch_at' => time() - 1]);
            $this->assertSame(1, app(MailFetcher::class)->fetchDue());

            $this->assertSame('Hello from the sender.', MailMessage::query()->whereKey($row->id)->value('preview'));
            $changes = $this->mailCall('bob', 'Email/changes', ['accountId' => $accountId, 'sinceState' => $state]);
            $this->assertContains('e'.$row->id, $changes['updated']);
            // Nothing left to make again: the normal pace is back, not the background one.
            $this->assertGreaterThanOrEqual(time() + MailFetcher::INTERVAL_SECONDS - 5, (int) MailAccount::query()->value('next_fetch_at'));
        } finally {
            $this->dropFolder($client);
        }
    }

    public function test_a_folder_the_server_refuses_does_not_keep_previews_pending(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message());
            $this->indexed();
            $row = MailMessage::query()->where('subject', 'like', '%preview repair%')->firstOrFail();
            $row->update(['preview' => '{ broken']);

            $repair = app(MailPreviewRepair::class);
            $repair->markSuspects();
            $client->deleteFolder(self::FOLDER);

            $account = MailAccount::query()->firstOrFail();
            $this->assertFalse($repair->fill($account, $client));
            $this->assertFalse($repair->pending($account));
        } finally {
            $this->dropFolder($client);
        }
    }

    /** @return string the account id, with every folder indexed */
    private function indexed(): string
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        $runs = 0;
        do {
            MailAccount::query()->update(['next_fetch_at' => time() - 1]);
            app(MailFetcher::class)->fetchDue();
            $left = MailMailbox::query()->where(fn ($q) => $q->whereNull('synced_at')->orWhere('fully_indexed', false))->count();
        } while ($left > 0 && ++$runs < 20);
        $this->assertSame(0, $left, 'every folder fully indexed');

        return $accountId;
    }

    private function dropFolder(ImapClient $client): void
    {
        try {
            $client->deleteFolder(self::FOLDER);
        } catch (\Throwable) {
        }
        $client->logout();
    }

    private function message(): string
    {
        return "From: Carol <carol@example.test>\r\nTo: bob@example.test\r\nSubject: preview repair\r\n"
            ."Message-ID: <wgw-e2e-preview-repair@example.test>\r\nDate: Wed, 01 Jan 2020 00:00:00 +0000\r\n"
            ."Content-Type: text/html; charset=utf-8\r\n\r\n"
            .'<html><head><style>body { color: red }</style></head><body><p>Hello from the sender.</p></body></html>'."\r\n";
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
