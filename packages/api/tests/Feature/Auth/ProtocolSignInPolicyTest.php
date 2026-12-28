<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Dav\Auth\VerifiedPasswordMemory;
use App\Models\User;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\Policy\SecurityPolicyWriter;
use App\Services\Auth\UiSessionService;
use Illuminate\Contracts\Cache\Repository;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Tests\Support\TwoFactorTestHelpers;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The protocol sign-in policy on DAV Basic and Meet Basic (#3049), and the
 * two-factor policy's effect on the account password there.
 */
final class ProtocolSignInPolicyTest extends WgwDatabaseTestCase
{
    use TwoFactorTestHelpers;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTwoFactorWorld();
        $this->rememberIn(Cache::store('array'));
    }

    protected function tearDown(): void
    {
        $this->tearDownTwoFactorWorld();
        parent::tearDown();
    }

    public function test_account_password_allowed_keeps_dav_and_meet_as_before(): void
    {
        $plain = $this->appPassword('bob');
        $this->policy(['protocolSignIn' => 'account_password_allowed']);

        $this->dav('bob', 'secret')->assertStatus(207);
        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', 'secret'));
        $this->assertSame('bob', $this->meet('bob', $plain));
    }

    public function test_app_passwords_only_keeps_the_account_password_during_the_grace_period(): void
    {
        $this->policy(['protocolSignIn' => 'app_passwords_only', 'graceDays' => 7]);
        Carbon::setTestNow(Carbon::now()->addDays(6));

        $this->dav('bob', 'secret')->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', 'secret'));
    }

    public function test_app_passwords_only_refuses_the_account_password_after_the_deadline_also_from_memory(): void
    {
        $plain = $this->appPassword('bob');
        $this->policy(['protocolSignIn' => 'app_passwords_only', 'graceDays' => 7]);
        // Remembered in APCu memory during the grace period.
        $this->dav('bob', 'secret')->assertStatus(207);

        Carbon::setTestNow(Carbon::now()->addDays(7));

        $this->dav('bob', 'secret')->assertStatus(401);
        $this->assertNull($this->meet('bob', 'secret'));
        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', $plain));
        $this->dav('carol', 'secret')->assertStatus(401);
    }

    public function test_app_passwords_only_with_no_grace_refuses_at_once(): void
    {
        $plain = $this->appPassword('bob');
        $this->policy(['protocolSignIn' => 'app_passwords_only', 'graceDays' => 0]);

        $this->dav('bob', 'secret')->assertStatus(401);
        $this->assertNull($this->meet('bob', 'secret'));
        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', $plain));
    }

    public function test_off_refuses_every_basic_sign_in_app_passwords_included(): void
    {
        $plain = $this->appPassword('bob');
        $this->policy(['protocolSignIn' => 'off']);

        $this->dav('bob', 'secret')->assertStatus(401);
        $this->dav('bob', $plain)->assertStatus(401);
        $this->assertNull($this->meet('bob', 'secret'));
        $this->assertNull($this->meet('bob', $plain));
    }

    public function test_off_does_not_count_on_the_protocol_limiter(): void
    {
        $this->policy(['protocolSignIn' => 'off']);
        for ($i = 0; $i < 30; $i++) {
            $this->dav('bob', 'secret')->assertStatus(401);
        }

        $this->assertTrue(app(LoginRateLimiter::class)->allowProtocol('bob', '203.0.113.9'));
    }

    public function test_off_keeps_browser_session_dav_working(): void
    {
        $this->policy(['protocolSignIn' => 'off']);
        $cookie = app(UiSessionService::class)->buildCookie('bob', 'SabreDAV', '/')->getValue();
        $_COOKIE['sabre_ui_auth'] = $cookie;

        try {
            $this->withUnencryptedCookie('sabre_ui_auth', (string) $cookie)
                ->call('PROPFIND', '/files', [], [], [], ['HTTP_DEPTH' => '0', 'REMOTE_ADDR' => '203.0.113.9'])
                ->assertStatus(207);
        } finally {
            unset($_COOKIE['sabre_ui_auth']);
        }
    }

    public function test_off_refuses_an_app_password_while_throttled_too(): void
    {
        $plain = $this->appPassword('bob');
        $limiter = app(LoginRateLimiter::class);
        for ($i = 0; $i < 50 && $limiter->allowProtocol('bob', '203.0.113.9'); $i++) {
            $limiter->hitProtocol('bob', '203.0.113.9');
        }
        $this->dav('bob', $plain)->assertStatus(207);
        $this->policy(['protocolSignIn' => 'off']);

        $this->dav('bob', $plain)->assertStatus(401);
    }

    public function test_two_factor_policy_refuses_the_account_password_of_a_covered_user_after_its_deadline(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 3]);
        $this->dav('bob', 'secret')->assertStatus(207);

        Carbon::setTestNow(Carbon::now()->addDays(3));

        $this->dav('bob', 'secret')->assertStatus(401);
        $this->assertNull($this->meet('bob', 'secret'));
    }

    public function test_two_factor_for_admins_leaves_other_users_alone(): void
    {
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 0]);

        $this->dav('bob', 'secret')->assertStatus(207);
        $this->dav('alice', 'secret')->assertStatus(401);
        $this->assertSame('bob', $this->meet('bob', 'secret'));
        $this->assertNull($this->meet('alice', 'secret'));
    }

    public function test_admins_to_everyone_keeps_refusing_an_admin_whose_deadline_passed(): void
    {
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 7]);
        Carbon::setTestNow(Carbon::now()->addDays(8));
        $this->policy(['twoFactor' => 'everyone']);

        $this->dav('alice', 'secret')->assertStatus(401);
        $this->assertNull($this->meet('alice', 'secret'));
        // bob is newly covered and keeps his account password for the new grace period.
        $this->dav('bob', 'secret')->assertStatus(207);
    }

    public function test_federated_and_guest_users_are_not_covered_by_the_two_factor_policy(): void
    {
        User::query()->where('username', 'bob')->update(['origin' => User::ORIGIN_FEDERATED]);
        User::query()->where('username', 'carol')->update(['origin' => User::ORIGIN_GUEST]);
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);

        $policy = app(SecurityPolicy::class);
        $this->assertFalse($policy->coversTwoFactor('bob'));
        $this->assertFalse($policy->coversTwoFactor('carol'));
        $this->assertFalse($policy->refusesAccountPassword('bob'));
        $this->assertFalse($policy->refusesAccountPassword('carol'));
        $this->assertTrue($policy->refusesAccountPassword('alice'));
    }

    // ---- Helpers -----------------------------------------------------------

    /**
     * @param  array{twoFactor?: string, protocolSignIn?: string, graceDays?: int}  $values
     */
    private function policy(array $values): void
    {
        app(SecurityPolicyWriter::class)->save($values, 'alice');
    }

    private function appPassword(string $username): string
    {
        return app(AppPasswordService::class)->create($username, 'Phone')['password'];
    }

    private function rememberIn(?Repository $store): void
    {
        $this->app->instance(VerifiedPasswordMemory::class, new class($store) extends VerifiedPasswordMemory
        {
            public function __construct(private readonly ?Repository $memory) {}

            public function store(): ?Repository
            {
                return $this->memory;
            }
        });
    }
}
