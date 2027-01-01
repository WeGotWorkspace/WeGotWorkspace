<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Models\Notification;
use App\Models\SecurityPolicyChange;
use App\Models\User;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\Policy\SecurityPolicy;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Tests\Support\AdminOverJmap;
use Tests\Support\TwoFactorTestHelpers;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The admin side of the security policy (#3049): reading, the affected people,
 * saving with an audit row, the guard for the saving admin, the DAV notice,
 * and the command line.
 */
final class SecurityPolicyAdminTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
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

    public function test_defaults_change_nothing(): void
    {
        $policy = $this->policy();
        $this->assertSame('off', $policy['twoFactor']);
        $this->assertSame('account_password_allowed', $policy['protocolSignIn']);
        $this->assertSame(7, $policy['graceDays']);
        $this->assertNull($policy['twoFactorDeadline']);
        $this->assertNull($policy['protocolDeadline']);
        $this->assertSame([], $policy['changes']);
        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'ok');
        $this->dav('bob', 'secret')->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', 'secret'));
    }

    public function test_saving_stores_the_policy_with_who_and_when(): void
    {
        $this->turnOnMfa('alice');

        $state = $this->savePolicy([
            'twoFactor' => 'everyone',
            'protocolSignIn' => 'app_passwords_only',
            'graceDays' => 14,
        ]);

        $this->assertSame('everyone', $state['twoFactor']);
        $this->assertSame('app_passwords_only', $state['protocolSignIn']);
        $this->assertSame(14, $state['graceDays']);
        $this->assertSame(Carbon::now()->addDays(14)->utc()->toIso8601String(), $state['twoFactorDeadline']);
        $this->assertSame(Carbon::now()->addDays(14)->utc()->toIso8601String(), $state['protocolDeadline']);
        $this->assertSame(3, SecurityPolicyChange::query()->where('actor', 'alice')->count());
        $this->assertSame(
            ['off', 'everyone'],
            [SecurityPolicyChange::query()->where('setting', SecurityPolicy::TWO_FACTOR)->value('old_value'), SecurityPolicyChange::query()->where('setting', SecurityPolicy::TWO_FACTOR)->value('new_value')],
        );
        $this->assertCount(3, (array) $state['changes']);

        // Saving the same values again logs nothing.
        $this->savePolicy(['twoFactor' => 'everyone']);
        $this->assertSame(3, SecurityPolicyChange::query()->count());
    }

    public function test_the_deadline_starts_when_a_policy_gets_stricter_and_stays_when_it_relaxes(): void
    {
        $this->turnOnMfa('alice');
        $this->savePolicy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $first = Carbon::now()->addDays(7)->utc()->toIso8601String();
        Carbon::setTestNow(Carbon::now()->addDays(2));

        $this->assertSame($first, $this->savePolicy(['twoFactor' => 'admins'])['twoFactorDeadline']);
        // Stricter again: a new deadline for the people it newly covers, while admins
        // keep the deadline that started when the policy first left off.
        $this->assertSame(Carbon::now()->addDays(7)->utc()->toIso8601String(), $this->savePolicy(['twoFactor' => 'everyone'])['twoFactorDeadline']);
        $this->assertSame($first, app(SecurityPolicy::class)->twoFactorDeadlineFor('alice')?->utc()->toIso8601String());
        $this->assertNull($this->savePolicy(['twoFactor' => 'off'])['twoFactorDeadline']);
        $this->assertNull(AppSetting::getValue(SecurityPolicy::TWO_FACTOR_SINCE));
        $this->assertNull(AppSetting::getValue(SecurityPolicy::TWO_FACTOR_ADMINS_SINCE));
    }

    public function test_an_admin_without_two_factor_cannot_require_it(): void
    {
        $this->assertSame('mfa_required_for_policy', $this->refusePolicy(['twoFactor' => 'admins'], 409)['code'] ?? null);
        $this->refusePolicy(['twoFactor' => 'everyone'], 409);
        $this->assertSame(0, SecurityPolicyChange::query()->count());

        // The protocol policy does not need it.
        $this->savePolicy(['protocolSignIn' => 'app_passwords_only']);
    }

    public function test_invalid_values_are_refused(): void
    {
        $this->turnOnMfa('alice');

        $this->refusePolicy(['twoFactor' => 'some'], 422);
        $this->refusePolicy(['protocolSignIn' => 'maybe'], 422);
        $this->refusePolicy(['graceDays' => 91], 422);
        $this->refusePolicy(['graceDays' => -1], 422);
        $this->refusePolicy(['graceDays' => 'soon'], 422);
        $this->assertSame(0, SecurityPolicyChange::query()->count());
    }

    public function test_only_admins_reach_the_policy(): void
    {
        $carol = app(AuthTokenService::class)->issueForUsername('carol')['access_token'];

        $this->assertAdminCapabilityRefused($carol, 'AdminSecurityPolicy/get', ['ids' => ['singleton']], 'carol');
        $this->assertAdminCapabilityRefused($carol, 'AdminSecurityPolicy/set', ['update' => ['singleton' => ['protocolSignIn' => 'off']]], 'carol');
        $this->assertAdminCapabilityRefused($carol, 'AdminSecurityPolicy/impact', [], 'carol');
        $this->assertNull(AppSetting::getValue(SecurityPolicy::PROTOCOL));
    }

    public function test_the_generic_settings_save_cannot_change_the_policy(): void
    {
        $this->saveAdminSettings($this->adminToken(), [
            'two_factor_policy' => 'everyone',
            'protocol_sign_in_policy' => 'off',
            'security_policy_grace_days' => 0,
        ]);

        $this->assertNull(AppSetting::getValue(SecurityPolicy::TWO_FACTOR));
        $this->assertNull(AppSetting::getValue(SecurityPolicy::PROTOCOL));
        $this->dav('bob', 'secret')->assertStatus(207);
    }

    public function test_impact_names_the_people_a_proposed_policy_affects(): void
    {
        $this->turnOnMfa('carol');
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDays(3)]);
        User::query()->where('username', 'alice')->update(['dav_password_used_at' => Carbon::now()->subDays(40)]);

        $everyone = $this->impact(['twoFactor' => 'everyone', 'protocolSignIn' => 'app_passwords_only']);
        $this->assertSame(['alice', 'bob'], array_column((array) $everyone['twoFactorPending'], 'username'));
        $this->assertSame(['bob'], array_column((array) $everyone['davAccountPassword'], 'username'));
        $this->assertSame('Bob', $everyone['davAccountPassword'][0]['displayName']);
        $this->assertSame([], $everyone['davClients']);

        $admins = $this->impact(['twoFactor' => 'admins']);
        $this->assertSame(['alice'], array_column((array) $admins['twoFactorPending'], 'username'));

        app(AppPasswordService::class)->create('carol', 'Phone');
        $plain = app(AppPasswordService::class)->create('carol', 'Laptop')['password'];
        $this->dav('carol', $plain)->assertStatus(207);
        $off = $this->impact(['protocolSignIn' => 'off']);
        $this->assertSame(['bob', 'carol'], array_column((array) $off['davClients'], 'username'));

        [$name, $error] = $this->adminMethod($this->adminToken(), 'AdminSecurityPolicy/impact', ['twoFactor' => 'all']);
        $this->assertSame('error', $name);
        $this->assertSame('invalidArguments', $error['type']);
    }

    public function test_guests_and_federated_people_are_never_pending(): void
    {
        User::query()->where('username', 'bob')->update(['origin' => User::ORIGIN_FEDERATED]);
        User::query()->where('username', 'carol')->update(['origin' => User::ORIGIN_GUEST]);

        $impact = $this->impact(['twoFactor' => 'everyone']);

        $this->assertSame(['alice'], array_column((array) $impact['twoFactorPending'], 'username'));
    }

    public function test_the_state_shows_skips(): void
    {
        $this->turnOnMfa('alice');
        $this->savePolicy(['twoFactor' => 'everyone', 'graceDays' => 7]);
        $challenge = (string) $this->signInWithPassword('bob')->json('challenge');
        $this->postJson('/api/v1/auth/mfa-challenges/'.$challenge.'/skip')->assertOk();

        $pending = collect((array) $this->policy()['affected']['twoFactorPending'])->keyBy('username');

        $this->assertSame(1, $pending['bob']['skips']);
        $this->assertNotNull($pending['bob']['lastSkippedAt']);
        $this->assertSame(0, $pending['carol']['skips']);
    }

    public function test_app_passwords_only_leaves_a_notice_for_account_password_users(): void
    {
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);
        $this->turnOnMfa('carol');
        User::query()->where('username', 'carol')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        $this->savePolicy(['protocolSignIn' => 'app_passwords_only']);

        $rows = Notification::query()->where('domain', 'security')->get();
        $this->assertSame(['bob'], $rows->pluck('principal')->all());
        $this->assertSame('/settings/security', $rows->first()?->navigate);
        $this->assertStringContainsString('app password', (string) $rows->first()?->title);
        // The row keeps only the deadline day; the inbox words it (#3034).
        $deadline = (new SecurityPolicy(app(AdminRoleResolver::class)))->protocolDeadline()?->copy()->utc();
        $this->assertNotNull($deadline);
        $this->assertSame(['deadline' => $deadline->format('Y-m-d')], $rows->firstOrFail()->data);
        $bell = $this->withBearer(app(AuthTokenService::class)->issueForUsername('bob')['access_token'])
            ->getJson('/api/v1/notifications')->assertOk()->json('list.0');
        $this->assertSame('Create an app password for your calendar and contacts apps', $bell['title']);
        $this->assertSame(
            'A calendar, contacts or files app signs in with your account password. Your workspace accepts only app passwords from '
                .$deadline->format('j F Y').'. Create one in Settings → Security.',
            $bell['body'],
        );

        // Saving it again changes nothing and sends nothing.
        $this->savePolicy(['protocolSignIn' => 'app_passwords_only']);
        $this->assertSame(1, Notification::query()->where('domain', 'security')->count());
    }

    public function test_stricter_two_factor_leaves_a_notice_for_covered_account_password_users(): void
    {
        $this->turnOnMfa('alice');
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);
        User::query()->where('username', 'alice')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        // admins covers alice, who has two-factor on: nobody to tell.
        $this->savePolicy(['twoFactor' => 'admins', 'graceDays' => 7]);
        $this->assertSame(0, Notification::query()->where('domain', 'security')->count());

        $this->savePolicy(['twoFactor' => 'everyone']);
        $rows = Notification::query()->where('domain', 'security')->get();
        $this->assertSame(['bob'], $rows->pluck('principal')->all());
        $this->assertSame('/settings/security', $rows->first()?->navigate);
        $this->assertStringContainsString('app password', (string) $rows->first()?->title);
        $this->assertStringContainsString(Carbon::now()->addDays(7)->utc()->format('j F Y'), (string) $rows->first()?->body);
        $this->assertSame(['deadline' => Carbon::now()->addDays(7)->utc()->format('Y-m-d')], $rows->firstOrFail()->data);
        $bell = $this->withBearer(app(AuthTokenService::class)->issueForUsername('bob')['access_token'])
            ->getJson('/api/v1/notifications')->assertOk()->json('list.0');
        $this->assertStringContainsString('accepts only app passwords from '.Carbon::now()->addDays(7)->utc()->format('j F Y').'.', (string) $bell['body']);

        // Saving it again, or relaxing it, sends nothing.
        $this->savePolicy(['twoFactor' => 'everyone']);
        $this->savePolicy(['twoFactor' => 'admins']);
        $this->assertSame(1, Notification::query()->where('domain', 'security')->count());
    }

    public function test_one_save_that_tightens_both_policies_sends_one_notice(): void
    {
        $this->turnOnMfa('alice');
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        $this->savePolicy([
            'twoFactor' => 'everyone',
            'protocolSignIn' => 'app_passwords_only',
        ]);

        $this->assertSame(['bob'], Notification::query()->where('domain', 'security')->pluck('principal')->all());
    }

    public function test_the_command_line_shows_and_changes_the_policy(): void
    {
        $this->assertSame(0, Artisan::call('wgw:security-policy', ['--two-factor' => 'everyone', '--grace-days' => '0']));
        $this->assertStringContainsString('Two-factor: everyone', Artisan::output());
        $this->assertSame(1, Artisan::call('wgw:security-policy', ['--protocol' => 'nope']));

        $this->assertSame('cli', SecurityPolicyChange::query()->value('actor'));
        $this->signInWithPassword('bob')->assertJsonPath('status', 'mfa_setup_required');

        // The way back in for an admin without a phone: policy off from the server.
        $this->assertSame(0, Artisan::call('wgw:security-policy', ['--two-factor' => 'off']));
        $this->signInWithPassword('alice')->assertJsonPath('status', 'ok');
    }

    private function adminToken(): string
    {
        return (string) app(AuthTokenService::class)->issueForUsername('alice')['access_token'];
    }

    /**
     * @return array<string, mixed>
     */
    private function policy(): array
    {
        return $this->adminSingleton($this->adminToken(), 'AdminSecurityPolicy');
    }

    /**
     * Saves the policy (it must be accepted) and returns it as read back.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    private function savePolicy(array $patch): array
    {
        $error = $this->adminSingletonUpdate($this->adminToken(), 'AdminSecurityPolicy', $patch);
        $this->assertNull($error, 'Policy refused: '.json_encode($error));

        return $this->policy();
    }

    /**
     * A save the server must refuse with this status; the SetError.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    private function refusePolicy(array $patch, int $status): array
    {
        $error = $this->adminSingletonUpdate($this->adminToken(), 'AdminSecurityPolicy', $patch);
        $this->assertNotNull($error, 'The policy was saved.');
        $this->assertSame($status, $error['status'] ?? null);

        return $error;
    }

    /**
     * @param  array<string, string>  $proposed
     * @return array<string, mixed>
     */
    private function impact(array $proposed): array
    {
        return $this->adminOk($this->adminToken(), 'AdminSecurityPolicy/impact', $proposed);
    }
}
