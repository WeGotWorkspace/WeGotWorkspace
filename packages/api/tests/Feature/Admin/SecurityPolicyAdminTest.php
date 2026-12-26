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
use Tests\Support\TwoFactorTestHelpers;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The admin side of the security policy (#3049): reading, the affected people,
 * saving with an audit row, the guard for the saving admin, the DAV notice,
 * and the command line.
 */
final class SecurityPolicyAdminTest extends WgwDatabaseTestCase
{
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
        $this->asAdmin()->getJson('/api/v1/admin/security-policy')
            ->assertOk()
            ->assertJsonPath('twoFactor', 'off')
            ->assertJsonPath('protocolSignIn', 'account_password_allowed')
            ->assertJsonPath('graceDays', 7)
            ->assertJsonPath('twoFactorDeadline', null)
            ->assertJsonPath('protocolDeadline', null)
            ->assertJsonPath('changes', []);
        $this->signInWithPassword('bob')->assertOk()->assertJsonPath('status', 'ok');
        $this->dav('bob', 'secret')->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', 'secret'));
    }

    public function test_saving_stores_the_policy_with_who_and_when(): void
    {
        $this->turnOnMfa('alice');

        $state = $this->asAdmin()->putJson('/api/v1/admin/security-policy', [
            'twoFactor' => 'everyone',
            'protocolSignIn' => 'app_passwords_only',
            'graceDays' => 14,
        ])->assertOk();

        $state->assertJsonPath('twoFactor', 'everyone')
            ->assertJsonPath('protocolSignIn', 'app_passwords_only')
            ->assertJsonPath('graceDays', 14)
            ->assertJsonPath('twoFactorDeadline', Carbon::now()->addDays(14)->utc()->toIso8601String())
            ->assertJsonPath('protocolDeadline', Carbon::now()->addDays(14)->utc()->toIso8601String());
        $this->assertSame(3, SecurityPolicyChange::query()->where('actor', 'alice')->count());
        $this->assertSame(
            ['off', 'everyone'],
            [SecurityPolicyChange::query()->where('setting', SecurityPolicy::TWO_FACTOR)->value('old_value'), SecurityPolicyChange::query()->where('setting', SecurityPolicy::TWO_FACTOR)->value('new_value')],
        );
        $this->assertCount(3, (array) $state->json('changes'));

        // Saving the same values again logs nothing.
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone'])->assertOk();
        $this->assertSame(3, SecurityPolicyChange::query()->count());
    }

    public function test_the_deadline_starts_when_a_policy_gets_stricter_and_stays_when_it_relaxes(): void
    {
        $this->turnOnMfa('alice');
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone', 'graceDays' => 7])->assertOk();
        $first = Carbon::now()->addDays(7)->utc()->toIso8601String();
        Carbon::setTestNow(Carbon::now()->addDays(2));

        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'admins'])
            ->assertJsonPath('twoFactorDeadline', $first);
        // Stricter again: a new deadline for the people it newly covers, while admins
        // keep the deadline that started when the policy first left off.
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone'])
            ->assertJsonPath('twoFactorDeadline', Carbon::now()->addDays(7)->utc()->toIso8601String());
        $this->assertSame($first, app(SecurityPolicy::class)->twoFactorDeadlineFor('alice')?->utc()->toIso8601String());
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'off'])
            ->assertJsonPath('twoFactorDeadline', null);
        $this->assertNull(AppSetting::getValue(SecurityPolicy::TWO_FACTOR_SINCE));
        $this->assertNull(AppSetting::getValue(SecurityPolicy::TWO_FACTOR_ADMINS_SINCE));
    }

    public function test_an_admin_without_two_factor_cannot_require_it(): void
    {
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'admins'])
            ->assertStatus(409)
            ->assertJsonPath('code', 'mfa_required_for_policy');
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone'])->assertStatus(409);
        $this->assertSame(0, SecurityPolicyChange::query()->count());

        // The protocol policy does not need it.
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['protocolSignIn' => 'app_passwords_only'])->assertOk();
    }

    public function test_invalid_values_are_refused(): void
    {
        $this->turnOnMfa('alice');

        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'some'])->assertStatus(422);
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['protocolSignIn' => 'maybe'])->assertStatus(422);
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['graceDays' => 91])->assertStatus(422);
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['graceDays' => -1])->assertStatus(422);
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['graceDays' => 'soon'])->assertStatus(422);
        $this->assertSame(0, SecurityPolicyChange::query()->count());
    }

    public function test_only_admins_reach_the_policy(): void
    {
        $carol = app(AuthTokenService::class)->issueForUsername('carol')['access_token'];

        $this->withBearer($carol)->getJson('/api/v1/admin/security-policy')->assertForbidden();
        $this->withBearer($carol)->putJson('/api/v1/admin/security-policy', ['protocolSignIn' => 'off'])->assertForbidden();
        $this->withBearer($carol)->getJson('/api/v1/admin/security-policy/impact')->assertForbidden();
    }

    public function test_the_generic_settings_save_cannot_change_the_policy(): void
    {
        $this->asAdmin()->putJson('/api/v1/admin/settings', [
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

        $everyone = $this->asAdmin()->getJson('/api/v1/admin/security-policy/impact?twoFactor=everyone&protocolSignIn=app_passwords_only')->assertOk();
        $this->assertSame(['alice', 'bob'], array_column((array) $everyone->json('twoFactorPending'), 'username'));
        $this->assertSame(['bob'], array_column((array) $everyone->json('davAccountPassword'), 'username'));
        $this->assertSame('Bob', $everyone->json('davAccountPassword.0.displayName'));
        $this->assertSame([], $everyone->json('davClients'));

        $admins = $this->asAdmin()->getJson('/api/v1/admin/security-policy/impact?twoFactor=admins')->assertOk();
        $this->assertSame(['alice'], array_column((array) $admins->json('twoFactorPending'), 'username'));

        app(AppPasswordService::class)->create('carol', 'Phone');
        $plain = app(AppPasswordService::class)->create('carol', 'Laptop')['password'];
        $this->dav('carol', $plain)->assertStatus(207);
        $off = $this->asAdmin()->getJson('/api/v1/admin/security-policy/impact?protocolSignIn=off')->assertOk();
        $this->assertSame(['bob', 'carol'], array_column((array) $off->json('davClients'), 'username'));

        $this->asAdmin()->getJson('/api/v1/admin/security-policy/impact?twoFactor=all')->assertStatus(422);
    }

    public function test_guests_and_federated_people_are_never_pending(): void
    {
        User::query()->where('username', 'bob')->update(['origin' => User::ORIGIN_FEDERATED]);
        User::query()->where('username', 'carol')->update(['origin' => User::ORIGIN_GUEST]);

        $impact = $this->asAdmin()->getJson('/api/v1/admin/security-policy/impact?twoFactor=everyone')->assertOk();

        $this->assertSame(['alice'], array_column((array) $impact->json('twoFactorPending'), 'username'));
    }

    public function test_the_state_shows_skips(): void
    {
        $this->turnOnMfa('alice');
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone', 'graceDays' => 7])->assertOk();
        $challenge = (string) $this->signInWithPassword('bob')->json('challenge');
        $this->postJson('/api/v1/auth/mfa-challenges/'.$challenge.'/skip')->assertOk();

        $pending = collect((array) $this->asAdmin()->getJson('/api/v1/admin/security-policy')->json('affected.twoFactorPending'))->keyBy('username');

        $this->assertSame(1, $pending['bob']['skips']);
        $this->assertNotNull($pending['bob']['lastSkippedAt']);
        $this->assertSame(0, $pending['carol']['skips']);
    }

    public function test_app_passwords_only_leaves_a_notice_for_account_password_users(): void
    {
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);
        $this->turnOnMfa('carol');
        User::query()->where('username', 'carol')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['protocolSignIn' => 'app_passwords_only'])->assertOk();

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
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['protocolSignIn' => 'app_passwords_only'])->assertOk();
        $this->assertSame(1, Notification::query()->where('domain', 'security')->count());
    }

    public function test_stricter_two_factor_leaves_a_notice_for_covered_account_password_users(): void
    {
        $this->turnOnMfa('alice');
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);
        User::query()->where('username', 'alice')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        // admins covers alice, who has two-factor on: nobody to tell.
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'admins', 'graceDays' => 7])->assertOk();
        $this->assertSame(0, Notification::query()->where('domain', 'security')->count());

        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone'])->assertOk();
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
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'everyone'])->assertOk();
        $this->asAdmin()->putJson('/api/v1/admin/security-policy', ['twoFactor' => 'admins'])->assertOk();
        $this->assertSame(1, Notification::query()->where('domain', 'security')->count());
    }

    public function test_one_save_that_tightens_both_policies_sends_one_notice(): void
    {
        $this->turnOnMfa('alice');
        User::query()->where('username', 'bob')->update(['dav_password_used_at' => Carbon::now()->subDay()]);

        $this->asAdmin()->putJson('/api/v1/admin/security-policy', [
            'twoFactor' => 'everyone',
            'protocolSignIn' => 'app_passwords_only',
        ])->assertOk();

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

    private function asAdmin(): static
    {
        return $this->withBearer(app(AuthTokenService::class)->issueForUsername('alice')['access_token']);
    }
}
