<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Services\Oidc\OidcFetcher;
use App\Support\Net\SafeFetchException;
use Illuminate\Http\Client\Factory;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\FakesOidcProvider;
use Tests\TestCase;

/**
 * T2: one hardened fetcher. Every way to point it at something that is not
 * the approved public origin is tried.
 */
final class OidcFetcherTest extends TestCase
{
    use FakesOidcProvider;

    private const ORIGIN = 'https://home.example.test';

    private const URL = 'https://home.example.test/jwks';

    private function fetch(string $url = self::URL, string $origin = self::ORIGIN): array
    {
        return app(OidcFetcher::class)->getJson($url, $origin, 1024);
    }

    private function assertRefusedWith(string $reason, callable $call): void
    {
        try {
            $call();
            $this->fail('Expected the fetch to be refused with '.$reason);
        } catch (SafeFetchException $e) {
            $this->assertSame($reason, $e->reason);
        }
    }

    /** @return iterable<string, array{string}> */
    public static function nonPublicAddresses(): iterable
    {
        foreach ([
            'private 10/8' => '10.0.0.5',
            'private 192.168/16' => '192.168.1.1',
            'private 172.16/12' => '172.16.0.1',
            'loopback' => '127.0.0.1',
            'link local and metadata' => '169.254.169.254',
            'carrier grade NAT' => '100.64.0.1',
            'IPv6 loopback' => '::1',
            'IPv6 unique local' => 'fd00::1',
            'IPv4-mapped private' => '::ffff:10.0.0.5',
            'IPv4-mapped hex form' => '::ffff:0a00:0005',
            'NAT64 of a private address' => '64:ff9b::a00:5',
            '6to4' => '2002:c0a8:0101::1',
            'Teredo' => '2001:0:4136:e378:8000:63bf:3fff:fdd2',
        ] as $label => $ip) {
            yield $label => [$ip];
        }
    }

    #[DataProvider('nonPublicAddresses')]
    public function test_non_public_addresses_are_refused_and_nothing_is_sent(string $ip): void
    {
        Http::fake();
        $this->bindDns([$ip]);

        $this->assertRefusedWith(SafeFetchException::NOT_PUBLIC, fn () => $this->fetch());
        Http::assertNothingSent();
    }

    public function test_one_private_answer_among_public_ones_refuses_the_host(): void
    {
        Http::fake();
        $this->bindDns(['93.184.216.34', '10.0.0.5']);

        $this->assertRefusedWith(SafeFetchException::NOT_PUBLIC, fn () => $this->fetch());
        Http::assertNothingSent();
    }

    public function test_an_unresolvable_name_is_refused(): void
    {
        Http::fake();
        $this->bindDns([]);

        $this->assertRefusedWith(SafeFetchException::UNRESOLVABLE, fn () => $this->fetch());
    }

    public function test_only_the_approved_origin_is_fetched(): void
    {
        Http::fake();
        $this->bindDns();

        foreach ([
            'https://evil.example.test/jwks',
            'https://home.example.test:8443/jwks',
            'http://home.example.test/jwks',
            'https://user:pass@home.example.test/jwks',
            'https://home.example.test@evil.example.test/jwks',
            'ftp://home.example.test/jwks',
            'file:///etc/passwd',
            '//home.example.test/jwks',
        ] as $url) {
            try {
                $this->fetch($url);
                $this->fail('Expected '.$url.' to be refused');
            } catch (SafeFetchException $e) {
                $this->assertContains($e->reason, [SafeFetchException::REFUSED_URL, SafeFetchException::INVALID_URL, SafeFetchException::SCHEME], $url);
            }
        }
        Http::assertNothingSent();
    }

    public function test_the_origin_port_is_the_port_that_is_used(): void
    {
        Http::fake(['*' => Http::response(['ok' => true], 200, ['Content-Type' => 'application/json'])]);
        $this->bindDns();

        $this->assertSame(['ok' => true], $this->fetch('https://home.example.test:8443/jwks', 'https://home.example.test:8443'));
        $this->assertRefusedWith(SafeFetchException::REFUSED_URL, fn () => $this->fetch('https://home.example.test/jwks', 'https://home.example.test:8443'));
        $this->assertSame('https://home.example.test', OidcFetcher::originOf('HTTPS://Home.Example.test:443/x'));
    }

    public function test_loopback_http_works_only_in_local_and_testing(): void
    {
        Http::fake(['*' => Http::response(['ok' => true], 200, ['Content-Type' => 'application/json'])]);
        $this->bindDns(['127.0.0.1']);

        $this->assertSame(['ok' => true], $this->fetch('http://127.0.0.1:8001/jwks', 'http://127.0.0.1:8001'));
        $this->assertSame(['ok' => true], $this->fetch('http://localhost:8001/jwks', 'http://localhost:8001'));

        // A public name never gets plain http, and https never reaches loopback.
        $this->assertRefusedWith(SafeFetchException::SCHEME, fn () => $this->fetch('http://home.example.test/jwks', 'http://home.example.test'));
        $this->assertRefusedWith(SafeFetchException::NOT_PUBLIC, fn () => $this->fetch(self::URL));

        $this->app['env'] = 'production';
        $this->assertRefusedWith(SafeFetchException::SCHEME, fn () => $this->fetch('http://127.0.0.1:8001/jwks', 'http://127.0.0.1:8001'));
    }

    public function test_a_loopback_name_that_resolves_elsewhere_is_refused(): void
    {
        Http::fake();
        $this->bindDns(['10.0.0.5']);

        $this->assertRefusedWith(SafeFetchException::NOT_PUBLIC, fn () => $this->fetch('http://localhost:8001/jwks', 'http://localhost:8001'));
        Http::assertNothingSent();
    }

    public function test_redirects_are_not_followed(): void
    {
        Http::fake([
            self::URL => Http::response('', 302, ['Location' => 'http://169.254.169.254/latest/meta-data']),
            'http://169.254.169.254/*' => Http::response(['secret' => true], 200, ['Content-Type' => 'application/json']),
        ]);
        $this->bindDns();

        $this->assertRefusedWith(SafeFetchException::STATUS, fn () => $this->fetch());
        Http::assertSentCount(1);
    }

    public function test_oversize_wrong_type_and_garbage_bodies_are_refused(): void
    {
        $this->bindDns();

        $fake = function (string $body, array $headers, int $status = 200): void {
            $this->app->forgetInstance(Factory::class);
            Http::clearResolvedInstance(Factory::class);
            Http::fake([self::URL => Http::response($body, $status, $headers)]);
        };

        Http::fake([self::URL => Http::response(str_repeat('a', 2000), 200, ['Content-Type' => 'application/json'])]);
        $this->assertRefusedWith(SafeFetchException::TOO_LARGE, fn () => $this->fetch());

        $fake('{}', ['Content-Type' => 'application/json', 'Content-Length' => '99999']);
        $this->assertRefusedWith(SafeFetchException::TOO_LARGE, fn () => $this->fetch());

        $fake('{}', ['Content-Type' => 'text/html']);
        $this->assertRefusedWith(SafeFetchException::CONTENT_TYPE, fn () => $this->fetch());

        $fake('not json', ['Content-Type' => 'application/json']);
        $this->assertRefusedWith(SafeFetchException::INVALID_JSON, fn () => $this->fetch());

        $fake('{}', ['Content-Type' => 'application/json'], 500);
        $this->assertRefusedWith(SafeFetchException::STATUS, fn () => $this->fetch());
    }

    public function test_the_request_is_pinned_and_carries_no_credentials(): void
    {
        Http::fake(['*' => Http::response(['ok' => true], 200, ['Content-Type' => 'application/json'])]);
        $this->bindDns(['93.184.216.34']);

        $this->fetch();

        Http::assertSent(static fn (Request $r): bool => $r->url() === self::URL && ! $r->hasHeader('Authorization') && ! $r->hasHeader('Cookie'));
    }
}
