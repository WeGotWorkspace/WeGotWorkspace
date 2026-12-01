<?php

declare(strict_types=1);

namespace Tests\Feature\LinkPreviews;

use App\Models\LinkPreviewImage;
use App\Services\LinkPreviews\LinkPreviewImageStore;
use App\Storage\WgwStorage;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;
use Tests\Support\LinkPreviewTestImages;
use Tests\Support\WgwDatabaseTestCase;

final class LinkPreviewImageStoreTest extends WgwDatabaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('wgw_data');
    }

    public function test_accepts_png_gif_and_ico_icons_by_magic_bytes(): void
    {
        $this->assertSame(['mime' => 'image/png', 'width' => 64, 'height' => 48], LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(64, 48), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertSame(['mime' => 'image/gif', 'width' => 40, 'height' => 40], LinkPreviewImageStore::inspect(LinkPreviewTestImages::gif(40, 40), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertSame(['mime' => 'image/x-icon', 'width' => 32, 'height' => 32], LinkPreviewImageStore::inspect(LinkPreviewTestImages::ico(32), LinkPreviewImageStore::KIND_ICON));
    }

    public function test_refuses_svg_fake_png_and_ico_as_a_preview_image(): void
    {
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::svg(), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::svg(), LinkPreviewImageStore::KIND_ICON));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::fakePng(), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect("\xFF\xD8\xFF".substr(LinkPreviewTestImages::png(64, 64), 3), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::ico(64), LinkPreviewImageStore::KIND_IMAGE));
    }

    public function test_refuses_images_that_are_too_small_or_too_large(): void
    {
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(31, 200), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(4097, 200), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNotNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(32, 4096), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(64, 64, LinkPreviewImageStore::IMAGE_MAX_BYTES), LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(15, 15), LinkPreviewImageStore::KIND_ICON));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(257, 257), LinkPreviewImageStore::KIND_ICON));
        $this->assertNull(LinkPreviewImageStore::inspect(LinkPreviewTestImages::png(64, 64, LinkPreviewImageStore::ICON_MAX_BYTES), LinkPreviewImageStore::KIND_ICON));
    }

    public function test_stores_content_addressed_and_reuses_the_same_bytes(): void
    {
        $png = LinkPreviewTestImages::png(64, 48);
        $id = hash('sha256', $png);

        $first = $this->store(10_000)->store($png, LinkPreviewImageStore::KIND_IMAGE);
        $second = $this->store(10_000)->store($png, LinkPreviewImageStore::KIND_IMAGE);

        $this->assertSame(['id' => $id, 'width' => 64, 'height' => 48], $first);
        $this->assertSame($first, $second);
        $this->assertSame(1, LinkPreviewImage::query()->count());
        Storage::disk('wgw_data')->assertExists('link-preview-images/'.substr($id, 0, 2).'/'.$id);
    }

    public function test_an_image_that_would_cross_the_cap_evicts_the_oldest_first(): void
    {
        $old = LinkPreviewTestImages::png(64, 64, 300);
        $newer = LinkPreviewTestImages::png(65, 65, 300);
        $incoming = LinkPreviewTestImages::png(66, 66, 300);
        $cap = strlen($old) + strlen($newer) + 10;
        $store = $this->store($cap);

        Carbon::setTestNow('2026-12-01 10:00:00');
        $store->store($old, LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-12-01 11:00:00');
        $store->store($newer, LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-12-01 12:00:00');
        $stored = $store->store($incoming, LinkPreviewImageStore::KIND_IMAGE);

        $this->assertNotNull($stored);
        $this->assertNull(LinkPreviewImage::query()->find(hash('sha256', $old)));
        Storage::disk('wgw_data')->assertMissing(LinkPreviewImage::storageKey(hash('sha256', $old)));
        $this->assertNotNull(LinkPreviewImage::query()->find(hash('sha256', $newer)));
        $this->assertLessThanOrEqual($cap, (int) LinkPreviewImage::query()->sum('bytes'));
    }

    public function test_images_no_message_embeds_are_evicted_before_embedded_ones(): void
    {
        $embedded = LinkPreviewTestImages::png(64, 64, 300);
        $loose = LinkPreviewTestImages::png(65, 65, 300);
        $incoming = LinkPreviewTestImages::png(66, 66, 300);
        $store = $this->store(strlen($embedded) + strlen($loose) + 10);

        Carbon::setTestNow('2026-12-01 10:00:00');
        $store->store($embedded, LinkPreviewImageStore::KIND_IMAGE);
        $store->touch([hash('sha256', $embedded)]);
        Carbon::setTestNow('2026-12-01 11:00:00');
        $store->store($loose, LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-12-01 12:00:00');

        $this->assertNotNull($store->store($incoming, LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNotNull(LinkPreviewImage::query()->find(hash('sha256', $embedded)), 'the older but embedded image stays');
        $this->assertNull(LinkPreviewImage::query()->find(hash('sha256', $loose)));
    }

    public function test_embedded_images_are_evicted_oldest_first_once_no_loose_ones_are_left(): void
    {
        $older = LinkPreviewTestImages::png(64, 64, 300);
        $newer = LinkPreviewTestImages::png(65, 65, 300);
        $incoming = LinkPreviewTestImages::png(66, 66, 300);
        $store = $this->store(strlen($older) + strlen($newer) + 10);

        Carbon::setTestNow('2026-12-01 10:00:00');
        $store->store($older, LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-12-01 11:00:00');
        $store->store($newer, LinkPreviewImageStore::KIND_IMAGE);
        $store->touch([hash('sha256', $older)]);
        $store->touch([hash('sha256', $newer)]);
        Carbon::setTestNow('2026-12-01 10:30:00');
        $store->touch([hash('sha256', $older)]);
        Carbon::setTestNow('2026-12-01 12:00:00');

        $this->assertNotNull($store->store($incoming, LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImage::query()->find(hash('sha256', $older)));
        $this->assertNotNull(LinkPreviewImage::query()->find(hash('sha256', $newer)));
    }

    public function test_touch_sets_embedded_at_once_and_bumps_last_used_each_time(): void
    {
        $png = LinkPreviewTestImages::png(64, 64);
        $id = hash('sha256', $png);
        $store = $this->store(10_000);
        Carbon::setTestNow('2026-12-01 10:00:00');
        $store->store($png, LinkPreviewImageStore::KIND_IMAGE);
        $this->assertNull(LinkPreviewImage::query()->findOrFail($id)->embedded_at);

        Carbon::setTestNow('2026-12-01 11:00:00');
        $store->touch([$id]);
        Carbon::setTestNow('2026-12-01 12:00:00');
        $store->touch([$id]);

        $image = LinkPreviewImage::query()->findOrFail($id);
        $this->assertSame('2026-12-01 11:00:00', $image->embedded_at?->format('Y-m-d H:i:s'));
        $this->assertSame('2026-12-01 12:00:00', $image->last_used_at->format('Y-m-d H:i:s'));
    }

    public function test_a_write_waits_for_the_lock_and_skips_the_image_when_it_stays_taken(): void
    {
        $png = LinkPreviewTestImages::png(64, 64);
        $held = Cache::lock(LinkPreviewImageStore::WRITE_LOCK, 30);
        $this->assertTrue($held->get());

        $this->assertNull($this->store(10_000)->store($png, LinkPreviewImageStore::KIND_IMAGE));
        $this->assertSame(0, LinkPreviewImage::query()->count());
        Storage::disk('wgw_data')->assertMissing(LinkPreviewImage::storageKey(hash('sha256', $png)));

        $held->release();
        $this->assertNotNull($this->store(10_000)->store($png, LinkPreviewImageStore::KIND_IMAGE));
    }

    public function test_the_cap_is_read_from_the_table_on_every_write(): void
    {
        $first = LinkPreviewTestImages::png(64, 64, 300);
        $second = LinkPreviewTestImages::png(65, 65, 300);
        $cap = strlen($first) + strlen($second) - 1;

        // Two store instances, as two PHP-FPM requests would have.
        $this->store($cap)->store($first, LinkPreviewImageStore::KIND_IMAGE);
        $this->store($cap)->store($second, LinkPreviewImageStore::KIND_IMAGE);

        $this->assertSame([hash('sha256', $second)], LinkPreviewImage::query()->pluck('id')->all());
    }

    public function test_an_image_larger_than_the_whole_cap_is_not_written(): void
    {
        $small = LinkPreviewTestImages::png(64, 64);
        $big = LinkPreviewTestImages::png(64, 64, 2000);
        $store = $this->store(1000);
        $store->store($small, LinkPreviewImageStore::KIND_IMAGE);

        $this->assertNull($store->store($big, LinkPreviewImageStore::KIND_IMAGE));
        $this->assertNull(LinkPreviewImage::query()->find(hash('sha256', $big)));
        Storage::disk('wgw_data')->assertMissing(LinkPreviewImage::storageKey(hash('sha256', $big)));
        $this->assertNotNull(LinkPreviewImage::query()->find(hash('sha256', $small)));
    }

    public function test_touch_bumps_last_used_and_prune_removes_images_unused_for_180_days(): void
    {
        $kept = LinkPreviewTestImages::png(64, 64);
        $stale = LinkPreviewTestImages::png(65, 65);
        Carbon::setTestNow('2026-01-01 00:00:00');
        $store = $this->store(10_000);
        $store->store($kept, LinkPreviewImageStore::KIND_IMAGE);
        $store->store($stale, LinkPreviewImageStore::KIND_IMAGE);

        Carbon::setTestNow('2026-05-01 00:00:00');
        $store->touch([hash('sha256', $kept), 'not-an-id']);
        Carbon::setTestNow('2026-07-01 00:00:00');

        $this->assertSame(1, $store->prune(LinkPreviewImageStore::PRUNE_AFTER_DAYS));
        $this->assertSame([hash('sha256', $kept)], LinkPreviewImage::query()->pluck('id')->all());
        Storage::disk('wgw_data')->assertMissing(LinkPreviewImage::storageKey(hash('sha256', $stale)));
    }

    public function test_prune_removes_every_stale_image_across_more_than_one_chunk(): void
    {
        Carbon::setTestNow('2026-07-01 00:00:00');
        $ids = [];
        for ($i = 0; $i < 450; $i++) {
            $id = hash('sha256', 'stale-'.$i);
            $ids[] = $id;
            LinkPreviewImage::query()->create([
                'id' => $id,
                'bytes' => 10,
                'mime' => 'image/png',
                'width' => 64,
                'height' => 64,
                // Last-used order deliberately unrelated to id order.
                'last_used_at' => Carbon::parse('2026-01-01 00:00:00')->addSeconds(($i * 7919) % 450),
            ]);
        }
        $fresh = hash('sha256', 'fresh');
        LinkPreviewImage::query()->create(['id' => $fresh, 'bytes' => 10, 'mime' => 'image/png', 'width' => 64, 'height' => 64, 'last_used_at' => now()]);

        $this->assertSame(450, $this->store(10_000)->prune(LinkPreviewImageStore::PRUNE_AFTER_DAYS));
        $this->assertSame([$fresh], LinkPreviewImage::query()->pluck('id')->all());
    }

    private function store(int $cap): LinkPreviewImageStore
    {
        return new LinkPreviewImageStore($this->app->make(WgwStorage::class), $cap);
    }
}
