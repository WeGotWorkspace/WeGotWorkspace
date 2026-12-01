<?php

declare(strict_types=1);

namespace Tests\Feature\LinkPreviews;

use App\Exceptions\ApiHttpException;
use App\Models\LinkPreviewImage;
use App\Services\Calendars\HostIpResolver;
use App\Services\LinkPreviews\LinkPreviewService;
use App\Services\LinkPreviews\LinkPreviewUrls;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\LinkPreviewTestImages;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The fetch rules of outside link previews (#2492). No test reaches the
 * network: DNS is {@see FakeHostIpResolver}, HTTP is Http::fake.
 */
final class LinkPreviewServiceTest extends WgwDatabaseTestCase
{
    private const PUBLIC_IP = '93.184.216.34';

    private const OWN_HOST = 'wgw.example.com';

    private const PAGE = '<html><head><title>Hello page</title><meta property="og:description" content="About it"></head></html>';

    private FakeHostIpResolver $dns;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('wgw_data');
        config(['app.url' => 'https://'.self::OWN_HOST]);
        $this->dns = (new FakeHostIpResolver)
            ->map('localhost', ['127.0.0.1'])
            ->map('private.test', ['10.0.0.8'])
            ->map('rebind.test', ['1.1.1.1', '192.168.1.4']);
        $this->app->instance(HostIpResolver::class, $this->dns);
        Http::preventStrayRequests();
    }

    public function test_a_public_html_page_gets_a_text_preview(): void
    {
        Http::fake(['https://site.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html; charset=utf-8'])]);

        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertMatchesRegularExpression('/^[0-9A-HJKMNP-TV-Z]{26}$/', $preview['id']);
        $this->assertSame('https://site.test/a', $preview['url']);
        $this->assertSame('Hello page', $preview['title']);
        $this->assertSame('About it', $preview['description']);
        $this->assertSame('site.test', $preview['siteName']);
        $this->assertArrayNotHasKey('image', $preview);
        Http::assertSent(fn (Request $request): bool => $request->url() === 'https://site.test/a'
            && $request->header('User-Agent') === ['WeGotWorkspace-LinkPreview/1']
            && $request->header('Accept') === ['text/html,application/xhtml+xml']
            && ! $request->hasHeader('Authorization')
            && ! $request->hasHeader('Cookie'));
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function refusedUrls(): iterable
    {
        yield 'loopback literal' => ['http://127.0.0.1/x'];
        yield 'localhost' => ['http://localhost/x'];
        yield 'private' => ['http://10.0.0.8/x'];
        yield 'private by name' => ['https://private.test/x'];
        yield 'one private answer among public ones' => ['https://rebind.test/x'];
        yield 'link-local' => ['http://169.254.10.1/x'];
        yield 'metadata' => ['http://169.254.169.254/latest/meta-data'];
        yield 'ipv6 loopback' => ['http://[::1]/x'];
        yield 'ipv4-mapped ipv6' => ['http://[::ffff:127.0.0.1]/x'];
        yield 'ipv4-mapped ipv6 hex' => ['http://[::ffff:7f00:1]/x'];
        yield 'port 8080' => ['https://site.test:8080/x'];
        yield 'user info' => ['https://user:pass@site.test/x'];
        yield 'not http' => ['ftp://site.test/x'];
        yield 'not a url' => ['site dot test'];
        yield 'access_token' => ['https://site.test/cb?access_token=abc'];
        yield 'id_token' => ['https://site.test/cb?id_token=abc'];
        yield 'api_key' => ['https://site.test/cb?api_key=abc'];
        yield 'apikey' => ['https://site.test/cb?apikey=abc'];
        yield 'X-Amz-Signature' => ['https://site.test/f.pdf?X-Amz-Signature=abc'];
        yield 'state' => ['https://site.test/cb?state=abc'];
        yield 'own host' => ['https://wgw.example.com/drive/x'];
        yield 'own host with default port and case' => ['https://Wgw.Example.com:443/drive/x'];
        yield 'own host with trailing dot' => ['https://wgw.example.com./drive/x'];
    }

    #[DataProvider('refusedUrls')]
    public function test_refused_urls_answer_no_preview_without_a_request(string $url): void
    {
        Http::fake();

        $this->assertNoPreview(fn () => $this->service()->create('alice', $url, null));
        Http::assertNothingSent();
    }

    public function test_the_request_host_counts_as_our_own_host(): void
    {
        Http::fake();

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://intranet.example/doc', 'Intranet.Example:443'));
        Http::assertNothingSent();
    }

    public function test_an_absolute_base_uri_setting_counts_as_our_own_host(): void
    {
        $this->setAppSetting('base_uri', 'https://dav.example.org/');
        Http::fake();

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://dav.example.org/files', null));
        Http::assertNothingSent();
    }

    public function test_harmless_query_keys_are_still_fetched(): void
    {
        Http::fake(['https://site.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html'])]);

        foreach (['page=2', 'author=me', 'design=new'] as $query) {
            $this->assertSame('Hello page', $this->service()->create('alice', 'https://site.test/a?'.$query, null)['title']);
        }
        $this->assertSame(3, $this->pageRequests());
    }

    public function test_an_outside_host_on_the_same_cdn_ip_as_us_still_gets_a_card(): void
    {
        $this->dns->map(self::OWN_HOST, [self::PUBLIC_IP])->map('neighbour.test', [self::PUBLIC_IP]);
        Http::fake(['https://neighbour.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html'])]);

        $this->assertSame('Hello page', $this->service()->create('alice', 'https://neighbour.test/a', null)['title']);
    }

    public function test_a_redirect_to_a_private_ip_is_refused(): void
    {
        Http::fake([
            'https://short.test/*' => Http::response('', 302, ['Location' => 'http://10.0.0.5/admin']),
            '*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
        ]);

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://short.test/a', null));
        Http::assertSentCount(1);
    }

    public function test_a_redirect_to_our_own_host_is_refused(): void
    {
        $this->dns->map(self::OWN_HOST, [self::PUBLIC_IP]);
        Http::fake([
            'https://short.test/*' => Http::response('', 301, ['Location' => 'https://WGW.example.com./drive/secret']),
            '*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
        ]);

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://short.test/a', null));
        Http::assertSentCount(1);
    }

    public function test_a_redirect_keeps_the_pasted_url_and_is_followed_up_to_three_hops(): void
    {
        Http::fake([
            'https://short.test/a' => Http::response('', 302, ['Location' => 'https://site.test/1']),
            'https://site.test/1' => Http::response('', 302, ['Location' => '/2']),
            'https://site.test/2' => Http::response('', 302, ['Location' => '3']),
            'https://site.test/3' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
        ]);

        $preview = $this->service()->create('alice', 'https://short.test/a', null);

        $this->assertSame('https://short.test/a', $preview['url']);
        $this->assertSame('site.test', $preview['siteName']);
        Http::assertSentCount(4);
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function tokenRedirects(): iterable
    {
        yield 'token' => ['https://site.test/login?token=abc'];
        yield 'code' => ['https://site.test/cb?code=abc'];
        yield 'relative with signature' => ['/f.pdf?X-Amz-Signature=abc'];
    }

    #[DataProvider('tokenRedirects')]
    public function test_a_redirect_to_a_token_like_url_is_a_permanent_miss_without_requesting_it(string $location): void
    {
        Http::fake([
            'https://short.test/*' => Http::response('', 302, ['Location' => $location]),
            '*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
        ]);
        $key = LinkPreviewService::urlKey((string) LinkPreviewUrls::normalize('https://short.test/a'));

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://short.test/a', null));

        Http::assertSentCount(1);
        $this->travel(5 * 60 + 59)->minutes();
        $this->assertTrue(Cache::has($key));
    }

    public function test_a_slow_page_leaves_no_budget_for_image_or_icon_but_keeps_its_text(): void
    {
        Http::fake([
            'https://site.test/a' => function () {
                $this->travel(LinkPreviewService::BUDGET_SECONDS - 0.5)->seconds();

                return Http::response(
                    '<head><title>Slow page</title><meta property="og:image" content="https://cdn.test/cover.png"></head>',
                    200,
                    ['Content-Type' => 'text/html'],
                );
            },
            '*' => Http::response(LinkPreviewTestImages::png(600, 315), 200),
        ]);

        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertSame('Slow page', $preview['title']);
        $this->assertArrayNotHasKey('image', $preview);
        $this->assertArrayNotHasKey('icon', $preview);
        Http::assertSentCount(1);
    }

    public function test_later_fetches_get_only_the_time_that_is_left(): void
    {
        $timeouts = [];
        Http::fake(function (Request $request, array $options) use (&$timeouts) {
            $timeouts[$request->url()] = [$options['timeout'], $options['connect_timeout']];
            if ($request->url() === 'https://site.test/a') {
                $this->travel(8)->seconds();

                return Http::response(
                    '<head><title>T</title><meta property="og:image" content="https://cdn.test/cover.png"></head>',
                    200,
                    ['Content-Type' => 'text/html'],
                );
            }

            return Http::response(LinkPreviewTestImages::png(600, 315), 200);
        });

        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertArrayHasKey('image', $preview);
        $this->assertEqualsWithDelta(6.0, $timeouts['https://site.test/a'][0], 0.01);
        $this->assertEqualsWithDelta(3.0, $timeouts['https://site.test/a'][1], 0.01);
        $this->assertEqualsWithDelta(2.0, $timeouts['https://cdn.test/cover.png'][0], 0.01);
        $this->assertEqualsWithDelta(2.0, $timeouts['https://cdn.test/cover.png'][1], 0.01);
        $this->assertEqualsWithDelta(2.0, $timeouts['https://site.test/favicon.ico'][0], 0.01);
    }

    public function test_slow_dns_on_a_redirect_chain_stops_at_the_budget(): void
    {
        $this->app->instance(HostIpResolver::class, new class(fn (int $seconds) => $this->travel($seconds)->seconds()) extends HostIpResolver
        {
            /** @param  \Closure(int): mixed  $burn */
            public function __construct(private readonly \Closure $burn) {}

            public function resolve(string $host): array
            {
                ($this->burn)(4);

                return ['93.184.216.34'];
            }
        });
        Http::fake([
            'https://short.test/a' => Http::response('', 302, ['Location' => 'https://site.test/1']),
            'https://site.test/1' => Http::response('', 302, ['Location' => 'https://site.test/2']),
            '*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html']),
        ]);
        $key = LinkPreviewService::urlKey((string) LinkPreviewUrls::normalize('https://short.test/a'));

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://short.test/a', null));

        // Two lookups leave 2 s; the third spends them, so its request never starts.
        Http::assertSentCount(2);
        Http::assertNotSent(fn (Request $request): bool => $request->url() === 'https://site.test/2');
        $this->travel(6)->minutes();
        $this->assertFalse(Cache::has($key), 'a spent budget is a temporary miss');
    }

    public function test_more_than_three_redirects_is_refused(): void
    {
        Http::fake([
            'https://site.test/*' => fn (Request $request) => Http::response('', 302, ['Location' => $request->url().'x']),
        ]);

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/a', null));
        Http::assertSentCount(4);
    }

    public function test_a_page_that_is_not_html_has_no_preview(): void
    {
        Http::fake(['https://site.test/*' => Http::response('%PDF-1.7', 200, ['Content-Type' => 'application/pdf'])]);

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/file.pdf', null));
    }

    public function test_a_page_over_512_kb_is_read_up_to_the_cap(): void
    {
        $head = '<html><head><title>Big page</title></head><body>';
        $tail = '<head><title>Never read</title></head>';
        $body = $head.str_repeat('x', 600 * 1024).$tail;
        Http::fake(['https://site.test/*' => Http::response($body, 200, ['Content-Type' => 'text/html'])]);

        $this->assertSame('Big page', $this->service()->create('alice', 'https://site.test/big', null)['title']);
    }

    public function test_a_title_past_512_kb_is_not_read(): void
    {
        $body = '<html>'.str_repeat(' ', 513 * 1024).'<head><title>Late</title></head>';
        Http::fake(['https://site.test/*' => Http::response($body, 200, ['Content-Type' => 'text/html'])]);

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/late', null));
    }

    public function test_og_image_and_icon_are_downloaded_to_our_store(): void
    {
        $png = LinkPreviewTestImages::png(600, 315);
        $ico = LinkPreviewTestImages::ico(32);
        Http::fake([
            'https://site.test/a' => Http::response(
                '<head><title>T</title><meta property="og:image" content="https://cdn.test/cover.png"><link rel="icon" href="/favicon.ico"></head>',
                200,
                ['Content-Type' => 'text/html'],
            ),
            'https://cdn.test/cover.png' => Http::response($png, 200, ['Content-Type' => 'text/html']),
            'https://site.test/favicon.ico' => Http::response($ico, 200),
        ]);

        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertSame(['id' => hash('sha256', $png), 'width' => 600, 'height' => 315], $preview['image']);
        $this->assertSame(['id' => hash('sha256', $ico)], $preview['icon']);
        Storage::disk('wgw_data')->assertExists(LinkPreviewImage::storageKey(hash('sha256', $png)));
        $this->assertSame('image/x-icon', LinkPreviewImage::query()->findOrFail(hash('sha256', $ico))->mime);
        Http::assertSent(fn (Request $request): bool => $request->url() === 'https://cdn.test/cover.png'
            && $request->header('Accept') === ['image/png,image/jpeg,image/webp,image/gif,image/x-icon;q=0.9']);
    }

    public function test_an_og_image_url_with_a_token_like_key_is_not_fetched(): void
    {
        Http::fake([
            'https://site.test/a' => Http::response(
                '<head><title>T</title><meta property="og:image" content="https://cdn.test/i.png?X-Amz-Signature=abc"><link rel="icon" href="/i.png?token=1"></head>',
                200,
                ['Content-Type' => 'text/html'],
            ),
            'https://site.test/favicon.ico' => Http::response('', 404),
        ]);

        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertSame('T', $preview['title']);
        $this->assertArrayNotHasKey('image', $preview);
        $this->assertArrayNotHasKey('icon', $preview);
        Http::assertNotSent(fn (Request $request): bool => str_contains($request->url(), 'cdn.test')
            || str_contains($request->url(), 'token='));
    }

    public function test_an_svg_or_fake_png_image_drops_only_the_image(): void
    {
        Http::fake([
            'https://site.test/svg' => Http::response('<head><title>S</title><meta property="og:image" content="https://cdn.test/i.svg"></head>', 200, ['Content-Type' => 'text/html']),
            'https://site.test/fake' => Http::response('<head><title>F</title><meta property="og:image" content="https://cdn.test/i.png"></head>', 200, ['Content-Type' => 'text/html']),
            'https://cdn.test/i.svg' => Http::response(LinkPreviewTestImages::svg(), 200, ['Content-Type' => 'image/svg+xml']),
            'https://cdn.test/i.png' => Http::response(LinkPreviewTestImages::fakePng(), 200, ['Content-Type' => 'image/png']),
            'https://site.test/favicon.ico' => Http::response('', 404),
        ]);

        $svg = $this->service()->create('alice', 'https://site.test/svg', null);
        $fake = $this->service()->create('alice', 'https://site.test/fake', null);

        $this->assertSame('S', $svg['title']);
        $this->assertArrayNotHasKey('image', $svg);
        $this->assertSame('F', $fake['title']);
        $this->assertArrayNotHasKey('image', $fake);
        $this->assertSame(0, LinkPreviewImage::query()->count());
    }

    /**
     * @return iterable<string, array{0: int}>
     */
    public static function temporaryStatuses(): iterable
    {
        yield '503' => [503];
        yield '429' => [429];
    }

    #[DataProvider('temporaryStatuses')]
    public function test_a_temporary_failure_is_cached_for_five_minutes(int $status): void
    {
        Http::fake(['https://site.test/*' => Http::response('', $status)]);
        $key = LinkPreviewService::urlKey((string) LinkPreviewUrls::normalize('https://site.test/a'));

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/a', null));

        $this->travel(4)->minutes();
        $this->assertTrue(Cache::has($key));
        $this->travel(2)->minutes();
        $this->assertFalse(Cache::has($key));
    }

    public function test_a_connection_error_is_cached_for_five_minutes(): void
    {
        Http::fake(['https://site.test/*' => Http::failedConnection()]);
        $key = LinkPreviewService::urlKey((string) LinkPreviewUrls::normalize('https://site.test/a'));

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/a', null));

        $this->travel(4)->minutes();
        $this->assertTrue(Cache::has($key));
        $this->travel(2)->minutes();
        $this->assertFalse(Cache::has($key));
    }

    public function test_a_404_is_a_permanent_miss_for_six_hours(): void
    {
        Http::fake(['https://site.test/*' => Http::response('', 404)]);
        $key = LinkPreviewService::urlKey((string) LinkPreviewUrls::normalize('https://site.test/a'));

        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://site.test/a', null));
        $this->assertNoPreview(fn () => $this->service()->create('alice', 'https://Site.test:443/a#again', null));

        Http::assertSentCount(1);
        $this->travel(5 * 60 + 59)->minutes();
        $this->assertTrue(Cache::has($key));
        $this->travel(2)->minutes();
        $this->assertFalse(Cache::has($key));
    }

    public function test_a_cached_preview_is_issued_again_without_a_fetch_but_still_counts(): void
    {
        Http::fake(['https://site.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html'])]);

        $first = $this->service()->create('alice', 'https://site.test/a', null);
        $second = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertNotSame($first['id'], $second['id']);
        $this->assertSame(1, $this->pageRequests());
        $this->assertSame(2, RateLimiter::attempts('link-previews:user:alice'));
    }

    public function test_issued_previews_resolve_only_for_their_user_and_for_one_hour(): void
    {
        Http::fake(['https://site.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html'])]);
        $preview = $this->service()->create('alice', 'https://site.test/a', null);

        $this->assertSame([$preview], $this->service()->resolveIssued('alice', [$preview['id']]));
        $this->assertSame([], $this->service()->resolveIssued('bob', [$preview['id']]));
        $this->assertSame([], $this->service()->resolveIssued('alice', ['not-a-ulid', '01ARZ3NDEKTSV4RRFFQ69G5FAV']));

        $this->travel(61)->minutes();
        $this->assertSame([], $this->service()->resolveIssued('alice', [$preview['id']]));
    }

    public function test_the_eleventh_request_in_a_minute_is_rate_limited(): void
    {
        Http::fake(['https://site.test/*' => Http::response(self::PAGE, 200, ['Content-Type' => 'text/html'])]);
        for ($i = 0; $i < 10; $i++) {
            $this->service()->create('alice', 'https://site.test/a', null);
        }

        try {
            $this->service()->create('alice', 'https://site.test/a', null);
            $this->fail('Expected a 429.');
        } catch (ApiHttpException $exception) {
            $this->assertSame(429, $exception->getStatusCode());
            $this->assertSame('rate_limited', $exception->errorCode());
        }
        $this->assertSame('Hello page', $this->service()->create('bob', 'https://site.test/a', null)['title']);
    }

    private function service(): LinkPreviewService
    {
        return $this->app->make(LinkPreviewService::class);
    }

    /** Requests other than the `/favicon.ico` fallback. */
    private function pageRequests(): int
    {
        return Http::recorded(fn (Request $request): bool => ! str_ends_with($request->url(), '/favicon.ico'))->count();
    }

    private function assertNoPreview(callable $call): void
    {
        try {
            $call();
            $this->fail('Expected 422 no_preview.');
        } catch (ApiHttpException $exception) {
            $this->assertSame(422, $exception->getStatusCode());
            $this->assertSame('no_preview', $exception->errorCode());
        }
    }
}
