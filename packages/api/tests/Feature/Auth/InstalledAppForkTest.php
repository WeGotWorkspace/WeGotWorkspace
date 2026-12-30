<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Models\ApiRefreshToken;
use App\Models\User;
use App\Services\Auth\RefreshCookie;
use App\Services\Auth\RefreshTokenRepository;
use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/**
 * POST /auth/fork: an installed web app (iOS Home Screen, macOS Dock) starts
 * with a copy of the browser's refresh cookie and trades it for a session of
 * its own. The browser's session must not notice.
 */
final class InstalledAppForkTest extends WgwDatabaseTestCase
{
    private ?string $previousThrottleEnv = null;

    protected function setUp(): void
    {
        $this->previousThrottleEnv = getenv('WGW_DISABLE_LOGIN_THROTTLE') ?: null;
        parent::setUp();

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->configureWgwJwtKeys();
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->setAppSetting('auth_realm', 'SabreDAV');
        $this->seedWgwUser('alice', displayName: 'Alice');
    }

    protected function tearDown(): void
    {
        if ($this->previousThrottleEnv !== null) {
            putenv("WGW_DISABLE_LOGIN_THROTTLE={$this->previousThrottleEnv}");
            $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = $this->previousThrottleEnv;
        } else {
            putenv('WGW_DISABLE_LOGIN_THROTTLE');
            unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
        }
        parent::tearDown();
    }

    public function test_fork_starts_a_new_session_and_leaves_the_copied_token_alone(): void
    {
        $browser = $this->signIn();

        $fork = $this->fork($browser)->assertOk()->assertJsonPath('username', 'alice');
        $this->assertArrayNotHasKey('refresh_token', $fork->json());
        $app = $this->refreshCookieValue($fork);
        $this->assertNotSame($browser, $app);

        $browserFamily = $this->familyOf($browser);
        $this->assertNotSame($browserFamily, $this->familyOf($app));
        $this->assertSame($browserFamily, $this->row($app)->parent_family_id);
        $this->assertSame(0, (int) $this->row($browser)->revoked);
        $this->assertNull($this->row($browser)->rotated_at);

        $this->withBearer((string) $fork->json('access_token'))->getJson('/api/v1/me')->assertOk();

        // Both keep rotating on their own; neither looks like a replay of the other.
        $browserNext = $this->refreshCookieValue($this->refresh($browser)->assertOk());
        $appNext = $this->refreshCookieValue($this->refresh($app)->assertOk());
        $this->refresh($browserNext)->assertOk();
        $this->refresh($appNext)->assertOk();
        $this->assertSame($browserFamily, $this->row($appNext)->parent_family_id);
    }

    public function test_a_copy_the_browser_rotated_long_ago_is_refused_without_signing_the_browser_out(): void
    {
        $copy = $this->signIn();
        $browserNext = $this->refreshCookieValue($this->refresh($copy)->assertOk());
        $this->ageRotation($copy);

        $this->fork($copy)
            ->assertUnauthorized()
            ->assertJson(['detail' => 'Invalid refresh token.', 'code' => 'unauthorized'])
            ->assertCookieExpired(RefreshCookie::NAME);

        $this->assertSame(0, (int) $this->row($browserNext)->revoked);
        $this->refresh($browserNext)->assertOk();
        $this->assertSame(0, ApiRefreshToken::query()->whereNotNull('parent_family_id')->count());
    }

    public function test_a_copy_rotated_inside_the_grace_window_may_still_fork(): void
    {
        $copy = $this->signIn();
        $browserNext = $this->refreshCookieValue($this->refresh($copy)->assertOk());

        $app = $this->refreshCookieValue($this->fork($copy)->assertOk());

        $this->assertSame($this->familyOf($browserNext), $this->row($app)->parent_family_id);
        $this->refresh($browserNext)->assertOk();
        $this->refresh($app)->assertOk();
    }

    public function test_theft_in_the_browser_session_also_ends_the_fork_and_its_successors(): void
    {
        $browser = $this->signIn();
        $other = $this->signIn();
        $app = $this->refreshCookieValue($this->fork($browser)->assertOk());
        $appNext = $this->refreshCookieValue($this->refresh($app)->assertOk());
        $this->ageRotation($app);
        $grandchild = $this->refreshCookieValue($this->fork($appNext)->assertOk());

        $this->refresh($browser)->assertOk();
        $this->ageRotation($browser);
        // The browser's old token again, outside the grace window: theft.
        $this->refresh($browser)->assertUnauthorized();

        $this->refresh($appNext)->assertUnauthorized();
        $this->refresh($grandchild)->assertUnauthorized();
        $this->refresh($other)->assertOk();
    }

    public function test_theft_in_the_fork_does_not_end_the_browser_session(): void
    {
        $browser = $this->signIn();
        $app = $this->refreshCookieValue($this->fork($browser)->assertOk());
        $this->refresh($app)->assertOk();
        $this->ageRotation($app);

        $this->refresh($app)->assertUnauthorized();

        $this->refresh($browser)->assertOk();
    }

    public function test_signing_out_in_the_browser_keeps_the_installed_app_signed_in(): void
    {
        $signIn = $this->postJson('/api/v1/auth/token', ['username' => 'alice', 'password' => 'secret'])->assertOk();
        $browser = $this->refreshCookieValue($signIn);
        $app = $this->refreshCookieValue($this->fork($browser)->assertOk());

        $this->withBearer((string) $signIn->json('access_token'))
            ->withUnencryptedCookie(RefreshCookie::NAME, $browser)
            ->withCredentials()
            ->postJson('/api/v1/auth/revoke')
            ->assertNoContent();

        $this->assertSame(1, (int) $this->row($browser)->revoked);
        $this->refresh($app)->assertOk();
    }

    public function test_a_signed_out_or_unknown_token_cannot_fork(): void
    {
        $signIn = $this->postJson('/api/v1/auth/token', ['username' => 'alice', 'password' => 'secret'])->assertOk();
        $browser = $this->refreshCookieValue($signIn);
        $this->withBearer((string) $signIn->json('access_token'))
            ->withUnencryptedCookie(RefreshCookie::NAME, $browser)
            ->withCredentials()
            ->postJson('/api/v1/auth/revoke')
            ->assertNoContent();

        $this->fork($browser)->assertUnauthorized();
        $this->fork(bin2hex(random_bytes(32)))->assertUnauthorized();
        $this->flushCookies()->postJson('/api/v1/auth/fork')
            ->assertUnauthorized()
            ->assertJson(['detail' => 'Missing refresh token.', 'code' => 'unauthorized']);
    }

    public function test_a_body_supplied_token_is_ignored(): void
    {
        $browser = $this->signIn();

        $this->flushCookies()->postJson('/api/v1/auth/fork', ['refresh_token' => $browser])
            ->assertUnauthorized()
            ->assertJson(['detail' => 'Missing refresh token.']);
        $this->assertSame(0, ApiRefreshToken::query()->whereNotNull('parent_family_id')->count());
    }

    public function test_a_sign_out_everywhere_since_the_copy_refuses_the_fork(): void
    {
        $browser = $this->signIn();
        User::query()->where('username', 'alice')->increment('access_token_epoch');

        $this->fork($browser)->assertUnauthorized();
        $this->assertSame(0, ApiRefreshToken::query()->whereNotNull('parent_family_id')->where('revoked', 0)->count());
    }

    public function test_a_disabled_account_cannot_fork(): void
    {
        $browser = $this->signIn();
        User::query()->where('username', 'alice')->update(['enabled' => 0]);

        $this->fork($browser)->assertUnauthorized();
        $this->assertSame(0, ApiRefreshToken::query()->whereNotNull('parent_family_id')->count());
    }

    public function test_a_guest_token_cannot_fork(): void
    {
        $guest = app(RefreshTokenRepository::class)->issue('alice', 'guest');

        $this->fork($guest)->assertUnauthorized();
        $this->assertSame(0, ApiRefreshToken::query()->whereNotNull('parent_family_id')->count());
    }

    public function test_forks_are_rate_limited(): void
    {
        $browser = $this->signIn();
        for ($i = 0; $i < 10; $i++) {
            $this->fork($browser)->assertOk();
        }

        $this->fork($browser)->assertStatus(429);
    }

    private function flushCookies(): self
    {
        $this->unencryptedCookies = [];
        $this->defaultCookies = [];

        return $this;
    }

    private function signIn(): string
    {
        $response = $this->postJson('/api/v1/auth/token', ['username' => 'alice', 'password' => 'secret']);
        $response->assertOk();

        return $this->refreshCookieValue($response);
    }

    private function fork(string $refreshToken): TestResponse
    {
        return $this->withUnencryptedCookie(RefreshCookie::NAME, $refreshToken)
            ->withCredentials()
            ->postJson('/api/v1/auth/fork');
    }

    private function refresh(string $refreshToken): TestResponse
    {
        return $this->postRefresh($refreshToken);
    }

    private function row(string $refreshToken): ApiRefreshToken
    {
        $row = ApiRefreshToken::query()->where('token_hash', RefreshTokenRepository::hashToken($refreshToken))->first();
        $this->assertNotNull($row);

        return $row;
    }

    private function familyOf(string $refreshToken): string
    {
        $family = $this->row($refreshToken)->family_id;
        $this->assertIsString($family);

        return $family;
    }

    private function ageRotation(string $refreshToken): void
    {
        ApiRefreshToken::query()
            ->where('token_hash', RefreshTokenRepository::hashToken($refreshToken))
            ->update(['rotated_at' => time() - (RefreshTokenRepository::ROTATION_GRACE_SECONDS + 1)]);
    }
}
