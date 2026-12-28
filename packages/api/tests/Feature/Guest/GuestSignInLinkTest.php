<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Models\GuestSignInLink;
use App\Models\User;
use App\Services\Auth\RefreshCookie;
use App\Services\Guest\GuestIdentities;
use App\Services\Guest\GuestSignInLinks;
use App\Services\Guest\GuestSignInRateLimiter;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Settings\SettingKeys;
use Illuminate\Cache\Events\KeyWritten;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840 chunk A: guests sign in with an email link. Same answer for every address, single
 * use, 15 minutes, limited per client address and per email by hashed keys.
 */
final class GuestSignInLinkTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
        $this->configureWgwJwtKeys();
        config(['app.url' => 'https://wgw.example.test']);
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
        ]);
        Mail::fake();
    }

    public function test_known_and_unknown_addresses_get_the_same_answer(): void
    {
        $guest = $this->seedGuest();
        $this->seedWgwUser('dave', email: 'dave@example.test');

        $known = $this->requestLink('Gina@Outside.example ');
        $unknown = $this->requestLink('nobody@outside.example');
        $local = $this->requestLink('dave@example.test');

        foreach ([$known, $unknown, $local] as $response) {
            $response->assertNoContent();
        }
        // Only the guest got a link: local accounts are never looked up.
        $this->assertSame(1, GuestSignInLink::query()->count());
        $this->assertSame($guest->username, GuestSignInLink::query()->sole()->username);
        Mail::assertSent(OutboundMessageMail::class, 1);
    }

    public function test_the_link_is_sent_in_the_fragment_and_stored_hashed(): void
    {
        $this->seedGuest();
        $this->requestLink('gina@outside.example')->assertNoContent();

        $sent = null;
        Mail::assertSent(OutboundMessageMail::class, function (OutboundMessageMail $mail) use (&$sent): bool {
            $sent = $mail->outbound->textBody;

            return $mail->outbound->to === ['gina@outside.example'];
        });
        $this->assertIsString($sent);
        $this->assertMatchesRegularExpression('~https://wgw\.example\.test/guest/sign-in#token=([a-f0-9]{64})~', $sent);
        preg_match('~#token=([a-f0-9]{64})~', $sent, $m);
        $this->assertSame(hash('sha256', $m[1]), GuestSignInLink::query()->sole()->token_hash);

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $m[1]])->assertOk();
    }

    public function test_a_link_signs_in_once_as_a_user_without_a_dav_cookie(): void
    {
        $guest = $this->seedGuest();
        $token = $this->app->make(GuestSignInLinks::class)->issue($guest->username);

        $first = $this->postJson('/api/v1/auth/guest-sessions', ['token' => $token])
            ->assertOk()
            ->assertJsonPath('status', 'ok')
            ->assertJsonPath('role', 'user')
            ->assertJsonPath('username', $guest->username)
            ->assertJsonMissingPath('refresh_token');
        $this->assertNotNull($first->getCookie(RefreshCookie::NAME, false));
        $this->assertNull($first->getCookie('sabre_ui_auth', false));
        $this->assertNotNull($guest->refresh()->last_sign_in_at);

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $token])->assertStatus(400);
    }

    public function test_a_link_expires_after_15_minutes(): void
    {
        $guest = $this->seedGuest();
        $token = $this->app->make(GuestSignInLinks::class)->issue($guest->username);

        $this->travel(GuestSignInLinks::TTL_SECONDS + 1)->seconds();

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $token])->assertStatus(400);
    }

    public function test_an_unknown_or_malformed_token_is_refused(): void
    {
        $this->postJson('/api/v1/auth/guest-sessions', ['token' => str_repeat('a', 64)])->assertStatus(400);
        $this->postJson('/api/v1/auth/guest-sessions', ['token' => 'short'])->assertStatus(400);
    }

    public function test_a_blocked_guest_gets_no_link_and_cannot_use_one(): void
    {
        $guest = $this->seedGuest();
        $token = $this->app->make(GuestSignInLinks::class)->issue($guest->username);
        $this->app->make(GuestIdentities::class)->block($guest->username);

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $token])->assertStatus(400);
        $this->requestLink('gina@outside.example')->assertNoContent();
        Mail::assertNothingSent();
    }

    public function test_a_disabled_user_gets_no_link(): void
    {
        $guest = $this->seedGuest();
        User::query()->where('username', $guest->username)->update(['enabled' => false]);

        $this->requestLink('gina@outside.example')->assertNoContent();

        Mail::assertNothingSent();
        $this->assertSame(0, GuestSignInLink::query()->count());
    }

    public function test_a_new_link_replaces_the_earlier_one(): void
    {
        $guest = $this->seedGuest();
        $earlier = $this->app->make(GuestSignInLinks::class)->issue($guest->username);

        $this->requestLink('gina@outside.example', '203.0.113.50')->assertNoContent();

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $earlier])->assertStatus(400);
        $this->assertSame(1, GuestSignInLink::query()->count());
    }

    public function test_requests_are_limited_per_email_across_client_addresses(): void
    {
        $this->seedGuest();
        for ($i = 0; $i < GuestSignInRateLimiter::EMAIL_LIMIT; $i++) {
            $this->requestLink('gina@outside.example', '203.0.113.'.($i + 10))->assertNoContent();
        }

        $this->requestLink('GINA@outside.example', '203.0.113.99')->assertStatus(429);
        // An unknown address is limited the same way, so the limit tells nothing either.
        for ($i = 0; $i < GuestSignInRateLimiter::EMAIL_LIMIT; $i++) {
            $this->requestLink('nobody@outside.example', '203.0.113.'.($i + 10))->assertNoContent();
        }
        $this->requestLink('nobody@outside.example', '203.0.113.99')->assertStatus(429);
    }

    public function test_the_guests_own_last_address_is_exempt_from_the_email_limit(): void
    {
        $guest = $this->seedGuest();
        $this->signInGuest($guest, '198.51.100.7')->assertOk();
        for ($i = 0; $i < GuestSignInRateLimiter::EMAIL_LIMIT + 1; $i++) {
            $this->requestLink('gina@outside.example', '203.0.113.'.($i + 10));
        }

        $this->requestLink('gina@outside.example', '198.51.100.7')->assertNoContent();
    }

    public function test_requests_are_limited_per_client_address(): void
    {
        for ($i = 0; $i < GuestSignInRateLimiter::IP_LIMIT; $i++) {
            $this->requestLink('person'.$i.'@outside.example', '203.0.113.5')->assertNoContent();
        }

        $this->requestLink('another@outside.example', '203.0.113.5')->assertStatus(429);
    }

    public function test_consuming_an_issued_link_is_not_held_back_by_the_request_limit(): void
    {
        $guest = $this->seedGuest();
        for ($i = 0; $i < GuestSignInRateLimiter::EMAIL_LIMIT; $i++) {
            $this->requestLink('gina@outside.example', '203.0.113.'.($i + 10))->assertNoContent();
        }
        $this->requestLink('gina@outside.example', '203.0.113.99')->assertStatus(429);
        // The address is at its limit; a link issued now (a new one replaces the earlier ones) still signs in.
        $token = $this->app->make(GuestSignInLinks::class)->issue($guest->username);

        $this->postJson('/api/v1/auth/guest-sessions', ['token' => $token])->assertOk();
    }

    public function test_no_limiter_key_holds_the_raw_address(): void
    {
        $keys = [];
        Event::listen(KeyWritten::class, function (KeyWritten $event) use (&$keys): void {
            $keys[] = $event->key;
        });

        $this->requestLink('gina@outside.example', '203.0.113.5')->assertNoContent();

        $this->assertNotEmpty($keys);
        foreach ($keys as $key) {
            $this->assertStringNotContainsString('gina', $key);
            $this->assertStringNotContainsString('outside.example', $key);
            $this->assertStringNotContainsString('203.0.113.5', $key);
        }
    }

    private function requestLink(string $email, string $ip = '203.0.113.1'): TestResponse
    {
        return $this->withServerVariables(['REMOTE_ADDR' => $ip])
            ->postJson('/api/v1/auth/guest-sign-in-links', ['email' => $email]);
    }
}
