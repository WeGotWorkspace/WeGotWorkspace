<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Services\Calendars\HostIpResolver;
use App\Services\Federation\Host\HttpPartnerDiscovery;
use App\Services\Federation\Host\PartnerDiscoveryException;
use App\Support\Net\SsrfSafeHttpFetcher;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * T2 for the one fetch the host admin can start: private, unresolvable and oversize answers are
 * refused, and a redirect is never followed.
 */
final class HttpPartnerDiscoveryTest extends TestCase
{
    private const JSON = ['Content-Type' => 'application/json; charset=utf-8'];

    /**
     * @param  list<string>  $ips
     */
    private function discoveryResolving(array $ips): HttpPartnerDiscovery
    {
        $resolver = new class($ips) extends HostIpResolver
        {
            /** @param list<string> $ips */
            public function __construct(private array $ips) {}

            public function resolve(string $host): array
            {
                return $this->ips;
            }
        };

        return new HttpPartnerDiscovery(new SsrfSafeHttpFetcher($resolver));
    }

    private function reason(callable $attempt): string
    {
        try {
            $attempt();
        } catch (PartnerDiscoveryException $e) {
            return $e->reason;
        }

        return 'none';
    }

    public function test_reads_the_discovery_document_from_a_public_address(): void
    {
        Http::fake(['*' => Http::response(['issuer' => 'https://home.example'], 200, self::JSON)]);

        $doc = $this->discoveryResolving(['93.184.216.34'])->fetch('https://home.example');

        $this->assertSame('https://home.example', $doc['issuer']);
        Http::assertSent(fn (Request $r): bool => $r->url() === 'https://home.example/.well-known/openid-configuration');
    }

    public function test_every_non_public_address_is_refused_without_a_request(): void
    {
        Http::fake();
        foreach (['10.0.0.5', '127.0.0.1', '192.168.1.9', '169.254.169.254', '100.64.0.1', '::1', '::ffff:10.0.0.1', 'fd00::1', '64:ff9b::a00:1'] as $ip) {
            $this->assertSame(
                PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE,
                $this->reason(fn () => $this->discoveryResolving([$ip])->fetch('https://home.example')),
                $ip,
            );
        }
        // One private answer among public ones refuses the lot (rebinding by round robin).
        $this->assertSame(
            PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE,
            $this->reason(fn () => $this->discoveryResolving(['93.184.216.34', '10.0.0.5'])->fetch('https://home.example')),
        );
        $this->assertSame(
            PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE,
            $this->reason(fn () => $this->discoveryResolving([])->fetch('https://home.example')),
            'unresolvable',
        );
        Http::assertNothingSent();
    }

    public function test_only_the_typed_port_is_used(): void
    {
        Http::fake(['*' => Http::response(['issuer' => 'x'], 200, self::JSON)]);

        $this->discoveryResolving(['93.184.216.34'])->fetch('https://home.example:8443');

        Http::assertSent(fn (Request $r): bool => $r->url() === 'https://home.example:8443/.well-known/openid-configuration');
    }

    public function test_redirects_errors_wrong_types_and_oversize_bodies_are_unreachable(): void
    {
        $cases = [
            'redirect' => Http::response('', 302, ['Location' => 'https://evil.example/']),
            'not found' => Http::response('{}', 404, self::JSON),
            'server error' => Http::response('{}', 500, self::JSON),
            'html' => Http::response('{"issuer":"x"}', 200, ['Content-Type' => 'text/html']),
            'no content type' => Http::response('{"issuer":"x"}', 200),
            'oversize' => Http::response('{"issuer":"'.str_repeat('a', 70000).'"}', 200, self::JSON),
        ];
        foreach ($cases as $label => $response) {
            Http::fake(['*' => $response]);
            $this->assertSame(
                PartnerDiscoveryException::UNREACHABLE,
                $this->reason(fn () => $this->discoveryResolving(['93.184.216.34'])->fetch('https://home.example')),
                $label,
            );
        }
        Http::assertSentCount(1);
    }

    public function test_a_body_that_is_not_a_json_object_is_invalid(): void
    {
        foreach (['not json', '[]', '["a"]', '"text"', '12'] as $body) {
            Http::fake(['*' => Http::response($body, 200, self::JSON)]);
            $this->assertSame(
                PartnerDiscoveryException::INVALID,
                $this->reason(fn () => $this->discoveryResolving(['93.184.216.34'])->fetch('https://home.example')),
                $body,
            );
        }
    }

    public function test_loopback_http_works_in_testing_only(): void
    {
        Http::fake(['*' => Http::response(['issuer' => 'http://127.0.0.1:8001'], 200, self::JSON)]);
        $discovery = $this->discoveryResolving([]);

        $this->assertSame('http://127.0.0.1:8001', $discovery->fetch('http://127.0.0.1:8001')['issuer']);

        $this->app['env'] = 'production';
        $this->assertSame(
            PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE,
            $this->reason(fn () => $discovery->fetch('http://127.0.0.1:8001')),
        );
    }

    public function test_a_plain_http_url_to_a_public_name_is_never_fetched(): void
    {
        Http::fake();

        $this->assertSame(
            PartnerDiscoveryException::UNREACHABLE,
            $this->reason(fn () => $this->discoveryResolving(['93.184.216.34'])->fetch('http://home.example')),
        );
        Http::assertNothingSent();
    }
}
