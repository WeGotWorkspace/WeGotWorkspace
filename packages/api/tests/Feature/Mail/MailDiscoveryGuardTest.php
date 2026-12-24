<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Services\Calendars\HostIpResolver;
use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Mail\Discovery\MailAutoconfigFetcher;
use App\Services\Mail\Discovery\MailAutoconfigParser;
use App\Services\Mail\Discovery\MailLoginProbe;
use App\Services\Mail\Discovery\SocketMailLoginProbe;
use App\Services\Mail\MailServerSettings;
use App\Support\Net\FetchDeadline;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Mail discovery reaches only public addresses (#401): every IMAP and SMTP
 * login and every autoconfig fetch goes through the same host check, resolves
 * once and connects to that checked address. Nothing here opens a socket:
 * each refused address is refused before any connect.
 */
final class MailDiscoveryGuardTest extends TestCase
{
    private const NOT_PUBLIC = [
        '10.0.0.5', '172.16.0.1', '192.168.1.9', '127.0.0.1', '0.0.0.0', '169.254.169.254', '100.64.0.1',
        '::1', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        config(['wgw.imip_allow_private_hosts' => false]);
    }

    public function test_logins_to_private_loopback_and_link_local_addresses_are_refused_before_connecting(): void
    {
        foreach (self::NOT_PUBLIC as $ip) {
            $probe = $this->probeResolving([$ip]);
            $this->assertSame(MailLoginProbe::NOT_ALLOWED, $probe->imap($this->settings(993, 'ssl'), 2.0), 'imap '.$ip);
            $this->assertSame(MailLoginProbe::NOT_ALLOWED, $probe->smtp($this->settings(587, 'starttls'), 2.0), 'smtp '.$ip);
        }
    }

    public function test_one_private_answer_among_public_ones_refuses_the_host(): void
    {
        // A round-robin answer is how a rebinding attacker mixes in an inside address.
        $probe = $this->probeResolving(['93.184.216.34', '10.0.0.5']);

        $this->assertSame(MailLoginProbe::NOT_ALLOWED, $probe->imap($this->settings(993, 'ssl'), 2.0));
        $this->assertSame(MailLoginProbe::NOT_ALLOWED, $probe->smtp($this->settings(465, 'ssl'), 2.0));
    }

    public function test_a_name_that_does_not_resolve_is_reported_as_such(): void
    {
        $this->assertSame(MailLoginProbe::UNRESOLVED, $this->probeResolving([])->imap($this->settings(993, 'ssl'), 2.0));
        $this->assertSame(MailLoginProbe::UNRESOLVED, $this->probeResolving([])->smtp($this->settings(465, 'ssl'), 2.0));
    }

    public function test_the_checked_address_is_pinned_and_the_name_kept_for_tls(): void
    {
        $resolver = $this->resolverAnswering(['93.184.216.34', '93.184.216.35']);
        $endpoint = (new ImipEndpointResolver($resolver))->resolve('IMAP.Example.net', 993, 'ssl');

        $this->assertSame('imap.example.net', $endpoint->host);
        $this->assertSame('93.184.216.34', $endpoint->connectIp);
        $this->assertTrue($endpoint->verifyCertificate);
        $this->assertSame(1, $resolver->calls);
    }

    public function test_autoconfig_is_never_fetched_from_a_private_address(): void
    {
        Http::fake();
        foreach (self::NOT_PUBLIC as $ip) {
            $this->assertNull($this->autoconfigResolving([$ip])->fetch('bob@example.net', FetchDeadline::in(10)), $ip);
        }
        $this->assertNull($this->autoconfigResolving(['93.184.216.34', '127.0.0.1'])->fetch('bob@example.net', FetchDeadline::in(10)));
        Http::assertNothingSent();
    }

    public function test_the_autoconfig_fetch_is_pinned_to_the_checked_address(): void
    {
        $fetcher = new SsrfSafeHttpFetcher($this->resolverAnswering(['93.184.216.34']));
        $options = $fetcher->requestOptions('autoconfig.example.net', 443, '93.184.216.34', new SafeFetchOptions(65_536, 0, 4, 3));

        $this->assertSame(['autoconfig.example.net:443:93.184.216.34'], $options['curl'][CURLOPT_RESOLVE]);
        $this->assertFalse($options['allow_redirects']);
        $this->assertSame('', $options['proxy']);
    }

    public function test_autoconfig_stops_when_the_budget_is_spent(): void
    {
        Http::fake();

        $this->assertNull($this->autoconfigResolving(['93.184.216.34'])->fetch('bob@example.net', FetchDeadline::in(0)));
        Http::assertNothingSent();
    }

    /** @param  list<string>  $ips */
    private function probeResolving(array $ips): SocketMailLoginProbe
    {
        return new SocketMailLoginProbe(new ImipEndpointResolver($this->resolverAnswering($ips)));
    }

    /** @param  list<string>  $ips */
    private function autoconfigResolving(array $ips): MailAutoconfigFetcher
    {
        return new MailAutoconfigFetcher(new SsrfSafeHttpFetcher($this->resolverAnswering($ips)), new MailAutoconfigParser);
    }

    /**
     * @param  list<string>  $ips
     * @return HostIpResolver&object{calls: int}
     */
    private function resolverAnswering(array $ips): HostIpResolver
    {
        return new class($ips) extends HostIpResolver
        {
            public int $calls = 0;

            /** @param  list<string>  $ips */
            public function __construct(private readonly array $ips) {}

            public function resolve(string $host): array
            {
                $this->calls++;

                return $this->ips;
            }
        };
    }

    private function settings(int $port, string $security): MailServerSettings
    {
        return new MailServerSettings('mail.example.net', $port, $security, 'bob@example.net', 'mailbox-pass');
    }
}
