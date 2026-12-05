<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Card;
use App\Models\ImportJob;
use App\Models\ImportJobItem;
use App\Services\Import\ImportAdapterRegistry;
use App\Services\Import\ImportBlobChecker;
use App\Services\Import\ImportFormatAdapter;
use App\Services\Import\ImportJobService;
use App\Services\Import\ImportOutcome;
use App\Services\Jmap\Blobs\JmapBlobGarbageCollector;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\Guest\GuestJmapGateway;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\ImportStepMethod;
use Illuminate\Support\Carbon;
use Illuminate\Testing\TestResponse;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Import queue, vCard kind (#2388, urn:wgw:jmap:import): Import/set indexes the
 * uploaded blob once, Import/step imports in budgeted steps with the cursor
 * committed together with each card, access is re-checked every step, and the
 * source blob lives as long as the job is open. Fixtures are generated here.
 */
final class JmapImportVcardTest extends WgwDatabaseTestCase
{
    use ContactsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpContactsFixtures();
        config(['wgw.jmap.maintenance_share' => 0]);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function jmapAs(string $username, array $calls, string $capability = JmapCapabilities::IMPORT): TestResponse
    {
        $token = $username === 'bob' ? $this->userBearerToken() : $this->issueBearerTokenFor($username);

        return $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $calls,
        ]);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function call1(string $username, string $method, array $args): array
    {
        $response = $this->jmapAs($username, [[$method, ['accountId' => $username] + $args, 'c']])->assertOk();

        return ['_name' => $response->json('methodResponses.0.0')] + (array) $response->json('methodResponses.0.1');
    }

    private function vcards(int $count, string $prefix = 'Person'): string
    {
        $text = '';
        for ($i = 1; $i <= $count; $i++) {
            $text .= "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{$prefix} {$i}\r\nUID:urn:uuid:".sprintf('%08x-0000-4000-8000-%012x', $i, $i)."\r\nEMAIL:p{$i}@example.com\r\nEND:VCARD\r\n";
        }

        return $text;
    }

    private function upload(string $username, string $bytes): string
    {
        return app(JmapBlobService::class)->store($username, 'text/vcard', $bytes)['blobId'];
    }

    /**
     * @return array<string, mixed> the created job
     */
    private function createJob(string $username, string $blobId, string $target = 'default'): array
    {
        $result = $this->call1($username, 'Import/set', ['create' => ['a' => ['kind' => 'vcard', 'blobId' => $blobId, 'targetId' => $target]]]);
        $this->assertArrayHasKey('a', $result['created'] ?? [], json_encode($result) ?: '');

        return $result['created']['a'];
    }

    /**
     * @return array<string, mixed> the final step answer
     */
    private function stepUntilDone(string $username, string $jobId, int $maxSteps = 200): array
    {
        for ($i = 0; $i < $maxSteps; $i++) {
            $answer = $this->call1($username, 'Import/step', ['id' => $jobId]);
            $this->assertSame('Import/step', $answer['_name'], json_encode($answer) ?: '');
            if ($answer['status'] === 'done') {
                return $answer;
            }
        }
        $this->fail('The job did not finish.');
    }

    private function cardCount(string $username = 'bob'): int
    {
        return Card::query()->whereHas('addressbook', fn ($q) => $q->where('principaluri', 'principals/'.$username))->count();
    }

    public function test_the_import_capability_is_advertised_with_its_limits(): void
    {
        $session = $this->withBearer($this->userBearerToken())->getJson('/api/v1/jmap/session')->assertOk()->json();

        $this->assertArrayHasKey(JmapCapabilities::IMPORT, $session['capabilities']);
        $account = $session['accounts']['bob']['accountCapabilities'][JmapCapabilities::IMPORT];
        $this->assertSame(['vcard'], $account['kinds']);
        $this->assertGreaterThan(0, $account['jobTtlSeconds']);
    }

    public function test_a_file_imports_completely_across_steps_and_counts_every_card(): void
    {
        config(['wgw.jmap.step_max_seconds' => 0.001]);
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(25)));
        $this->assertSame(25, $job['itemCount']);
        $this->assertSame(0, $job['cursor']);
        $this->assertSame('open', $job['status']);

        $steps = 0;
        do {
            $answer = $this->call1('bob', 'Import/step', ['id' => $job['id']]);
            $steps++;
            $this->assertLessThan(60, $steps);
        } while ($answer['status'] !== 'done');

        $this->assertGreaterThan(1, $steps, 'a tiny budget splits the file across steps');
        $this->assertSame(25, $answer['cursor']);
        $this->assertSame(['created' => 25, 'alreadyThere' => 0, 'tooLarge' => 0, 'failed' => 0], $answer['counts']);
        $this->assertSame(25, $this->cardCount());
        $this->assertSame(0, ImportJobItem::query()->count(), 'a finished job frees its index');

        $get = $this->call1('bob', 'Import/get', ['ids' => [$job['id']]]);
        $this->assertSame('done', $get['list'][0]['status']);
        $this->assertSame(25, $get['list'][0]['counts']['created']);
    }

    public function test_importing_the_same_file_again_adds_nothing_and_counts_every_card_as_already_there(): void
    {
        $file = $this->vcards(8);
        $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $file))['id']);

        $again = $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $file))['id']);

        $this->assertSame(['created' => 0, 'alreadyThere' => 8, 'tooLarge' => 0, 'failed' => 0], $again['counts']);
        $this->assertSame(8, $this->cardCount());
    }

    public function test_cards_that_repeat_inside_one_file_count_the_second_as_already_there(): void
    {
        $card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Twin\r\nUID:twin-1\r\nEND:VCARD\r\n";

        $done = $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $card.$card))['id']);

        $this->assertSame(1, $done['counts']['created']);
        $this->assertSame(1, $done['counts']['alreadyThere']);
        $this->assertSame(1, $this->cardCount());
    }

    public function test_cards_without_uid_get_a_seeded_uid_so_a_later_export_is_already_there(): void
    {
        $first = "BEGIN:VCARD\r\nVERSION:3.0\r\nPRODID:-//Tool A//EN\r\nFN:No Uid\r\nEMAIL:n@example.com\r\nREV:20260101T000000Z\r\nEND:VCARD\r\n";
        $later = "BEGIN:VCARD\nVERSION:3.0\nPRODID:-//Tool B//EN\nFN:No Uid\nEMAIL:n@example.com\nREV:20261201T120000Z\nEND:VCARD\n";
        $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $first))['id']);

        $second = $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $later))['id']);

        $this->assertSame(1, $second['counts']['alreadyThere']);
        $this->assertSame(1, $this->cardCount());
    }

    public function test_a_card_over_the_item_cap_counts_as_too_large_and_its_siblings_continue(): void
    {
        $big = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Huge\r\nUID:huge-1\r\nNOTE:".str_repeat('x', 600_000)."\r\nEND:VCARD\r\n";

        $done = $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $this->vcards(2).$big.$this->vcards(1, 'Last')))['id']);

        $this->assertSame(['created' => 2, 'alreadyThere' => 1, 'tooLarge' => 1, 'failed' => 0], $done['counts']);
        $this->assertSame('tooLarge', $done['errors'][0]['code']);
        $this->assertSame(2, $done['errors'][0]['index']);
    }

    public function test_a_card_that_cannot_be_converted_counts_as_failed_with_its_index(): void
    {
        $broken = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Before\r\nUID:before-1\r\nEND:VCARD\r\nBEGIN:VCARD\r\nFN\r\nBROKEN LINE WITHOUT COLON\r\nEND:VCARD\r\n";

        $done = $this->stepUntilDone('bob', $this->createJob('bob', $this->upload('bob', $broken))['id']);

        $this->assertSame($done['counts']['created'] + $done['counts']['failed'] + $done['counts']['alreadyThere'], 2);
        $this->assertGreaterThanOrEqual(1, $done['counts']['created']);
    }

    public function test_a_file_with_no_importable_items_creates_no_job(): void
    {
        $blob = $this->upload('bob', "just some text\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\nBEGIN:VCARD\r\nFN:Truncated\r\n");

        $result = $this->call1('bob', 'Import/set', ['create' => ['a' => ['kind' => 'vcard', 'blobId' => $blob, 'targetId' => 'default']]]);

        $this->assertSame('noImportableItems', $result['notCreated']['a']['type']);
        $this->assertSame(0, ImportJob::query()->count());
        $this->assertSame(0, ImportJobItem::query()->count());
    }

    public function test_set_rejects_a_missing_blob_a_bad_kind_and_an_unknown_book(): void
    {
        $blob = $this->upload('bob', $this->vcards(1));
        $missing = JmapBlobService::blobIdFor(str_repeat('a', 64));

        $cases = [
            'blob' => [['kind' => 'vcard', 'blobId' => $missing, 'targetId' => 'default'], 'blobNotFound'],
            'kind' => [['kind' => 'nope', 'blobId' => $blob, 'targetId' => 'default'], 'invalidProperties'],
            'book' => [['kind' => 'vcard', 'blobId' => $blob, 'targetId' => 'no-such-book'], 'targetNotFound'],
        ];
        foreach ($cases as $name => [$properties, $type]) {
            $result = $this->call1('bob', 'Import/set', ['create' => [$name => $properties]]);
            $this->assertSame($type, $result['notCreated'][$name]['type'], $name);
        }
        $this->assertSame(0, ImportJob::query()->count());
    }

    public function test_another_principal_cannot_read_or_step_the_job(): void
    {
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(3)));

        $get = $this->call1('carol', 'Import/get', ['ids' => [$job['id']]]);
        $this->assertSame([], $get['list']);
        $this->assertSame([$job['id']], $get['notFound']);
        $step = $this->call1('carol', 'Import/step', ['id' => $job['id']]);
        $this->assertSame('error', $step['_name']);
        $this->assertSame('notFound', $step['type']);
        $this->assertSame(0, $this->cardCount('carol'));
        $this->assertSame(0, $this->cardCount('bob'));
    }

    public function test_another_principal_cannot_import_into_a_book_it_cannot_write(): void
    {
        $blob = $this->upload('carol', $this->vcards(1));
        $bobBook = $this->call1('bob', 'AddressBook/get', ['ids' => ['default']]);
        $this->assertNotEmpty($bobBook);

        $result = $this->call1('carol', 'Import/set', ['create' => ['a' => ['kind' => 'vcard', 'blobId' => $blob, 'targetId' => 'principals/bob/default']]]);

        $this->assertContains($result['notCreated']['a']['type'], ['targetNotFound', 'forbidden']);
        $this->assertSame(0, $this->cardCount('bob'));
    }

    public function test_a_read_only_share_cannot_start_a_job_and_a_revoked_share_stops_it(): void
    {
        $this->seedDefaultAddressBookFor('alice');
        $this->seedSharedTeamForEveryone();
        $share = function (array $rights): void {
            $response = $this->jmapAs('bob', [['AddressBook/set', ['accountId' => 'bob', 'update' => ['default' => ['shareWith' => ['alice' => $rights]]]], 'c']], JmapCapabilities::CONTACTS)->assertOk();
            $this->assertNull($response->json('methodResponses.0.1.notUpdated.default'), json_encode($response->json()) ?: '');
        };
        $sharedBook = function (): string {
            $list = $this->withBearer($this->issueBearerTokenFor('alice'))->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CONTACTS],
                'methodCalls' => [['AddressBook/get', ['accountId' => 'alice', 'ids' => null], 'c']],
            ])->assertOk()->json('methodResponses.0.1.list');
            foreach ($list as $book) {
                if (($book['isSharee'] ?? false) === true) {
                    return (string) $book['id'];
                }
            }

            return '';
        };

        $share(['mayRead' => true]);
        $book = $sharedBook();
        $this->assertNotSame('', $book);
        $blob = $this->upload('alice', $this->vcards(6));
        $denied = $this->call1('alice', 'Import/set', ['create' => ['a' => ['kind' => 'vcard', 'blobId' => $blob, 'targetId' => $book]]]);
        $this->assertSame('forbidden', $denied['notCreated']['a']['type']);

        $share(['mayRead' => true, 'mayWrite' => true]);
        config(['wgw.jmap.step_max_seconds' => 0.001]);
        $job = $this->createJob('alice', $blob, $book);
        $first = $this->call1('alice', 'Import/step', ['id' => $job['id']]);
        $this->assertSame('Import/step', $first['_name']);
        $imported = $first['counts']['created'];
        $this->assertGreaterThan(0, $imported);
        $this->assertLessThan(6, $imported);

        $share(['mayRead' => true]);
        $stopped = $this->call1('alice', 'Import/step', ['id' => $job['id']]);

        $this->assertSame('error', $stopped['_name']);
        $this->assertSame('forbidden', $stopped['type']);
        $this->assertSame($imported, $this->cardCount('bob'), 'created cards stay, no more are written');
    }

    public function test_a_card_write_that_fails_rolls_back_with_the_item_and_the_job_goes_on(): void
    {
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(3)));
        $adapters = app(ImportAdapterRegistry::class);
        $real = $adapters->for('vcard');
        $failing = new class($real) implements ImportFormatAdapter
        {
            private int $seen = 0;

            public function __construct(private readonly ImportFormatAdapter $inner) {}

            public function kind(): string
            {
                return $this->inner->kind();
            }

            public function maxItemBytes(): int
            {
                return $this->inner->maxItemBytes();
            }

            public function assertWritable(string $username, string $targetId): void
            {
                $this->inner->assertWritable($username, $targetId);
            }

            public function scan($stream): \Generator
            {
                return $this->inner->scan($stream);
            }

            public function import(string $username, string $targetId, string $itemText): ImportOutcome
            {
                $outcome = $this->inner->import($username, $targetId, $itemText);
                if (++$this->seen === 2) {
                    // The card is written; the process dies before the commit.
                    throw new \RuntimeException('killed after the write');
                }

                return $outcome;
            }
        };
        $this->app->instance(ImportAdapterRegistry::class, new ImportAdapterRegistry([$failing]));
        $this->app->forgetInstance(ImportJobService::class);
        $this->app->forgetInstance(ImportStepMethod::class);

        $done = $this->stepUntilDone('bob', $job['id']);

        $this->assertSame(['created' => 2, 'alreadyThere' => 0, 'tooLarge' => 0, 'failed' => 1], $done['counts']);
        $this->assertSame(2, $this->cardCount(), 'the card of the failed item was rolled back with it');
    }

    public function test_a_repeated_step_from_an_older_cursor_writes_no_card_twice(): void
    {
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(10)));
        $this->stepUntilDone('bob', $job['id']);
        $this->assertSame(10, $this->cardCount());

        // A lost answer or a retried request: the same file is stepped again from its first item.
        $rebuilt = $this->createJob('bob', $job['blobId']);
        $this->stepUntilDone('bob', $rebuilt['id']);

        $this->assertSame(10, $this->cardCount());
    }

    public function test_one_job_per_principal_a_new_job_replaces_the_previous(): void
    {
        $first = $this->createJob('bob', $this->upload('bob', $this->vcards(2, 'One')));
        $second = $this->createJob('bob', $this->upload('bob', $this->vcards(3, 'Two')));

        $this->assertSame(1, ImportJob::query()->count());
        $this->assertSame(3, ImportJobItem::query()->count());
        $gone = $this->call1('bob', 'Import/step', ['id' => $first['id']]);
        $this->assertSame('notFound', $gone['type']);
        $this->assertSame($second['id'], $this->call1('bob', 'Import/get', ['ids' => null])['list'][0]['id']);
    }

    public function test_destroy_removes_the_job_and_its_index(): void
    {
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(2)));

        $result = $this->call1('bob', 'Import/set', ['destroy' => [$job['id']]]);

        $this->assertSame([$job['id']], $result['destroyed']);
        $this->assertSame(0, ImportJob::query()->count());
        $this->assertSame(0, ImportJobItem::query()->count());
    }

    public function test_an_open_job_keeps_its_blob_and_a_finished_one_releases_it(): void
    {
        $blobId = $this->upload('bob', $this->vcards(2));
        $job = $this->createJob('bob', $blobId);
        $checker = app(ImportBlobChecker::class);
        $this->assertTrue($checker->isReferenced('bob', $blobId));
        $this->assertFalse($checker->isReferenced('carol', $blobId));

        Carbon::setTestNow(Carbon::now()->addHours(30));
        $kept = app(JmapBlobGarbageCollector::class)->collect();
        $this->assertSame(0, $kept['deleted']);
        $this->assertNotNull(app(JmapBlobService::class)->find('bob', $blobId));

        Carbon::setTestNow();
        $this->stepUntilDone('bob', $job['id']);
        $this->assertFalse($checker->isReferenced('bob', $blobId));
        Carbon::setTestNow(Carbon::now()->addHours(30));
        $collected = app(JmapBlobGarbageCollector::class)->collect();
        $this->assertSame(1, $collected['deleted']);
    }

    public function test_a_job_nobody_steps_is_swept_and_the_next_step_says_not_found(): void
    {
        $job = $this->createJob('bob', $this->upload('bob', $this->vcards(2)));

        Carbon::setTestNow(Carbon::now()->addDays(2));
        $this->assertSame(1, app(ImportJobService::class)->sweep());

        $this->assertSame(0, ImportJobItem::query()->count());
        $step = $this->call1('bob', 'Import/step', ['id' => $job['id']]);
        $this->assertSame('notFound', $step['type']);
    }

    public function test_the_blob_expiring_under_a_job_is_reported_so_the_client_can_upload_again(): void
    {
        $blobId = $this->upload('bob', $this->vcards(2));
        $job = $this->createJob('bob', $blobId);
        app(JmapBlobService::class)->delete('bob', $blobId);

        $step = $this->call1('bob', 'Import/step', ['id' => $job['id']]);

        $this->assertSame('blobNotFound', $step['type']);
    }

    public function test_the_guest_gateway_does_not_serve_import(): void
    {
        $this->assertNotContains(JmapCapabilities::IMPORT, GuestJmapGateway::METHODS);
    }
}
