<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Services\Calendars\HostIpResolver;
use App\Services\Mail\Images\MailImageCache;
use App\Services\Mail\Images\MailImageProxy;
use App\Services\Mail\Images\MailImageSigner;
use App\Support\Net\SsrfSafeHttpFetcher;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Testing\TestResponse;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\LinkPreviewTestImages;
use Tests\Support\WgwDatabaseTestCase;

/** The mail image proxy (#401): signature, guard, limits, cache, revalidation, eviction. */
final class MailImageProxyTest extends WgwDatabaseTestCase
{
    private string $dir;

    private int $now = 1_800_000_000;

    private FakeHostIpResolver $dns;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
        Http::preventStrayRequests();
        $this->dir = sys_get_temp_dir().'/wgw-mail-images-'.bin2hex(random_bytes(4));
        $this->dns = new FakeHostIpResolver;
        $this->app->instance(HostIpResolver::class, $this->dns);
        $this->app->instance(MailImageCache::class, MailImageCache::at($this->dir));
        $this->app->bind(MailImageProxy::class, fn (): MailImageProxy => new MailImageProxy(
            $this->app->make(SsrfSafeHttpFetcher::class),
            $this->app->make(MailImageCache::class),
            fn (): int => $this->now,
        ));
    }

    protected function tearDown(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir));
        parent::tearDown();
    }

    public function test_only_a_url_signed_for_this_user_is_fetched(): void
    {
        Http::fake();
        $url = 'https://news.example.test/logo.png';
        $this->image('alice', $url, 'nope')->assertStatus(404);
        $bobs = app(MailImageSigner::class)->sign('bob', $url);
        $this->image('alice', $url, $bobs)->assertStatus(404);
        $this->image('alice', 'https://news.example.test/other.png', app(MailImageSigner::class)->sign('alice', $url))
            ->assertStatus(404);
        $this->flushHeaders()->get('/api/v1/mail/images?url='.urlencode($url).'&sig=x')->assertStatus(401);
        Http::assertNothingSent();
    }

    public function test_a_configured_cap_below_the_fetch_limit_still_holds_a_fetched_image(): void
    {
        config(['wgw.mail_image_cache_path' => $this->dir.'/capped', 'wgw.mail_image_cache_bytes' => 1024 * 1024]);
        $cache = MailImageCache::fromConfig();
        $bytes = str_repeat('x', MailImageProxy::MAX_BYTES - 1024);
        $cache->putImage(MailImageCache::key('big'), $bytes, 'image/png', null, null, $this->now + 100);
        $this->assertNotNull($cache->get(MailImageCache::key('big')));
    }

    public function test_a_missing_image_answers_with_the_error_and_code_the_clients_read(): void
    {
        Http::fake();
        $url = 'https://news.example.test/logo.png';
        $this->image('alice', $url, 'nope')->assertStatus(404)
            ->assertJsonPath('code', 'not_found')
            ->assertJsonPath('detail', 'The image could not be loaded.');
    }

    public function test_serves_the_image_with_private_long_caching_and_no_sniffing(): void
    {
        $png = LinkPreviewTestImages::png(40, 40);
        Http::fake(['news.example.test/*' => Http::response($png, 200, ['Content-Type' => 'text/plain'])]);
        $response = $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        $this->assertSame('image/png', $response->headers->get('Content-Type'));
        $this->assertStringContainsString('private', (string) $response->headers->get('Cache-Control'));
        $this->assertStringContainsString('max-age=2592000', (string) $response->headers->get('Cache-Control'));
        $this->assertSame('nosniff', $response->headers->get('X-Content-Type-Options'));
        $this->assertStringContainsString('sandbox', (string) $response->headers->get('Content-Security-Policy'));
        $this->assertSame($png, $response->getFile()->getContent());
        Http::assertSent(fn (Request $request): bool => $request->header('User-Agent') === [MailImageProxy::USER_AGENT]
            && $request->header('Cookie') === [] && $request->header('Referer') === []);
    }

    public function test_one_fetch_serves_every_user_until_it_is_stale(): void
    {
        Http::fake(['news.example.test/*' => Http::response(LinkPreviewTestImages::png(40, 40), 200, ['Cache-Control' => 'max-age=60'])]);
        $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        $this->signedImage('bob', 'https://news.example.test/logo.png')->assertOk();
        Http::assertSentCount(1);
        // max-age=60 is clamped to a day.
        $this->now += 86_000;
        $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        Http::assertSentCount(1);
    }

    public function test_a_stale_image_is_revalidated_and_a_304_keeps_it(): void
    {
        $png = LinkPreviewTestImages::png(40, 40);
        $calls = 0;
        Http::fake(function (Request $request) use (&$calls, $png) {
            $calls++;
            if ($request->header('If-None-Match') === ['"v1"']) {
                $this->assertSame(['Mon, 01 Dec 2026 10:00:00 GMT'], $request->header('If-Modified-Since'));

                return Http::response('', 304);
            }

            return Http::response($png, 200, ['ETag' => '"v1"', 'Last-Modified' => 'Mon, 01 Dec 2026 10:00:00 GMT']);
        });
        $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        $this->now += MailImageProxy::MIN_FRESH_SECONDS + 1;
        $response = $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        $this->assertSame($png, $response->getFile()->getContent());
        $this->assertSame(2, $calls);
        $this->signedImage('alice', 'https://news.example.test/logo.png')->assertOk();
        $this->assertSame(2, $calls, 'fresh again after the 304');
    }

    public function test_private_loopback_link_local_and_a_redirect_to_them_are_refused(): void
    {
        $this->dns->map('inside.example.test', ['10.0.0.5'])->map('v6.example.test', ['fe80::1']);
        Http::fake([
            'jump.example.test/*' => Http::response('', 302, ['Location' => 'http://127.0.0.1/admin.png']),
            '*' => Http::response(LinkPreviewTestImages::png(40, 40)),
        ]);
        foreach ([
            'http://127.0.0.1/a.png', 'http://169.254.169.254/latest', 'https://inside.example.test/a.png',
            'https://v6.example.test/a.png', 'http://[::1]/a.png', 'https://jump.example.test/a.png',
            'https://news.example.test:8080/a.png',
        ] as $url) {
            $this->signedImage('alice', $url)->assertStatus(404);
        }
        Http::assertSentCount(1);
        Http::assertSent(fn (Request $request): bool => str_contains($request->url(), 'jump.example.test'));
    }

    public function test_too_large_not_an_image_and_svg_are_refused_and_remembered_for_a_while(): void
    {
        Http::fake([
            'big.example.test/*' => Http::response(LinkPreviewTestImages::png(40, 40, MailImageProxy::MAX_BYTES)),
            'page.example.test/*' => Http::response('<html>hi</html>', 200, ['Content-Type' => 'image/png']),
            'svg.example.test/*' => Http::response(LinkPreviewTestImages::svg(), 200, ['Content-Type' => 'image/svg+xml']),
        ]);
        foreach (['https://big.example.test/a.png', 'https://page.example.test/a.png', 'https://svg.example.test/a.svg'] as $url) {
            $this->signedImage('alice', $url)->assertStatus(404);
            $this->signedImage('alice', $url)->assertStatus(404);
        }
        Http::assertSentCount(3);
        $this->now += MailImageProxy::FAILURE_SECONDS + 1;
        $this->signedImage('alice', 'https://page.example.test/a.png')->assertStatus(404);
        Http::assertSentCount(4);
    }

    public function test_freshness_is_clamped_between_a_day_and_thirty_days(): void
    {
        $proxy = $this->app->make(MailImageProxy::class);
        $this->assertSame(86_400, $proxy->freshFor([]));
        $this->assertSame(86_400, $proxy->freshFor(['cache-control' => 'no-cache, max-age=0']));
        $this->assertSame(3 * 86_400, $proxy->freshFor(['cache-control' => 'public, max-age=259200']));
        $this->assertSame(30 * 86_400, $proxy->freshFor(['cache-control' => 'max-age=99999999']));
        $this->assertSame(2 * 86_400, $proxy->freshFor(['expires' => gmdate('D, d M Y H:i:s \G\M\T', $this->now + 2 * 86_400)]));
    }

    public function test_the_least_recently_used_images_go_when_the_cap_is_passed(): void
    {
        // Recency is the files' mtime, so this test runs on the real clock.
        $this->now = time();
        $png = LinkPreviewTestImages::png(40, 40, 400_000);
        $size = strlen($png);
        $cache = MailImageCache::at($this->dir.'/lru', (int) ($size * 3.5));
        Cache::forget('mail-image-cache:total');
        foreach (['a', 'b', 'c'] as $i => $name) {
            $cache->putImage(MailImageCache::key($name), $png, 'image/png', null, null, $this->now + 100);
            touch($this->dir.'/lru/'.substr(MailImageCache::key($name), 0, 2).'/'.MailImageCache::key($name).'.json', $this->now - 100 + $i);
        }
        // `a` is used again, so `b` is now the least recently used.
        touch($this->dir.'/lru/'.substr(MailImageCache::key('a'), 0, 2).'/'.MailImageCache::key('a').'.json', $this->now);
        $cache->putImage(MailImageCache::key('d'), $png, 'image/png', null, null, $this->now + 100);

        $this->assertNotNull($cache->get(MailImageCache::key('a')));
        $this->assertNull($cache->get(MailImageCache::key('b')));
        $this->assertNotNull($cache->get(MailImageCache::key('d')));
        $this->assertLessThanOrEqual((int) ($size * 3.5), $cache->usedBytes());
    }

    /** @var array<string, string> */
    private array $tokens = [];

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }

    private function signedImage(string $user, string $url): TestResponse
    {
        return $this->image($user, $url, app(MailImageSigner::class)->sign($user, $url));
    }

    private function image(string $user, string $url, string $sig): TestResponse
    {
        return $this->asUser($user)->get('/api/v1/mail/images?url='.urlencode($url).'&sig='.urlencode($sig));
    }
}
