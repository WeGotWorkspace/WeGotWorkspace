<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\Principal;
use App\Services\Calendars\HostIpResolver;
use App\Services\Mail\Discovery\MailDiscovery;
use App\Services\Mail\Discovery\MailDnsResolver;
use App\Services\Mail\Discovery\MailLoginProbe;
use App\Services\Teams\TeamRoles;
use GuzzleHttp\Promise\PromiseInterface;
use Illuminate\Http\Client\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\FakeMailDnsResolver;
use Tests\Support\Mail\FakeMailLoginProbe;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `POST /api/v1/mail/account/discover` and the Team twin (#401 connect dialog):
 * every discovery path against scripted servers, DNS and autoconfig documents.
 * No real DNS, HTTP or socket.
 */
final class MailAccountDiscoveryTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    private const AUTOCONFIG = <<<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="example.net">
    <domain>example.net</domain>
    <incomingServer type="pop3">
      <hostname>pop.example-hosting.com</hostname><port>995</port><socketType>SSL</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example-hosting.com</hostname><port>993</port><socketType>SSL</socketType>
      <username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example-hosting.com</hostname><port>587</port><socketType>STARTTLS</socketType>
      <username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication>
    </outgoingServer>
  </emailProvider>
</clientConfig>
XML;

    /** @var array<string, string> */
    private array $tokens = [];

    private FakeMailLoginProbe $probe;

    private FakeMailDnsResolver $dns;

    /** @var array<string, PromiseInterface> answers by URL pattern; anything else is 404 */
    private array $http = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        Cache::flush();
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $t1 = $this->seedWgwGroup('principals/groups/t1', 'T1');
        foreach (['bob', 'dave'] as $member) {
            $principal = Principal::forUsername($member);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($t1, $principal);
        }
        app(TeamRoles::class)->appoint('t1', 'bob');

        $this->probe = new FakeMailLoginProbe;
        $this->app->instance(MailLoginProbe::class, $this->probe);
        $this->dns = new FakeMailDnsResolver;
        $this->app->instance(MailDnsResolver::class, $this->dns);
        $this->app->instance(HostIpResolver::class, new class extends HostIpResolver
        {
            public function resolve(string $host): array
            {
                return ['93.184.216.34'];
            }
        });
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            foreach ($this->http as $pattern => $response) {
                if (Str::is($pattern, $request->url())) {
                    return $response;
                }
            }

            return Http::response('', 404);
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_known_provider_connects_without_any_lookup(): void
    {
        $this->probe->server('imap', 'imap.gmail.com', 993, ['bob@gmail.com'])
            ->server('smtp', 'smtp.gmail.com', 465, ['bob@gmail.com']);

        $response = $this->discover('bob', ['email' => 'bob@gmail.com'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('provider', null)
            ->assertJsonPath('account.email', 'bob@gmail.com')
            ->assertJsonPath('account.name', 'Bob')
            ->assertJsonPath('account.imap.host', 'imap.gmail.com')
            ->assertJsonPath('account.imap.username', 'bob@gmail.com')
            ->assertJsonPath('account.smtp.host', 'smtp.gmail.com')
            ->assertJsonPath('account.smtp.port', 465)
            ->assertJsonPath('account.smtp.username', null)
            ->assertJsonPath('account.status', 'ok');

        $this->assertStringNotContainsString('mailbox-pass', (string) $response->getContent());
        $this->assertSame([], $this->dns->lookups);
        Http::assertNothingSent();
        $row = MailAccount::query()->firstOrFail();
        $this->assertStringNotContainsString('mailbox-pass', $row->imap_password_enc);
    }

    public function test_a_refused_password_at_an_app_password_provider_says_so_and_stores_nothing(): void
    {
        $this->probe->server('imap', 'imap.mail.me.com', 993, ['bob@icloud.com']);

        $this->discover('bob', ['email' => 'bob@icloud.com', 'password' => 'account-password'])->assertOk()
            ->assertJsonPath('outcome', 'app_password')
            ->assertJsonPath('account', null)
            ->assertJsonPath('provider.name', 'iCloud Mail')
            ->assertJsonPath('provider.helpUrl', 'https://support.apple.com/en-us/102654')
            ->assertJsonPath('suggestion.imap.host', 'imap.mail.me.com');

        $this->assertSame(0, MailAccount::query()->count());
        // Full address, then the local part; no other server gets the password.
        $this->assertSame(['imap imap.mail.me.com:993 ssl bob@icloud.com', 'imap imap.mail.me.com:993 ssl bob'], $this->probe->calls);
    }

    public function test_a_custom_domain_on_a_known_provider_is_found_by_mx(): void
    {
        $this->dns->mx['example.net'] = ['aspmx.l.google.com', 'alt1.aspmx.l.google.com'];
        $this->probe->server('imap', 'imap.gmail.com', 993, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net', 'password' => 'wrong'])->assertOk()
            ->assertJsonPath('outcome', 'app_password')
            ->assertJsonPath('provider.name', 'Gmail')
            ->assertJsonPath('provider.helpUrl', 'https://support.google.com/accounts/answer/185833');
    }

    public function test_a_domain_hosted_at_a_provider_the_catalog_does_not_know_is_found_by_its_mx_domain(): void
    {
        // A custom domain at a Cyrus-style host: MX on the provider's domain, IMAP and SMTP on
        // other names there, the full address as login on both. The domain's own names resolve
        // to a web host that drops mail ports.
        $this->dns->mx['example.org'] = ['mx1.mailhost.example', 'mx2.mailhost.example'];
        $this->probe->silent('imap.example.org')->silent('mail.example.org')->silent('smtp.example.org')
            ->silent('imap.mailhost.example')
            ->server('imap', 'mail.mailhost.example', 993, ['bob@example.org'])
            ->server('smtp', 'smtp.mailhost.example', 465, ['bob@example.org']);
        $this->probe->closed['mail.mailhost.example:465'] = true;
        $this->probe->closed['mail.mailhost.example:587'] = true;

        $this->discover('bob', ['email' => 'bob@example.org'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'mail.mailhost.example')
            ->assertJsonPath('account.imap.port', 993)
            ->assertJsonPath('account.imap.username', 'bob@example.org')
            ->assertJsonPath('account.smtp.host', 'smtp.mailhost.example')
            ->assertJsonPath('account.smtp.port', 465)
            ->assertJsonPath('account.smtp.username', null);

        // The password went only to servers that answered.
        foreach ($this->probe->calls as $call) {
            $this->assertStringNotContainsString('example.org:', $call);
            $this->assertStringNotContainsString('imap.mailhost.example', $call);
        }
    }

    public function test_hosts_that_drop_mail_ports_get_no_login_and_step_two_starts_from_one_that_answers(): void
    {
        $this->dns->mx['example.org'] = ['mx1.mailhost.example'];
        $this->probe->silent('imap.example.org')->silent('mail.example.org')->silent('smtp.example.org')
            ->silent('imap.mailhost.example')->silent('smtp.mailhost.example')
            ->server('imap', 'mail.mailhost.example', 993, 'unreachable');

        $this->discover('bob', ['email' => 'bob@example.org'])->assertOk()
            ->assertJsonPath('outcome', 'not_found')
            ->assertJsonPath('suggestion.imap.host', 'mail.mailhost.example');

        // Only the host that answers gets a login (both its IMAP ports): none of the silent ones.
        $this->assertSame(['imap mail.mailhost.example:993', 'imap mail.mailhost.example:143'], array_map(
            static fn (string $call): string => implode(' ', array_slice(explode(' ', $call), 0, 2)),
            array_values(array_unique($this->probe->calls)),
        ));
    }

    public function test_a_microsoft_address_is_not_supported_and_gets_no_password(): void
    {
        $this->discover('bob', ['email' => 'bob@hotmail.com'])->assertOk()
            ->assertJsonPath('outcome', 'not_supported')
            ->assertJsonPath('account', null)
            ->assertJsonPath('provider', null);

        $this->assertSame([], $this->probe->calls);
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_a_microsoft_365_domain_found_by_mx_is_not_supported_and_gets_no_password(): void
    {
        $this->dns->mx['example.net'] = ['example-net.mail.protection.outlook.com'];

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'not_supported');

        // The usual guesses come after the MX: the search stops before them.
        $this->assertSame([], $this->probe->calls);
    }

    public function test_the_domains_autoconfig_document_is_read_first(): void
    {
        $this->http = [
            'https://autoconfig.example.net/mail/config-v1.1.xml' => Http::response(self::AUTOCONFIG, 200, ['Content-Type' => 'text/xml']),
        ];
        $this->probe->server('imap', 'imap.example-hosting.com', 993, ['bob'])
            ->server('smtp', 'smtp.example-hosting.com', 587, ['bob']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'imap.example-hosting.com')
            ->assertJsonPath('account.imap.username', 'bob')
            ->assertJsonPath('account.smtp.host', 'smtp.example-hosting.com')
            ->assertJsonPath('account.smtp.security', 'starttls')
            ->assertJsonPath('account.smtp.username', null);

        $this->assertSame([], $this->dns->lookups);
        Http::assertSentCount(1);
        // Never Thunderbird's ISPDB or any other third party, and the address is not sent along.
        Http::assertSent(fn (Request $request): bool => $request->url() === 'https://autoconfig.example.net/mail/config-v1.1.xml');
    }

    public function test_the_well_known_autoconfig_url_is_the_second_try(): void
    {
        $this->http = [
            'https://example.net/.well-known/autoconfig/mail/config-v1.1.xml' => Http::response(self::AUTOCONFIG, 200),
        ];
        $this->probe->server('imap', 'imap.example-hosting.com', 993, ['bob'])
            ->server('smtp', 'smtp.example-hosting.com', 587, ['bob']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()->assertJsonPath('outcome', 'connected');
        $hosts = [];
        Http::assertSent(function (Request $request) use (&$hosts): bool {
            $hosts[] = parse_url($request->url(), PHP_URL_HOST);

            return true;
        });
        $this->assertSame(['autoconfig.example.net', 'example.net'], $hosts);
    }

    public function test_an_autoconfig_redirect_to_another_host_is_not_followed(): void
    {
        $this->http = [
            'https://autoconfig.example.net/*' => Http::response('', 302, ['Location' => 'https://evil.example.org/config.xml']),
            'https://evil.example.org/*' => Http::response(self::AUTOCONFIG, 200),
        ];
        $this->probe->server('imap', 'imap.example.net', 993, ['bob@example.net'])
            ->server('smtp', 'smtp.example.net', 465, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'imap.example.net');
        Http::assertNotSent(fn (Request $request): bool => str_contains($request->url(), 'evil.example.org'));
        $this->assertNotContains('imap.example-hosting.com:993', $this->probe->hosts('imap'));
    }

    public function test_an_autoconfig_redirect_to_plain_http_is_not_followed(): void
    {
        $this->http = [
            'https://autoconfig.example.net/*' => Http::response('', 301, ['Location' => 'http://autoconfig.example.net/mail/config-v1.1.xml']),
        ];

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()->assertJsonPath('outcome', 'not_found');
        Http::assertNotSent(fn (Request $request): bool => str_starts_with($request->url(), 'http://'));
    }

    public function test_srv_records_come_next(): void
    {
        $this->dns->srv['_imaps._tcp.example.net'] = [['target' => 'mx.example-mail.eu', 'port' => 993]];
        $this->dns->srv['_submission._tcp.example.net'] = [['target' => 'out.example-mail.eu', 'port' => 587]];
        $this->probe->server('imap', 'mx.example-mail.eu', 993, ['bob@example.net'])
            ->server('smtp', 'out.example-mail.eu', 587, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'mx.example-mail.eu')
            ->assertJsonPath('account.smtp.host', 'out.example-mail.eu')
            ->assertJsonPath('account.smtp.security', 'starttls');
        $this->assertSame(['mx.example-mail.eu:993'], $this->probe->hosts('imap'));
    }

    public function test_usual_host_names_are_guessed_last_and_the_local_part_is_tried_as_login(): void
    {
        $this->probe->server('imap', 'mail.example.net', 993, ['bob'])
            ->server('smtp', 'smtp.example.net', 465, 'unreachable')
            ->server('smtp', 'smtp.example.net', 587, ['bob']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'mail.example.net')
            ->assertJsonPath('account.imap.username', 'bob')
            ->assertJsonPath('account.smtp.host', 'smtp.example.net')
            ->assertJsonPath('account.smtp.port', 587)
            ->assertJsonPath('account.smtp.username', null);

        // imap.example.net does not resolve: its port 143 is never tried.
        $this->assertSame(['imap.example.net:993', 'mail.example.net:993'], $this->probe->hosts('imap'));
        $this->assertContains('SRV _imaps._tcp.example.net', $this->dns->lookups);
        $this->assertContains('MX example.net', $this->dns->lookups);
    }

    public function test_a_refused_password_on_a_found_server_stays_on_step_one(): void
    {
        $this->probe->server('imap', 'imap.example.net', 993, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net', 'password' => 'typo'])->assertOk()
            ->assertJsonPath('outcome', 'auth_failed')
            ->assertJsonPath('account', null)
            ->assertJsonPath('provider', null)
            ->assertJsonPath('suggestion.imap.host', 'imap.example.net');

        $this->assertSame(0, MailAccount::query()->count());
        // The search stops at the server that refused: no other host gets the password.
        $this->assertSame(['imap.example.net:993'], $this->probe->hosts('imap'));
        $this->assertSame([], $this->probe->hosts('smtp'));
    }

    public function test_nothing_found_suggests_the_usual_names_for_step_two(): void
    {
        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'not_found')
            ->assertJsonPath('account', null)
            ->assertJsonPath('suggestion.imap', ['host' => 'imap.example.net', 'port' => 993, 'security' => 'ssl', 'username' => 'bob@example.net'])
            ->assertJsonPath('suggestion.smtp', ['host' => 'smtp.example.net', 'port' => 465, 'security' => 'ssl', 'username' => 'bob@example.net']);
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_sending_that_does_not_work_keeps_the_found_incoming_server_for_the_next_step(): void
    {
        $this->probe->server('imap', 'imap.example.net', 993, ['bob@example.net'])
            ->server('smtp', 'smtp.example.net', 465, ['someone-else']);

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()
            ->assertJsonPath('outcome', 'not_found')
            ->assertJsonPath('suggestion.imap.host', 'imap.example.net')
            ->assertJsonPath('suggestion.imap.username', 'bob@example.net')
            ->assertJsonPath('suggestion.smtp.host', 'smtp.example.net');
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_step_two_tries_the_usual_ports_on_the_typed_hosts(): void
    {
        $this->probe->server('imap', 'in.example.org', 993, 'unreachable')
            ->server('imap', 'in.example.org', 143, ['bob@example.net'])
            ->server('smtp', 'out.example.org', 465, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net', 'imapHost' => 'IN.example.org', 'smtpHost' => 'out.example.org'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', 'in.example.org')
            ->assertJsonPath('account.imap.port', 143)
            ->assertJsonPath('account.imap.security', 'starttls')
            ->assertJsonPath('account.smtp.port', 465);
        $this->assertSame([], $this->dns->lookups);
        Http::assertNothingSent();
    }

    public function test_step_two_stores_an_ipv6_literal_in_its_bracketed_form(): void
    {
        $this->probe->server('imap', '[2001:db8::1]', 993, ['bob@example.net'])
            ->server('smtp', 'out.example.org', 465, ['bob@example.net']);

        $this->discover('bob', ['email' => 'bob@example.net', 'imapHost' => '[2001:db8::1]', 'smtpHost' => 'out.example.org'])->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.imap.host', '[2001:db8::1]');
    }

    public function test_step_two_that_finds_nothing_prefills_step_three_with_the_typed_hosts(): void
    {
        $this->probe->otherwise = 'unreachable';

        $this->discover('bob', ['email' => 'bob@example.net', 'imapHost' => 'in.example.org', 'smtpHost' => 'out.example.org'])->assertOk()
            ->assertJsonPath('outcome', 'not_found')
            ->assertJsonPath('suggestion.imap.host', 'in.example.org')
            ->assertJsonPath('suggestion.smtp.host', 'out.example.org');
        $this->assertSame(['in.example.org:993', 'in.example.org:143'], $this->probe->hosts('imap'));
    }

    public function test_one_attempt_makes_a_bounded_number_of_logins_with_short_timeouts(): void
    {
        $this->dns->srv['_imaps._tcp.example.net'] = [
            ['target' => 'a.example.net', 'port' => 993], ['target' => 'b.example.net', 'port' => 993],
            ['target' => 'c.example.net', 'port' => 993], ['target' => 'd.example.net', 'port' => 993],
        ];
        $this->dns->srv['_imap._tcp.example.net'] = [
            ['target' => 'e.example.net', 'port' => 143], ['target' => 'f.example.net', 'port' => 143],
        ];
        $this->probe->otherwise = 'unreachable';

        $this->discover('bob', ['email' => 'bob@example.net'])->assertOk()->assertJsonPath('outcome', 'not_found');

        $this->assertLessThanOrEqual(MailDiscovery::MAX_PROBES, count($this->probe->calls));
        foreach ($this->probe->seconds as $seconds) {
            $this->assertLessThanOrEqual(6.0, $seconds);
        }
    }

    public function test_a_team_admin_connects_the_team_mailbox_and_others_get_404(): void
    {
        $this->probe->server('imap', 'imap.example.net', 993, ['desk@example.net'])
            ->server('smtp', 'smtp.example.net', 465, ['desk@example.net']);
        foreach (['dave', 'carol'] as $caller) {
            $this->discover($caller, ['email' => 'desk@example.net'], 'teams/t1/mail/account/discover')->assertStatus(404);
        }
        $this->assertSame([], $this->probe->calls);

        $this->discover('bob', ['name' => 'T1 desk', 'email' => 'desk@example.net'], 'teams/t1/mail/account/discover')->assertOk()
            ->assertJsonPath('outcome', 'connected')
            ->assertJsonPath('account.kind', 'team')
            ->assertJsonPath('account.teamSlug', 't1');
    }

    public function test_attempts_are_rate_limited_per_user(): void
    {
        for ($i = 0; $i < 8; $i++) {
            $this->discover('bob', ['email' => 'bob@example.net'])->assertOk();
        }
        $this->discover('bob', ['email' => 'bob@example.net'])->assertStatus(429)->assertHeader('Retry-After');
        // The Team mailbox counts against the same caller.
        $this->discover('bob', ['email' => 'bob@example.net'], 'teams/t1/mail/account/discover')->assertStatus(429);
    }

    public function test_bad_requests_are_400_before_any_lookup(): void
    {
        foreach ([
            ['password' => ''],
            ['email' => 'not-an-address'],
            ['email' => 'bob@[127.0.0.1]'],
            ['name' => ''],
            ['imapHost' => 'in.example.org'],
            ['imapHost' => 'in example', 'smtpHost' => 'out.example.org'],
        ] as $override) {
            $this->discover('bob', $override)->assertStatus(400);
        }
        $this->assertSame([], $this->probe->calls);
        Http::assertNothingSent();
    }

    /**
     * @param  array<string, mixed>  $override
     * @return TestResponse<Response>
     */
    private function discover(string $user, array $override, string $path = 'mail/account/discover'): TestResponse
    {
        $this->tokens[$user] ??= $this->issueBearerTokenFor($user);

        return $this->withBearer($this->tokens[$user])->postJson('/api/v1/'.$path, [
            'name' => 'Bob',
            'email' => 'bob@example.net',
            'password' => 'mailbox-pass',
            ...$override,
        ]);
    }
}
