<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Services\Auth\LoginRateLimiter;
use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk B: the limiter keys on the resolved username, so the typed form does not matter. */
final class EmailLoginRateLimitTest extends WgwDatabaseTestCase
{
    protected function setUp(): void
    {
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
        parent::setUp();
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', email: 'alice@example.test');
    }

    protected function tearDown(): void
    {
        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        parent::tearDown();
    }

    public function test_alternating_identifiers_share_one_limit(): void
    {
        $identifiers = ['alice', 'alice@example.test'];
        for ($attempt = 0; $attempt < LoginRateLimiter::USER_IP_LIMIT; $attempt++) {
            $this->signIn($identifiers[$attempt % 2], 'wrong')->assertUnauthorized();
        }

        // Both forms are now blocked, including the right password.
        $this->signIn('alice', 'secret')->assertStatus(429);
        $this->signIn('alice@example.test', 'secret')->assertStatus(429);
    }

    public function test_an_unknown_email_is_limited_under_its_own_key(): void
    {
        for ($attempt = 0; $attempt < LoginRateLimiter::USER_IP_LIMIT; $attempt++) {
            $this->signIn('ghost@example.test', 'wrong')->assertUnauthorized();
        }

        $this->signIn('ghost@example.test', 'wrong')->assertStatus(429);
        // Another identifier from the same address is not caught by the per-identifier key.
        $this->signIn('alice@example.test', 'secret')->assertOk();
    }

    public function test_an_unknown_identifier_cannot_collide_with_a_username_key(): void
    {
        $limiter = app(LoginRateLimiter::class);
        $this->assertSame('id:ghost@example.test', $limiter->keyName(null, ' Ghost@Example.test '));
        $this->assertSame('alice', $limiter->keyName('alice', 'alice@example.test'));
    }

    private function signIn(string $identifier, string $password): TestResponse
    {
        return $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.9'])
            ->postJson('/api/v1/auth/token', ['username' => $identifier, 'password' => $password]);
    }
}
