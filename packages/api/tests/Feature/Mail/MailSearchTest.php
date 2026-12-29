<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\Search\MailProviderTextSearch;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Search does not skip mail (#401): a `text` search also asks the provider (IMAP SEARCH TEXT per
 * folder), so a word only in a long body, or in a folder the index has not filled yet, is found.
 * When the provider's search fails the answer says so and still holds what the index found.
 */
final class MailSearchTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use InteractsWithMailAccounts;

    private const FOLDER = 'wgw-e2e-search';

    private const GONE = 'wgw-e2e-search-gone';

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

    public function test_a_word_deep_in_an_old_body_is_found(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message(1, 'Old minutes', str_repeat("Filler line about nothing much.\r\n", 400).'The zephyrquokka plan.'), [], new \DateTimeImmutable('2019-03-01 10:00:00 UTC'));
            $client->append(self::FOLDER, $this->message(2, 'Unrelated', 'Nothing to see.'));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $folder = $this->folderId($accountId, self::FOLDER);
            // The folder is indexed first: the word is not in what the index keeps.
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $folder]]);
            $row = MailMessage::query()->where('subject', 'Old minutes')->firstOrFail();
            $this->assertStringNotContainsString('zephyrquokka', (string) $row->search_text);

            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['text' => 'Zephyrquokka']]);
            $this->assertSame(['e'.$row->id], $found['ids']);
            $this->assertArrayNotHasKey('searchIncomplete', $found);

            // In a folder filter, and next to other conditions, too.
            $inFolder = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['operator' => 'AND', 'conditions' => [['inMailbox' => $folder], ['text' => 'zephyrquokka'], ['from' => 'carol']]]]);
            $this->assertSame(['e'.$row->id], $inFolder['ids']);
        } finally {
            $this->cleanUp($client);
        }
    }

    public function test_a_folder_that_is_not_indexed_yet_is_searched_and_its_hits_indexed(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message(3, 'Archived contract', 'Signed by the moonbeamwalrus team.'), [], new \DateTimeImmutable('2018-06-01 09:00:00 UTC'));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $this->folderId($accountId, self::FOLDER)]]);
            // A large folder whose older mail the index has not reached yet: fresh, not fully indexed.
            $mailbox = MailMailbox::query()->where('imap_name', self::FOLDER)->firstOrFail();
            $lowest = (int) MailMessage::query()->where('mailbox_id', $mailbox->id)->max('uid') + 1;
            MailMessage::query()->where('mailbox_id', $mailbox->id)->delete();
            MailMailbox::query()->whereKey($mailbox->id)->update(['fully_indexed' => false, 'synced_at' => time(), 'lowest_indexed_uid' => $lowest]);

            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['text' => 'moonbeamwalrus'], 'calculateTotal' => true]);
            $row = MailMessage::query()->where('mailbox_id', $mailbox->id)->where('subject', 'Archived contract')->firstOrFail();
            $this->assertSame(['e'.$row->id], $found['ids']);
            $this->assertSame(1, $found['total']);

            // Excluded folders are not searched.
            $without = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['text' => 'moonbeamwalrus', 'inMailboxOtherThan' => ['b'.$mailbox->id]]]);
            $this->assertSame([], $without['ids']);
        } finally {
            $this->cleanUp($client);
        }
    }

    public function test_a_failed_provider_search_is_flagged_and_the_index_still_answers(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->createFolder(self::GONE);
            $client->append(self::FOLDER, $this->message(4, 'Kept note', 'About the lanternfig.'));
            $client->append(self::GONE, $this->message(5, 'Lost note', 'Also about the lanternfig.'));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $this->folderId($accountId, self::FOLDER)]]);
            // The provider drops a folder the index still lists: searching it fails.
            $client->deleteFolder(self::GONE);
            MailMailbox::query()->where('imap_name', self::GONE)->update(['fully_indexed' => false]);

            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['text' => 'lanternfig']]);
            $this->assertTrue($found['searchIncomplete'] ?? false);
            $kept = MailMessage::query()->where('subject', 'Kept note')->firstOrFail();
            $this->assertSame(['e'.$kept->id], $found['ids']);
        } finally {
            $this->cleanUp($client);
        }
    }

    public function test_two_words_found_only_in_a_body_are_searched_in_one_pass(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message(6, 'Long note', str_repeat("Filler line about nothing much.\r\n", 400).'The quillmarten budgetfalcon plan.'), [], new \DateTimeImmutable('2019-03-01 10:00:00 UTC'));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $this->folderId($accountId, self::FOLDER)]]);
            $row = MailMessage::query()->where('subject', 'Long note')->firstOrFail();

            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['operator' => 'AND', 'conditions' => [['text' => 'quillmarten'], ['text' => 'budgetfalcon']]]]);
            $this->assertSame(['e'.$row->id], $found['ids']);
            $this->assertArrayNotHasKey('searchIncomplete', $found);
        } finally {
            $this->cleanUp($client);
        }
    }

    public function test_a_folder_under_not_does_not_narrow_the_provider_search(): void
    {
        $client = $this->bobClient();
        try {
            $client->createFolder(self::FOLDER);
            $client->append(self::FOLDER, $this->message(7, 'Deep note', str_repeat("Filler line about nothing much.\r\n", 400).'The marblestoat plan.'), [], new \DateTimeImmutable('2019-03-01 10:00:00 UTC'));
            $accountId = $this->connectMailAccount('bob', 'bob');
            $folder = $this->folderId($accountId, self::FOLDER);
            $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $folder]]);
            $other = 'b'.MailMailbox::query()->where('role', 'inbox')->firstOrFail()->id;
            $row = MailMessage::query()->where('subject', 'Deep note')->firstOrFail();

            $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['operator' => 'AND', 'conditions' => [['text' => 'marblestoat'], ['operator' => 'NOT', 'conditions' => [['inMailbox' => $other]]]]]]);
            $this->assertSame(['e'.$row->id], $found['ids']);
        } finally {
            $this->cleanUp($client);
        }
    }

    public function test_conditions_other_than_text_never_ask_the_provider(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob');
        $search = $this->createMock(MailProviderTextSearch::class);
        $search->expects($this->never())->method('search');
        $this->app->instance(MailProviderTextSearch::class, $search);

        $found = $this->mailCall('bob', 'Email/query', ['accountId' => $accountId, 'filter' => ['subject' => 'anything', 'from' => 'carol', 'hasKeyword' => '$flagged']]);
        $this->assertArrayNotHasKey('searchIncomplete', $found);
    }

    private function folderId(string $accountId, string $name): string
    {
        $mailboxes = $this->mailCall('bob', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null])['list'];
        foreach ($mailboxes as $mailbox) {
            if ($mailbox['name'] === $name) {
                return $mailbox['id'];
            }
        }
        $this->fail('No folder '.$name);
    }

    private function message(int $n, string $subject, string $body): string
    {
        return "From: Carol <carol@example.test>\r\nTo: bob@example.test\r\nSubject: {$subject}\r\n"
            ."Message-ID: <wgw-e2e-search-{$n}@example.test>\r\nDate: Fri, 01 Mar 2019 10:00:00 +0000\r\n"
            ."Content-Type: text/plain; charset=utf-8\r\n\r\n{$body}\r\n";
    }

    private function cleanUp(ImapClient $client): void
    {
        foreach ([self::FOLDER, self::GONE] as $folder) {
            try {
                $client->deleteFolder($folder);
            } catch (\Throwable) {
            }
        }
        $client->logout();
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
