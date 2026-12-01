<?php

declare(strict_types=1);

namespace Tests\Feature\LinkPreviews;

use App\Models\LinkPreviewImage;
use App\Services\Calendars\HostIpResolver;
use App\Services\LinkPreviews\LinkPreviewImageStore;
use App\Services\Settings\SettingKeys;
use App\Storage\WgwStorage;
use Illuminate\Console\Scheduling\Event as ScheduledEvent;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\LinkPreviewTestImages;
use Tests\Support\WgwDatabaseTestCase;

/**
 * POST /link-previews and GET /link-previews/images/{imageId} (#2492).
 */
final class LinkPreviewsApiTest extends WgwDatabaseTestCase
{
    private const PAGE = '<head><title>Hello page</title><meta property="og:image" content="https://cdn.test/cover.png"></head>';

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
        Storage::fake('wgw_data');
        $this->app->instance(HostIpResolver::class, new FakeHostIpResolver);
        Http::preventStrayRequests();
    }

    public function test_post_returns_the_issued_preview_with_a_local_image(): void
    {
        $png = LinkPreviewTestImages::png(1200, 630);
        Http::fake([
            'https://site.test/a' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
            'https://cdn.test/cover.png' => Http::response($png, 200),
            'https://site.test/favicon.ico' => Http::response('', 404),
        ]);

        $response = $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/a'])
            ->assertOk();

        $this->assertSame(['id', 'url', 'title', 'siteName', 'image'], array_keys($response->json()));
        $response->assertJsonPath('url', 'https://site.test/a')
            ->assertJsonPath('title', 'Hello page')
            ->assertJsonPath('siteName', 'site.test')
            ->assertJsonPath('image', ['id' => hash('sha256', $png), 'width' => 1200, 'height' => 630]);
    }

    public function test_post_validation_and_no_preview(): void
    {
        Http::fake();

        $this->asUser('alice')->postJson('/api/v1/link-previews', [])->assertStatus(400);
        $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => str_repeat('a', 2049)])->assertStatus(400);
        $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'http://169.254.169.254/'])
            ->assertStatus(422)
            ->assertJsonPath('code', 'no_preview');
        $this->flushHeaders()->postJson('/api/v1/link-previews', ['url' => 'https://site.test/a'])->assertStatus(401);
        Http::assertNothingSent();
    }

    public function test_post_refuses_the_host_the_request_came_in_on(): void
    {
        Http::fake();

        $this->asUser('alice')->postJson('http://chat.internal.test/api/v1/link-previews', ['url' => 'https://Chat.Internal.test./drive'])
            ->assertStatus(422);
        Http::assertNothingSent();
    }

    public function test_post_answers_404_when_the_admin_turned_previews_off(): void
    {
        $this->setAppSetting(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, false);
        Http::fake();

        $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/a'])
            ->assertNotFound();
        Http::assertNothingSent();
    }

    public function test_post_is_rate_limited_per_user_with_retry_after(): void
    {
        Http::fake(['*' => Http::response('', 404)]);
        for ($i = 0; $i < 10; $i++) {
            $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/'.$i])->assertStatus(422);
        }

        $limited = $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/x'])
            ->assertStatus(429)
            ->assertJsonPath('code', 'rate_limited');
        $this->assertGreaterThanOrEqual(1, (int) $limited->headers->get('Retry-After'));
        $this->asUser('bob')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/x'])->assertStatus(422);
    }

    public function test_image_is_served_with_the_spec_headers_to_any_signed_in_user(): void
    {
        $png = LinkPreviewTestImages::png(64, 64);
        $stored = $this->app->make(LinkPreviewImageStore::class)->store($png, LinkPreviewImageStore::KIND_IMAGE);
        $this->assertNotNull($stored);

        $response = $this->asUser('bob')->get('/api/v1/link-previews/images/'.$stored['id'])->assertOk();

        $this->assertSame($png, $response->getContent());
        $this->assertSame('image/png', $response->headers->get('Content-Type'));
        $this->assertSame('nosniff', $response->headers->get('X-Content-Type-Options'));
        $this->assertSame("default-src 'none'; sandbox", $response->headers->get('Content-Security-Policy'));
        $this->assertSame('immutable, max-age=31536000, private', $response->headers->get('Cache-Control'));
        $this->flushHeaders()->get('/api/v1/link-previews/images/'.$stored['id'])->assertStatus(401);
    }

    public function test_images_keep_serving_while_previews_are_off(): void
    {
        $stored = $this->app->make(LinkPreviewImageStore::class)->store(LinkPreviewTestImages::png(64, 64), LinkPreviewImageStore::KIND_IMAGE);
        $this->setAppSetting(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, false);

        $this->asUser('bob')->get('/api/v1/link-previews/images/'.($stored['id'] ?? ''))->assertOk();
    }

    public function test_a_non_hex_image_id_answers_404_without_touching_the_disk(): void
    {
        $disk = $this->createMock(Filesystem::class);
        $disk->expects($this->never())->method($this->anything());
        Storage::set('wgw_data', $disk);

        foreach ([
            str_repeat('A', 64),
            str_repeat('a', 63),
            str_repeat('a', 65),
            '..%2F..%2Fjwt%2Fprivate.pem',
            str_repeat('g', 64),
        ] as $id) {
            $this->asUser('alice')->get('/api/v1/link-previews/images/'.$id)->assertNotFound();
        }
    }

    public function test_an_unknown_or_pruned_image_answers_404(): void
    {
        $stored = $this->app->make(LinkPreviewImageStore::class)->store(LinkPreviewTestImages::png(64, 64), LinkPreviewImageStore::KIND_IMAGE);
        $this->assertNotNull($stored);
        Storage::disk('wgw_data')->delete(LinkPreviewImage::storageKey($stored['id']));

        $this->asUser('alice')->get('/api/v1/link-previews/images/'.$stored['id'])->assertNotFound();
        $this->asUser('alice')->get('/api/v1/link-previews/images/'.str_repeat('0', 64))->assertNotFound();
    }

    public function test_an_image_larger_than_the_cap_is_skipped_and_the_preview_keeps_its_text(): void
    {
        $this->app->instance(LinkPreviewImageStore::class, new LinkPreviewImageStore($this->app->make(WgwStorage::class), 100));
        Http::fake([
            'https://site.test/a' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
            'https://cdn.test/cover.png' => Http::response(LinkPreviewTestImages::png(600, 315, 500), 200),
            'https://site.test/favicon.ico' => Http::response('', 404),
        ]);

        $this->asUser('alice')->postJson('/api/v1/link-previews', ['url' => 'https://site.test/a'])
            ->assertOk()
            ->assertJsonPath('title', 'Hello page')
            ->assertJsonMissingPath('image');
        $this->assertSame(0, LinkPreviewImage::query()->count());
    }

    public function test_prune_command_is_scheduled_daily_and_deletes_images_unused_for_180_days(): void
    {
        Carbon::setTestNow('2026-01-01 00:00:00');
        $this->app->make(LinkPreviewImageStore::class)->store(LinkPreviewTestImages::png(64, 64), LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-06-30 00:00:00');
        $this->app->make(LinkPreviewImageStore::class)->store(LinkPreviewTestImages::png(65, 65), LinkPreviewImageStore::KIND_IMAGE);
        Carbon::setTestNow('2026-07-01 00:00:01');

        $this->assertSame(0, Artisan::call('wgw:link-previews:prune'));
        $this->assertSame(1, LinkPreviewImage::query()->count());

        // withSchedule registers events inside Artisan::starting, so boot this app's console first.
        Artisan::call('schedule:list');
        $event = collect(app(Schedule::class)->events())
            ->first(static fn (ScheduledEvent $event): bool => str_contains((string) $event->command, 'wgw:link-previews:prune'));
        $this->assertInstanceOf(ScheduledEvent::class, $event);
        $this->assertSame('0 0 * * *', $event->expression);
        $this->assertTrue($event->withoutOverlapping);
    }

    /** @var array<string, string> */
    private array $tokens = [];

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
