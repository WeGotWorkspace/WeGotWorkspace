<?php

declare(strict_types=1);

namespace Tests\Unit\Rtc;

use App\Services\Rtc\RtcSettingsService;
use App\Services\Rtc\RtcTurnCredentialService;
use App\Services\Settings\SettingKeys;
use Illuminate\Support\Env;
use Tests\Support\WgwDatabaseTestCase;

final class RtcTurnCredentialServiceTest extends WgwDatabaseTestCase
{
    /**
     * Known vector from the TURN REST API convention coturn implements with
     * `use-auth-secret`: username `1266890800:mbzrxpgjys`, shared secret
     * `north`. The expected string was produced independently with
     * `openssl dgst -sha1 -hmac north | base64`, so this pins the wire format
     * and not just our own arithmetic.
     */
    public function test_credential_matches_the_coturn_known_vector(): void
    {
        $this->assertSame(
            'nbRcrnq5h6xXhyNhlwk+lDLvVVo=',
            RtcTurnCredentialService::credential('1266890800:mbzrxpgjys', 'north'),
        );
    }

    public function test_username_is_the_expiry_and_a_hashed_actor(): void
    {
        $username = RtcTurnCredentialService::username('u:alice', 1234567890);

        [$expiry, $marker] = explode(':', $username, 2);
        $this->assertSame('1234567890', $expiry);
        $this->assertSame(substr(sha1('u:alice'), 0, 16), $marker);
        $this->assertMatchesRegularExpression('/^[0-9]+:[0-9a-f]{16}$/', $username);
        $this->assertStringNotContainsString('alice', $username);
    }

    public function test_mint_returns_urls_hmac_credential_and_one_hour_ttl(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => "turn:relay.example.org:3478\nturns:relay.example.org:5349",
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $now = 1_700_000_000;

        $turn = (new RtcTurnCredentialService(app(RtcSettingsService::class)))->mint('u:alice', $now);

        $this->assertNotNull($turn);
        $this->assertSame(['turn:relay.example.org:3478', 'turns:relay.example.org:5349'], $turn['urls']);
        $this->assertSame(3600, $turn['ttl']);
        $this->assertSame(RtcTurnCredentialService::username('u:alice', $now + 3600), $turn['username']);
        $this->assertSame(
            RtcTurnCredentialService::credential($turn['username'], 'north'),
            $turn['credential'],
        );
    }

    public function test_two_actors_never_share_a_credential(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $service = new RtcTurnCredentialService(app(RtcSettingsService::class));

        $alice = $service->mint('u:alice', 1_700_000_000);
        $guest = $service->mint('g:'.str_repeat('a', 32), 1_700_000_000);

        $this->assertNotNull($alice);
        $this->assertNotNull($guest);
        $this->assertNotSame($alice['username'], $guest['username']);
        $this->assertNotSame($alice['credential'], $guest['credential']);
    }

    public function test_config_override_sets_ttl_and_the_username_timestamp(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $previous = config('wgw.rtc.turn_ttl_seconds');
        config(['wgw.rtc.turn_ttl_seconds' => 900]);

        try {
            $now = 1_700_000_000;
            $turn = (new RtcTurnCredentialService(app(RtcSettingsService::class)))->mint('u:alice', $now);

            $this->assertNotNull($turn);
            $this->assertSame(900, $turn['ttl']);
            $this->assertSame(RtcTurnCredentialService::username('u:alice', $now + 900), $turn['username']);
        } finally {
            config(['wgw.rtc.turn_ttl_seconds' => $previous]);
        }
    }

    public function test_ttl_outside_the_allowed_range_is_clamped(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $previous = config('wgw.rtc.turn_ttl_seconds');
        $service = new RtcTurnCredentialService(app(RtcSettingsService::class));
        $now = 1_700_000_000;

        try {
            config(['wgw.rtc.turn_ttl_seconds' => 30]);
            $low = $service->mint('u:alice', $now);
            $this->assertNotNull($low);
            $this->assertSame(300, $low['ttl']);
            $this->assertSame(RtcTurnCredentialService::username('u:alice', $now + 300), $low['username']);

            config(['wgw.rtc.turn_ttl_seconds' => 100_000]);
            $high = $service->mint('u:alice', $now);
            $this->assertNotNull($high);
            $this->assertSame(86_400, $high['ttl']);
            $this->assertSame(RtcTurnCredentialService::username('u:alice', $now + 86_400), $high['username']);
        } finally {
            config(['wgw.rtc.turn_ttl_seconds' => $previous]);
        }
    }

    public function test_ttl_seconds_uses_env_fallback_and_clamp(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $repository = Env::getRepository();
        $hadEnv = $repository->has('WGW_RTC_TURN_TTL_SECONDS');
        $previousEnv = $hadEnv ? $repository->get('WGW_RTC_TURN_TTL_SECONDS') : null;
        $previousConfig = config('wgw.rtc.turn_ttl_seconds');
        $cases = [
            '' => 3600,
            'abc' => 3600,
            '0' => 300,
            '100' => 300,
            '999999' => 86400,
        ];

        try {
            foreach ($cases as $raw => $expected) {
                $repository->set('WGW_RTC_TURN_TTL_SECONDS', (string) $raw);
                /** @var array{rtc: array{turn_ttl_seconds: mixed}} $loaded */
                $loaded = require config_path('wgw.php');
                config(['wgw.rtc.turn_ttl_seconds' => $loaded['rtc']['turn_ttl_seconds']]);

                $turn = (new RtcTurnCredentialService(app(RtcSettingsService::class)))->mint('u:alice', 1_700_000_000);

                $this->assertNotNull($turn);
                $this->assertSame($expected, $turn['ttl'], 'env '.var_export($raw, true));
            }
        } finally {
            if ($hadEnv && is_string($previousEnv)) {
                $repository->set('WGW_RTC_TURN_TTL_SECONDS', $previousEnv);
            } elseif ($repository->has('WGW_RTC_TURN_TTL_SECONDS')) {
                $repository->clear('WGW_RTC_TURN_TTL_SECONDS');
            }
            config(['wgw.rtc.turn_ttl_seconds' => $previousConfig]);
        }
    }

    public function test_mint_returns_nothing_without_a_secret_or_url(): void
    {
        $service = new RtcTurnCredentialService(app(RtcSettingsService::class));

        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org',
            SettingKeys::RTC_TURN_SECRET => '',
        ]);
        $this->assertNull($service->mint('u:alice'));
        $this->assertFalse($service->available());

        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => '',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $this->assertNull($service->mint('u:alice'));
        $this->assertFalse($service->available());
    }
}
