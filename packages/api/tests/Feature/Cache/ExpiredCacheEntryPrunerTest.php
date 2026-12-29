<?php

declare(strict_types=1);

namespace Tests\Feature\Cache;

use App\Services\LinkPreviews\LinkPreviewService;
use App\Support\Cache\ExpiredCacheEntryPruner;
use Illuminate\Console\Scheduling\Event as ScheduledEvent;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #3038: file and database cache stores keep an expired entry until the same
 * key is read again. Link previews (issued once, URLs pasted once) never are,
 * so their page titles and pasted URLs would stay for good without a sweep.
 */
final class ExpiredCacheEntryPrunerTest extends WgwDatabaseTestCase
{
    private string $directory = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->directory = sys_get_temp_dir().'/wgw-cache-prune-'.uniqid('', true);
        config([
            'cache.stores.prune_file' => ['driver' => 'file', 'path' => $this->directory],
            'cache.stores.prune_database' => ['driver' => 'database', 'connection' => 'wgw', 'table' => 'cache'],
        ]);
    }

    protected function tearDown(): void
    {
        File::deleteDirectory($this->directory);
        parent::tearDown();
    }

    public function test_the_file_store_loses_expired_and_old_unreadable_entries_and_keeps_live_and_recent_ones(): void
    {
        $store = Cache::store('prune_file');
        $store->put(LinkPreviewService::issuedKey('bob', '01JAAAAAAAAAAAAAAAAAAAAAAA'), ['url' => 'https://example.test/private-plan'], LinkPreviewService::ISSUED_TTL_SECONDS);
        $this->travel(2)->hours();
        $store->put('live', 'value', 300);
        $store->forever('forever', 'value');
        File::put($this->directory.'/being-written', '');
        touch($this->directory.'/being-written', Carbon::now()->getTimestamp());
        File::put($this->directory.'/crashed-write', '');
        touch($this->directory.'/crashed-write', Carbon::now()->getTimestamp() - ExpiredCacheEntryPruner::UNREADABLE_GRACE_SECONDS - 1);

        $result = app(ExpiredCacheEntryPruner::class)->prune('prune_file');

        $this->assertSame(['deleted' => 2, 'kept' => 3], $result);
        $this->assertFileExists($this->directory.'/being-written');
        $this->assertFileDoesNotExist($this->directory.'/crashed-write');
        $this->assertTrue($store->has('live'));
        $this->assertTrue($store->has('forever'));
        foreach (File::allFiles($this->directory) as $file) {
            $this->assertStringNotContainsString('private-plan', (string) File::get($file->getPathname()));
        }
    }

    public function test_the_database_store_loses_expired_rows_and_keeps_live_ones(): void
    {
        $store = Cache::store('prune_database');
        $store->put(LinkPreviewService::urlKey('https://example.test/'), ['preview' => ['title' => 'Quarterly numbers']], LinkPreviewService::RESULT_TTL_SECONDS);
        $this->travel(LinkPreviewService::RESULT_TTL_SECONDS + 1)->seconds();
        $store->put('live', 'value', 300);

        $result = app(ExpiredCacheEntryPruner::class)->prune('prune_database');

        $this->assertSame(['deleted' => 1, 'kept' => 1], $result);
        $this->assertSame(1, DB::connection('wgw')->table('cache')->count());
        $this->assertTrue($store->has('live'));
    }

    public function test_a_store_that_expires_on_its_own_is_left_alone(): void
    {
        $this->assertSame(['deleted' => 0, 'kept' => 0], app(ExpiredCacheEntryPruner::class)->prune('array'));
    }

    public function test_the_command_prunes_the_default_store_hourly(): void
    {
        config(['cache.default' => 'prune_file']);
        Cache::store('prune_file')->put('old', 'value', 60);
        $this->travel(2)->minutes();

        $this->assertSame(0, Artisan::call('wgw:cache:prune-expired'));
        $this->assertStringContainsString('Deleted 1 expired cache entr(ies); kept 0.', Artisan::output());

        $event = collect(app(Schedule::class)->events())
            ->first(static fn (ScheduledEvent $event): bool => str_contains((string) $event->command, 'wgw:cache:prune-expired'));
        $this->assertInstanceOf(ScheduledEvent::class, $event);
        $this->assertSame('0 * * * *', $event->expression);
        $this->assertTrue($event->withoutOverlapping);
    }
}
