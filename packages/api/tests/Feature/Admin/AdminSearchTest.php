<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\JmapFileNode;
use App\Models\SearchDocument;
use App\Services\Jmap\FileNodes\FileNodeReindexer;
use App\Services\Search\SearchReindexRunner;
use App\Services\Search\SearchReindexStateStore;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminSearchTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        app(WgwStorage::class)->files()->put('users/alice/admin-search.txt', 'Search reindex coverage');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_admin_can_run_and_read_search_reindex_state(): void
    {
        $token = $this->adminBearerToken();

        $this->assertReindexCompleted($token);

        $job = $this->adminJob($token, 'search_reindex');
        $this->assertFalse($job['inProgress']);
        $this->assertTrue($job['lastResult']['ok']);
    }

    /**
     * Issue #1063: on MySQL the unique (document, token, field) index treats
     * "één" and "een" as one value, which used to abort the whole reindex.
     */
    public function test_reindex_completes_when_a_file_has_accented_and_plain_spellings(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/spellings.txt', 'één een Straße strasse');

        $this->assertReindexCompleted($this->adminBearerToken());

        $this->assertTrue(SearchDocument::query()
            ->where('source_type', 'file')
            ->where('source_key', 'users/alice/spellings.txt')
            ->exists());
    }

    public function test_stale_reindex_state_clears_without_taking_the_lock(): void
    {
        $store = app(SearchReindexStateStore::class);
        $store->ensureDirs();
        $store->write([
            'phase' => 'indexing_file_nodes',
            'phase_updated_at' => date('c', time() - 700),
        ]);

        $lock = Cache::lock('search-reindex-runner', 900);
        $this->assertTrue($lock->get());
        try {
            $state = app(SearchReindexRunner::class)->getState();
            $this->assertFalse($state['inProgress']);
            $this->assertNull($state['phase']);
        } finally {
            $lock->release();
        }
    }

    public function test_backfill_progress_callback_can_stop_the_walk_before_files_are_minted(): void
    {
        $ticked = false;
        try {
            app(FileNodeReindexer::class)->reindexAll(progress: function (int $done, int $total) use (&$ticked): void {
                $this->assertGreaterThan(0, $done);
                $this->assertGreaterThanOrEqual($done, $total);
                $ticked = true;
                throw new \RuntimeException('Search reindex cancelled by user.');
            });
            $this->fail('Expected the progress callback to abort the backfill.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Search reindex cancelled by user.', $e->getMessage());
        }

        $this->assertTrue($ticked);
        $this->assertNull(
            JmapFileNode::query()
                ->where('storage_key', 'users/alice/admin-search.txt')
                ->whereNull('deleted_at')
                ->first(),
        );
    }

    public function test_cancel_search_reindex_when_idle_returns_bad_request(): void
    {
        $error = $this->updateAdminJob($this->adminBearerToken(), 'search_reindex', ['cancelRequested' => true]);
        $this->assertSame(400, $error['status'] ?? null);
        $this->assertSame('No search reindex is currently running.', $error['description'] ?? null);
    }

    public function test_cancel_a_running_reindex_asks_it_to_stop_and_returns_the_state(): void
    {
        $store = app(SearchReindexStateStore::class);
        $store->ensureDirs();
        $store->write(['phase' => 'indexing_file_nodes', 'phase_updated_at' => date('c')]);

        $this->assertNull($this->updateAdminJob($this->adminBearerToken(), 'search_reindex', ['cancelRequested' => true]));

        $this->assertTrue($store->read()['cancel_requested'] ?? false);
    }

    public function test_non_admin_cannot_run_search_reindex(): void
    {
        $this->assertAdminCapabilityRefused($this->userBearerToken(), 'AdminJob/set', ['create' => ['j' => ['kind' => 'search_reindex']]]);
        $this->assertAdminCapabilityRefused($this->carolBearerToken(), 'AdminJob/set', ['update' => ['search_reindex' => ['cancelRequested' => true]]], 'carol');
        $this->assertNull(app(SearchReindexStateStore::class)->read()['last_result'] ?? null);
    }

    /**
     * A 200-character hex string is longer than search_terms.token (120).
     * MySQL strict mode used to reject it and abort the whole reindex.
     */
    public function test_reindex_completes_when_a_file_has_a_token_longer_than_the_column(): void
    {
        app(WgwStorage::class)->files()->put(
            'users/alice/checksum.txt',
            'sha '.str_repeat('0123456789abcdef', 12).'01234567',
        );

        $this->assertReindexCompleted($this->adminBearerToken());
    }

    /**
     * Runs the reindex (in the request, as before) and checks the finished job's result.
     */
    private function assertReindexCompleted(string $token): void
    {
        $this->assertNull($this->startAdminJob($token, ['kind' => 'search_reindex']));
        $result = $this->adminJob($token, 'search_reindex')['lastResult'];
        $this->assertTrue($result['ok']);
        $this->assertSame('Search reindex completed.', $result['message']);
    }
}
