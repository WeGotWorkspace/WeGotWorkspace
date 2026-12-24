<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Exceptions\ApiHttpException;
use App\Models\User;
use App\Models\UserMfa;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\Policy\SecurityPolicyWriter;
use App\Services\Mcp\ConsentIntent;
use Illuminate\Support\Carbon;
use Illuminate\Testing\TestResponse;
use Tests\Support\ConfiguresMcp;
use Tests\Support\TwoFactorTestHelpers;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The two-factor policy at sign-in (#3049): the setup step on web sign-in and
 * assistant connect, skipping before the deadline, and no tokens after it
 * without a confirmed code.
 */
final class TwoFactorPolicySignInTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use TwoFactorTestHelpers;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTwoFactorWorld();
    }

    protected function tearDown(): void
    {
        $this->tearDownTwoFactorWorld();
        parent::tearDown();
    }

    // ---- Web sign-in -------------------------------------------------------

    public function test_off_signs_in_with_the_password_alone(): void
    {
        $this->policy(['twoFactor' => 'off']);

        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'ok');
        $this->signInWithPassword('alice')->assertOk()->assertJsonPath('status', 'ok');
    }

    public function test_admins_asks_only_admins_to_set_it_up(): void
    {
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 7]);

        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'ok');
        $setup = $this->signInWithPassword('alice')->assertOk();
        $setup->assertJsonPath('status', 'mfa_setup_required')
            ->assertJsonPath('client', 'spa')
            ->assertJsonPath('skippable', true)
            ->assertJsonPath('deadline', Carbon::now()->addDays(7)->utc()->toIso8601String());
        $this->assertNull($setup->json('access_token'));
        $this->assertSame([], $setup->headers->getCookies());
        $this->assertStringStartsWith('otpauth://totp/', (string) $setup->json('otpauth_uri'));
    }

    public function test_everyone_can_skip_during_the_grace_period_and_the_skip_is_counted(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $challenge = (string) $this->signInWithPassword('bob')->assertJsonPath('status', 'mfa_setup_required')->json('challenge');

        $done = $this->skip($challenge)->assertOk();

        $done->assertJsonPath('status', 'ok');
        $this->assertNotSame('', (string) $done->json('access_token'));
        $this->assertSame(1, (int) User::query()->where('username', 'bob')->value('mfa_setup_skips'));
        $this->assertNotNull(User::query()->where('username', 'bob')->value('mfa_setup_skipped_at'));
        // A challenge skips once.
        $this->skip($challenge)->assertNotFound();
    }

    public function test_after_the_deadline_the_setup_cannot_be_skipped_and_gives_no_tokens(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 2]);
        Carbon::setTestNow(Carbon::now()->addDays(2));

        $setup = $this->signInWithPassword('bob')->assertOk()->assertJsonPath('skippable', false);
        $this->skip((string) $setup->json('challenge'))
            ->assertForbidden()
            ->assertJsonPath('code', 'mfa_setup_required');
        $this->assertSame(0, (int) User::query()->where('username', 'bob')->value('mfa_setup_skips'));
    }

    public function test_admins_to_everyone_keeps_the_admins_deadline_that_already_passed(): void
    {
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 7]);
        Carbon::setTestNow(Carbon::now()->addDays(8));
        $this->policy(['twoFactor' => 'everyone']);
        $newDeadline = Carbon::now()->addDays(7)->utc()->toIso8601String();

        // alice is an admin: her grace ended before the switch and does not restart.
        $admin = $this->signInWithPassword('alice')->assertOk()
            ->assertJsonPath('status', 'mfa_setup_required')
            ->assertJsonPath('skippable', false);
        $this->skip((string) $admin->json('challenge'))
            ->assertForbidden()
            ->assertJsonPath('code', 'mfa_setup_required');

        // bob is newly covered: he can skip until the new deadline.
        $this->nextStep();
        $member = $this->signInWithPassword('bob')->assertOk()
            ->assertJsonPath('skippable', true)
            ->assertJsonPath('deadline', $newDeadline);
        $this->skip((string) $member->json('challenge'))->assertOk()->assertJsonPath('status', 'ok');
    }

    public function test_no_grace_is_immediate(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);

        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('skippable', false);
    }

    public function test_confirming_a_code_turns_it_on_and_signs_in_with_recovery_codes(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);
        $setup = $this->signInWithPassword('bob')->assertOk();
        $secret = (string) $setup->json('secret');

        $done = $this->setUpWith((string) $setup->json('challenge'), $this->code($secret))->assertOk();

        $done->assertJsonPath('status', 'ok');
        $this->assertCount(10, (array) $done->json('recovery_codes'));
        $this->assertNotNull($done->getCookie('wgw_refresh', false));
        $this->assertNotNull(UserMfa::query()->where('username', 'bob')->value('enabled_at'));
        // The access token works: the epoch was read after two-factor went on.
        $this->withHeader('Authorization', 'Bearer '.$done->json('access_token'))->getJson('/api/v1/me')->assertOk();

        // The next sign-in asks for a code like any two-factor user.
        $this->nextStep();
        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'mfa_required');
    }

    public function test_a_wrong_code_is_refused_and_turns_nothing_on(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);
        $setup = $this->signInWithPassword('bob')->assertOk();
        $code = $this->code((string) $setup->json('secret')) === '000000' ? '111111' : '000000';

        $this->setUpWith((string) $setup->json('challenge'), $code)
            ->assertUnauthorized()
            ->assertJsonPath('code', 'mfa_code_invalid');
        $this->assertNull(UserMfa::query()->where('username', 'bob')->value('enabled_at'));
    }

    public function test_a_user_with_two_factor_on_gets_the_normal_code_step(): void
    {
        $this->turnOnMfa('bob');
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);

        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'mfa_required');
    }

    public function test_a_skip_after_the_policy_went_off_signs_in_without_counting(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);
        $challenge = (string) $this->signInWithPassword('bob')->json('challenge');
        $this->policy(['twoFactor' => 'off']);

        $this->skip($challenge)->assertOk()->assertJsonPath('status', 'ok');
        $this->assertSame(0, (int) User::query()->where('username', 'bob')->value('mfa_setup_skips'));
    }

    public function test_a_wrong_password_never_reaches_the_setup_step(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);

        $this->signInWithPassword('bob', 'wrong')->assertUnauthorized();
        $this->assertSame(0, $this->openChallenges('bob'));
    }

    public function test_a_disabled_user_cannot_finish_the_setup_step(): void
    {
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $setup = $this->signInWithPassword('bob')->assertOk();
        User::query()->where('username', 'bob')->update(['enabled' => false]);

        $this->skip((string) $setup->json('challenge'))->assertUnauthorized();
    }

    // ---- Assistant connect -------------------------------------------------

    public function test_assistant_connect_asks_for_setup_then_signs_in_with_recovery_codes(): void
    {
        $this->enableMcp();
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 0]);

        $setup = $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret', 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('status', 'mfa_setup_required')
            ->assertJsonPath('client', 'oauth')
            ->assertJsonPath('skippable', false);
        $this->assertGuest('web');

        $this->postJson('/oauth/session', ['challenge' => $setup->json('challenge'), 'skip' => true, 'intent' => $this->intent()])
            ->assertForbidden();
        $this->assertGuest('web');

        $done = $this->postJson('/oauth/session', [
            'challenge' => $setup->json('challenge'),
            'code' => $this->code((string) $setup->json('secret')),
            'intent' => $this->intent(),
        ])->assertOk()->assertJsonPath('status', 'ok');
        $this->assertCount(10, (array) $done->json('recovery_codes'));
        $this->assertAuthenticated('web');
    }

    public function test_assistant_connect_can_skip_during_the_grace_period(): void
    {
        $this->enableMcp();
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $setup = $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret', 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('skippable', true);

        $this->postJson('/oauth/session', ['challenge' => $setup->json('challenge'), 'skip' => true, 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('status', 'ok');
        $this->assertAuthenticated('web');
        $this->assertSame(1, (int) User::query()->where('username', 'bob')->value('mfa_setup_skips'));
    }

    public function test_assistant_connect_admins_asks_only_admins_to_set_it_up(): void
    {
        $this->enableMcp();
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 0]);

        $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret', 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('status', 'ok');
        $this->postJson('/oauth/session', ['username' => 'alice', 'password' => 'secret', 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('status', 'mfa_setup_required')
            ->assertJsonPath('skippable', false);
    }

    public function test_assistant_connect_off_signs_in_with_the_password(): void
    {
        $this->enableMcp();
        $this->policy(['twoFactor' => 'off']);

        $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret', 'intent' => $this->intent()])
            ->assertOk()
            ->assertJsonPath('status', 'ok');
        $this->assertAuthenticated('web');
    }

    public function test_a_setup_challenge_only_works_for_its_own_client(): void
    {
        $this->enableMcp();
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $spa = (string) $this->signInWithPassword('bob')->json('challenge');
        $oauth = (string) $this->postJson('/oauth/session', ['username' => 'carol', 'password' => 'secret', 'intent' => $this->intent()])
            ->json('challenge');

        $this->postJson('/oauth/session', ['challenge' => $spa, 'code' => '123456', 'intent' => $this->intent()])->assertNotFound();
        $this->skip($oauth)->assertNotFound();
    }

    // ---- Refresh and fork --------------------------------------------------

    public function test_refresh_and_fork_work_until_the_deadline_then_send_a_covered_user_to_sign_in(): void
    {
        $tokens = app(AuthTokenService::class);
        $this->policy(['twoFactor' => 'everyone', 'graceDays' => 2]);
        $refresh = $tokens->issueForUsername('bob')['refresh_token'];

        $refresh = $tokens->refresh($refresh)['refresh_token'];
        $tokens->fork($refresh);

        Carbon::setTestNow(Carbon::now()->addDays(2));
        $this->assertRefused(fn () => $tokens->refresh($refresh));
        // The refused session ends: the next try is a plain invalid token.
        $this->assertRefused(fn () => $tokens->refresh($refresh), 'unauthorized');

        $other = $tokens->issueForUsername('bob')['refresh_token'];
        $this->assertRefused(fn () => $tokens->fork($other));
    }

    public function test_refresh_after_the_deadline_still_works_with_two_factor_on_or_when_not_covered(): void
    {
        $tokens = app(AuthTokenService::class);
        $this->turnOnMfa('carol');
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->seedWgwUser('erin', displayName: 'Erin');
        User::query()->where('username', 'dave')->update(['origin' => User::ORIGIN_FEDERATED]);
        User::query()->where('username', 'erin')->update(['origin' => User::ORIGIN_GUEST]);
        $this->policy(['twoFactor' => 'admins', 'graceDays' => 0]);

        // bob is not an admin, carol has two-factor on.
        $this->assertSame('bob', $tokens->refresh($tokens->issueForUsername('bob')['refresh_token'])['username']);
        $this->assertSame('carol', $tokens->refresh($tokens->issueForUsername('carol')['refresh_token'])['username']);
        $this->assertRefused(fn () => $tokens->refresh($tokens->issueForUsername('alice')['refresh_token']));

        $this->policy(['twoFactor' => 'everyone']);
        Carbon::setTestNow(Carbon::now()->addDay());
        // Federated people and guests are never covered.
        foreach (['dave', 'erin'] as $username) {
            $this->assertSame($username, $tokens->refresh($tokens->issueForUsername($username)['refresh_token'])['username']);
        }
    }

    // ---- Helpers -----------------------------------------------------------

    private function assertRefused(\Closure $call, string $code = 'mfa_setup_required'): void
    {
        try {
            $call();
            $this->fail('Expected the refresh to be refused.');
        } catch (ApiHttpException $e) {
            $this->assertSame(401, $e->apiErrorStatus());
            $this->assertSame($code, $e->errorCode());
        }
    }

    /**
     * @param  array{twoFactor?: string, protocolSignIn?: string, graceDays?: int}  $values
     */
    private function policy(array $values): void
    {
        app(SecurityPolicyWriter::class)->save($values, 'alice');
    }

    private function skip(string $challenge): TestResponse
    {
        return $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.20'])
            ->postJson('/api/v1/auth/mfa-challenges/'.$challenge.'/skip');
    }

    private function setUpWith(string $challenge, string $code): TestResponse
    {
        return $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.20'])
            ->postJson('/api/v1/auth/mfa-challenges/'.$challenge.'/setup', ['code' => $code]);
    }

    private function intent(): string
    {
        return app(ConsentIntent::class)->issue('_login', 'session');
    }
}
