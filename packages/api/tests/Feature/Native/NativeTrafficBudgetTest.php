<?php

declare(strict_types=1);

namespace Tests\Feature\Native;

use App\Http\RateLimiting\JmapPushRateLimiters;
use App\Services\Native\NativeDevices;
use App\Support\TrafficBudget;
use Illuminate\Support\Facades\Cache;
use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/** What a native client reads about its pace, and that a browser reads what it always did. */
final class NativeTrafficBudgetTest extends WgwDatabaseTestCase
{
    private const BROWSER = 'background=30; bulk=20; burst=10';

    protected function setUp(): void
    {
        parent::setUp();
        config(['wgw.traffic' => ['profile' => 'shared'], 'app.debug' => false]);
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('bob');
        $this->seedWgwUser('alice');
        Cache::flush();
    }

    public function test_a_lone_mac_gets_the_starting_numbers_after_those_of_the_browser(): void
    {
        $response = $this->push($this->issueBearerTokenFor('bob'), md5('mac'))->assertOk();

        $this->assertSame(
            self::BROWSER.'; native-active=6; native-idle=15; native-background=60; native-jitter=5; native-work=20',
            $response->headers->get(TrafficBudget::HEADER),
        );
        $this->assertStringStartsWith("event: state\n", (string) $response->getContent());
        $this->assertStringContainsString("\nretry: 6000\n", (string) $response->getContent());
    }

    public function test_a_browser_a_visitor_and_a_malformed_id_read_what_they_always_did(): void
    {
        $bob = $this->issueBearerTokenFor('bob');

        foreach ([$this->push($bob, null), $this->push($bob, 'not-an-id')] as $response) {
            $this->assertSame(self::BROWSER, $response->assertOk()->headers->get(TrafficBudget::HEADER));
            $this->assertStringContainsString('retry: 3000', (string) $response->getContent());
        }
        $visitor = $this->getJson('/api/v1/native/discovery', [NativeDevices::HEADER => md5('mac')])->assertOk();
        $this->assertSame(self::BROWSER, $visitor->headers->get(TrafficBudget::HEADER));
    }

    public function test_more_loops_behind_one_address_slow_every_loop_down(): void
    {
        $devices = $this->app->make(NativeDevices::class);
        for ($mac = 1; $mac < 10; $mac++) {
            $devices->seen('127.0.0.1', md5('mac'.$mac), 'user'.$mac);
        }
        $elsewhere = $devices->seen('192.0.2.1', md5('mac'), 'carol');

        $response = $this->push($this->issueBearerTokenFor('bob'), md5('mac'))->assertOk();

        $this->assertStringEndsWith(
            'native-active=30; native-idle=30; native-background=60; native-jitter=30; native-work=2',
            (string) $response->headers->get(TrafficBudget::HEADER),
        );
        $this->assertStringContainsString('retry: 30000', (string) $response->getContent());
        $this->assertSame(6, $elsewhere->active);
    }

    public function test_one_account_with_made_up_devices_cannot_slow_an_office_to_a_halt(): void
    {
        $devices = $this->app->make(NativeDevices::class);
        for ($i = 0; $i < 200; $i++) {
            $devices->seen('127.0.0.1', md5('fake'.$i), 'mallory');
        }

        // Eight loops of this account and one of bob.
        $this->assertSame(27, $devices->seen('127.0.0.1', md5('mac'), 'bob')->active);
    }

    public function test_addresses_of_one_ipv6_prefix_share_one_entry_and_mapped_ipv4_stays_apart(): void
    {
        $devices = $this->app->make(NativeDevices::class);
        $alone = $devices->seen('2001:db8:1:3::1', md5('solo'), 'solo')->active;

        for ($i = 1; $i < 10; $i++) {
            $devices->seen('2001:db8:1:2:'.dechex($i).'::1', md5('v6'.$i), 'v6user'.$i);
        }
        $this->assertGreaterThan($alone, $devices->seen('2001:db8:1:2::ff', md5('v6'), 'v6user')->active);

        $devices->seen('::ffff:192.0.2.10', md5('x'), 'user4');
        $devices->seen('::ffff:192.0.2.11', md5('y'), 'user5');
        $this->assertSame($alone, $devices->seen('::ffff:192.0.2.12', md5('z'), 'user6')->active);
        $this->assertSame($alone, $devices->seen('192.0.2.77', md5('w'), 'user7')->active);
    }

    public function test_a_mac_has_its_own_push_bucket_next_to_the_browser_on_it(): void
    {
        $bob = $this->issueBearerTokenFor('bob');
        for ($i = 0; $i < JmapPushRateLimiters::BROWSER_REQUESTS_PER_MINUTE; $i++) {
            $this->push($bob, null)->assertOk();
        }

        $this->push($bob, null)->assertStatus(429);
        $this->push($bob, md5('mac'))->assertOk();
    }

    public function test_the_settings_change_the_numbers_and_off_turns_pacing_off(): void
    {
        $devices = $this->app->make(NativeDevices::class);

        config(['wgw.traffic' => ['profile' => 'shared', 'native_doorbell_per_minute' => '2', 'native_work_per_minute' => '7']]);
        $strict = $devices->seen('127.0.0.1', md5('mac'), 'bob');
        $this->assertSame([30, 30, 60, 7], [$strict->active, $strict->idle, $strict->background, $strict->work]);

        config(['wgw.traffic' => ['profile' => 'off']]);
        $off = $devices->seen('127.0.0.1', md5('mac'), 'bob');
        $this->assertSame([6, 15, 60, 0], [$off->active, $off->idle, $off->background, $off->work]);
    }

    public function test_the_memory_holds_no_address_name_or_device(): void
    {
        $this->app->make(NativeDevices::class)->seen('127.0.0.1', md5('mac'), 'bob');

        $stored = serialize(Cache::getStore());
        foreach (['127.0.0.1', md5('mac'), 'bob'] as $secret) {
            $this->assertStringNotContainsString($secret, $stored);
        }
        $this->assertStringContainsString('native-devices:', $stored);
    }

    private function push(string $token, ?string $device): TestResponse
    {
        $headers = ['Authorization' => 'Bearer '.$token, 'Accept' => 'text/event-stream'];
        if ($device !== null) {
            $headers[NativeDevices::HEADER] = $device;
        }

        return $this->call('GET', '/api/v1/jmap/events/Notification/state/0', server: $this->transformHeadersToServerVars($headers));
    }
}
