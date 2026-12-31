<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Dav\Auth\VerifiedPasswordMemory;
use App\Exceptions\ApiHttpException;
use App\Models\AppPassword;
use App\Models\User;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Mcp\ConsentIntent;
use App\Services\Meet\MeetRequestAuth;
use App\Support\WgwSettings;
use Illuminate\Cache\Events\KeyWritten;
use Illuminate\Contracts\Cache\Repository;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Event;
use Illuminate\Testing\TestResponse;
use Tests\Support\ConfiguresMcp;
use Tests\Support\InteractsWithAccountSecurityJmap;
use Tests\Support\SettingsOverJmap;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;

/**
 * App passwords for DAV and Meet Basic (#2271): the AppPassword JMAP type (#3229), both
 * Basic callers, and every route that must refuse them.
 */
final class AppPasswordTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use InteractsWithAccountSecurityJmap;
    use SettingsOverJmap;

    /** @var list<string|null> */
    private array $rememberedIn = [];

    protected function setUp(): void
    {
        parent::setUp();

        Event::listen(KeyWritten::class, function (KeyWritten $event): void {
            if (str_starts_with($event->key, 'dav-basic-verified:')) {
                $this->rememberedIn[] = $event->storeName;
            }
        });

        $this->app['env'] = 'production';
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);

        $installRoot = sys_get_temp_dir().'/wgw-app-passwords-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir.'/files/users', 0775, true);
        mkdir($dataDir.'/files/groups', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir, 'alice');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        $this->setAppSetting(WgwSettings::AUTH_REALM, 'SabreDAV');
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('carol', displayName: 'Carol');
        unset($_COOKIE['sabre_ui_auth']);
    }

    // ---- AppPassword over JMAP (#3229) ---------------------------------------

    public function test_create_returns_the_plaintext_once_and_stores_only_its_hash(): void
    {
        $token = $this->issueBearerTokenFor('bob');

        $created = $this->createAppPasswordOverJmap($token, ['name' => '  Phone calendar  ', 'currentPassword' => 'secret']);
        $this->assertSame('Phone calendar', $created['name']);
        $this->assertNull($created['lastUsedAt']);
        $this->assertNull($created['lastUsedClient']);
        $this->assertArrayNotHasKey('currentPassword', $created);

        $plain = (string) $created['password'];
        $this->assertMatchesRegularExpression('/^[a-z]{16}$/', $plain);

        $row = AppPassword::query()->sole();
        $this->assertSame((string) $row->id, $created['id']);
        $this->assertSame('bob', $row->username);
        $this->assertSame(AppPasswordService::hashNormalized($plain), $row->token_hash);
        $this->assertSame(hash('sha256', $plain), $row->token_hash);
        $this->assertStringNotContainsString($plain, json_encode($row->getAttributes(), JSON_THROW_ON_ERROR));
    }

    public function test_the_secret_is_never_returned_after_the_create(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $created = $this->createAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'secret']);
        $plain = (string) $created['password'];
        $hash = (string) AppPassword::query()->value('token_hash');

        // Get-all, get by id, get with `password` asked for by name, query and changes.
        $response = $this->securityJmap($token, [
            ['AppPassword/get', ['accountId' => 'bob', 'ids' => null], 'a'],
            ['AppPassword/get', ['accountId' => 'bob', 'ids' => [$created['id']]], 'b'],
            ['AppPassword/get', ['accountId' => 'bob', 'ids' => null, 'properties' => ['id', 'password', 'token_hash']], 'c'],
            ['AppPassword/query', ['accountId' => 'bob'], 'd'],
            ['AppPassword/changes', ['accountId' => 'bob', 'sinceState' => 'unknown'], 'e'],
        ])->assertOk();
        $body = (string) $response->getContent();
        $this->assertStringNotContainsString($plain, $body);
        $this->assertStringNotContainsString($hash, $body);
        $this->assertSame(
            ['id', 'name', 'createdAt', 'lastUsedAt', 'lastUsedClient', 'scope', 'available'],
            array_keys((array) $response->json('methodResponses.0.1.list.0')),
        );
        $this->assertSame([['id' => $created['id']]], $response->json('methodResponses.2.1.list'));
    }

    public function test_create_requires_the_account_password(): void
    {
        $token = $this->issueBearerTokenFor('bob');

        $missing = $this->refusedAppPasswordOverJmap($token, ['name' => 'Phone']);
        $this->assertSame('invalidProperties', $missing['type']);
        $this->assertSame(['currentPassword'], $missing['properties']);
        $wrong = $this->refusedAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'wrong']);
        $this->assertSame('forbidden', $wrong['type']);
        $this->assertSame('current_password_invalid', $wrong['code']);

        $this->assertSame(0, AppPassword::query()->count());
    }

    public function test_an_app_password_is_not_the_current_password(): void
    {
        $plain = $this->createAppPassword('bob');
        $token = $this->issueBearerTokenFor('bob');

        $refused = $this->refusedAppPasswordOverJmap($token, ['name' => 'Second', 'currentPassword' => $plain]);
        $this->assertSame('current_password_invalid', $refused['code']);

        $error = $this->settingsSetError($this->updateUserSettings($token, 'bob', [
            'password' => 'a-new-password',
            'currentPassword' => $plain,
        ]));
        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('current_password_invalid', $error['code']);
    }

    public function test_create_shares_the_sign_in_rate_limit(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        for ($attempt = 0; $attempt < LoginRateLimiter::USER_IP_LIMIT; $attempt++) {
            $this->assertSame('forbidden', $this->refusedAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'wrong'])['type']);
        }

        // The next attempt is refused before the password is checked, even a correct one ...
        $throttled = $this->refusedAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'secret']);
        $this->assertSame('rateLimit', $throttled['type']);
        $this->assertSame('throttled', $throttled['code']);
        $this->assertGreaterThan(0, (int) $throttled['retryAfter']);

        // ... and the web sign-in of the same user from the same address is on the same counter.
        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])
            ->assertStatus(429);
        $this->assertSame(0, AppPassword::query()->count());
    }

    public function test_name_is_required_and_at_most_sixty_characters(): void
    {
        $token = $this->issueBearerTokenFor('bob');

        foreach (['', '   ', str_repeat('x', 61)] as $name) {
            $refused = $this->refusedAppPasswordOverJmap($token, ['name' => $name, 'currentPassword' => 'secret']);
            $this->assertSame(['type' => 'invalidProperties', 'properties' => ['name']], array_intersect_key($refused, ['type' => 1, 'properties' => 1]));
        }
        $this->createAppPasswordOverJmap($token, ['name' => str_repeat('x', 60), 'currentPassword' => 'secret']);
    }

    public function test_only_the_create_properties_are_accepted_and_nothing_is_updated(): void
    {
        $token = $this->issueBearerTokenFor('bob');

        $refused = $this->refusedAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'secret', 'password' => 'abcdabcdabcdabcd']);
        $this->assertSame('invalidProperties', $refused['type']);
        $this->assertSame(['password'], $refused['properties']);

        $created = $this->createAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'secret']);
        $answer = $this->securitySet($token, 'AppPassword', ['update' => [$created['id'] => ['name' => 'Other']]]);
        $this->assertSame('forbidden', $answer['notUpdated'][$created['id']]['type']);
        $this->assertSame('Phone', AppPassword::query()->value('name'));
    }

    public function test_active_app_passwords_are_capped(): void
    {
        for ($i = 0; $i < AppPasswordService::MAX_ACTIVE; $i++) {
            $this->createAppPassword('bob', 'Client '.$i);
        }
        $token = $this->issueBearerTokenFor('bob');

        $refused = $this->refusedAppPasswordOverJmap($token, ['name' => 'One too many', 'currentPassword' => 'secret']);
        $this->assertSame('overQuota', $refused['type']);
        $this->assertSame('app_password_limit', $refused['code']);

        // A revoked one frees its place.
        $id = (string) AppPassword::query()->where('username', 'bob')->value('id');
        $this->assertSame([$id], $this->securitySet($token, 'AppPassword', ['destroy' => [$id]])['destroyed']);
        $this->createAppPasswordOverJmap($token, ['name' => 'Now it fits', 'currentPassword' => 'secret']);
    }

    public function test_revoking_another_users_app_password_is_not_found_and_leaves_it_working(): void
    {
        $carolPassword = $this->createAppPassword('carol');
        $carolId = (string) AppPassword::query()->where('username', 'carol')->value('id');
        $bobToken = $this->issueBearerTokenFor('bob');

        $answer = $this->securitySet($bobToken, 'AppPassword', ['destroy' => [$carolId]]);
        $this->assertSame([], $answer['destroyed']);
        $this->assertSame('notFound', $answer['notDestroyed'][$carolId]['type']);
        // Asked for by id, carol's row is as unknown as one that never existed.
        $got = $this->securityCall($bobToken, 'AppPassword/get', ['accountId' => 'bob', 'ids' => [$carolId, '999999']]);
        $this->assertSame([], $got['list']);
        $this->assertSame([$carolId, '999999'], $got['notFound']);
        $this->assertSame([], $this->securityList($bobToken, 'AppPassword'));
        // Another account id is not reachable at all.
        $this->assertSame('accountNotFound', $this->securityCallError($bobToken, 'AppPassword/get', ['accountId' => 'carol']));
        $this->assertSame('accountNotFound', $this->securityCallError($bobToken, 'AppPassword/set', ['accountId' => 'carol', 'destroy' => [$carolId]]));

        $this->assertNull(AppPassword::query()->whereKey((int) $carolId)->value('revoked_at'));
        $this->dav('carol', $carolPassword)->assertStatus(207);
    }

    public function test_revoked_app_passwords_stop_working_on_the_next_request_and_leave_the_list(): void
    {
        $one = $this->createAppPassword('bob', 'One');
        $two = $this->createAppPassword('bob', 'Two');
        $three = $this->createAppPassword('bob', 'Three');
        $token = $this->issueBearerTokenFor('bob');
        $oneId = (string) AppPassword::query()->where('name', 'One')->value('id');
        $this->dav('bob', $one)->assertStatus(207);

        $this->assertSame([$oneId], $this->securitySet($token, 'AppPassword', ['destroy' => [$oneId]])['destroyed']);
        $again = $this->securitySet($token, 'AppPassword', ['destroy' => [$oneId]]);
        $this->assertSame('notFound', $again['notDestroyed'][$oneId]['type']);
        $this->dav('bob', $one)->assertStatus(401);
        $this->assertNull($this->meet('bob', $one));
        $this->dav('bob', $two)->assertStatus(207);
        $this->assertSame(['Three', 'Two'], array_column($this->securityList($token, 'AppPassword'), 'name'));

        // Revoking every one is one set.
        $ids = array_column($this->securityList($token, 'AppPassword'), 'id');
        $this->assertSame($ids, $this->securitySet($token, 'AppPassword', ['destroy' => $ids])['destroyed']);
        $this->dav('bob', $two)->assertStatus(401);
        $this->dav('bob', $three)->assertStatus(401);
        $this->assertSame([], $this->securityList($token, 'AppPassword'));
    }

    public function test_every_write_moves_the_state_and_changes_reports_it(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $empty = $this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state'];

        $set = $this->securitySet($token, 'AppPassword', ['create' => ['n' => ['name' => 'Phone', 'currentPassword' => 'secret']]]);
        $this->assertSame($empty, $set['oldState']);
        $this->assertNotSame($empty, $set['newState']);
        $id = $set['created']['n']['id'];

        $changes = $this->securityCall($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => $empty]);
        $this->assertSame(['created' => [$id], 'updated' => [], 'destroyed' => []], array_intersect_key($changes, ['created' => 1, 'updated' => 1, 'destroyed' => 1]));
        $this->assertSame($set['newState'], $changes['newState']);
        $this->assertFalse($changes['hasMoreChanges']);

        // Use (lastUsedAt) does not move the state: a DAV sign-in wakes no tab.
        $this->createAppPassword('bob', 'Laptop');
        $afterOther = $this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state'];
        $laptop = (string) AppPassword::query()->where('name', 'Laptop')->value('id');
        AppPassword::query()->whereKey((int) $laptop)->update(['last_used_at' => Carbon::now(), 'last_used_client' => 'curl']);
        $this->assertSame($afterOther, $this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state']);

        // A revoke outside JMAP (sign-out everywhere) moves it too.
        app(AppPasswordService::class)->revokeAll('bob');
        $revoked = $this->securityCall($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => $afterOther]);
        $this->assertEqualsCanonicalizing([$id, $laptop], $revoked['destroyed']);
        $this->assertSame($empty, $revoked['newState']);

        $this->assertSame('cannotCalculateChanges', $this->securityCallError($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => 'never-given']));
        $this->assertSame('stateMismatch', $this->securityCallError($token, 'AppPassword/set', ['accountId' => 'bob', 'ifInState' => $set['newState'], 'destroy' => [$id]]));
    }

    public function test_changes_honours_max_changes_through_an_intermediate_state(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $empty = $this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state'];
        foreach (['A', 'B', 'C'] as $name) {
            $this->createAppPassword('bob', $name);
        }

        $seen = [];
        $since = $empty;
        $pages = 0;
        do {
            $page = $this->securityCall($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => $since, 'maxChanges' => 2]);
            $this->assertLessThanOrEqual(2, count($page['created']) + count($page['updated']) + count($page['destroyed']));
            $seen = [...$seen, ...$page['created']];
            $since = $page['newState'];
            $pages++;
        } while ($page['hasMoreChanges'] && $pages < 5);

        $this->assertSame(2, $pages);
        $this->assertEqualsCanonicalizing(array_column($this->securityList($token, 'AppPassword'), 'id'), $seen);
        $this->assertSame($this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state'], $since);
        $this->assertSame('invalidArguments', $this->securityCallError($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => $empty, 'maxChanges' => 0]));
    }

    public function test_a_destroy_list_that_is_not_ids_is_refused(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $this->createAppPassword('bob', 'Phone');

        foreach ([[''], [7], [null]] as $destroy) {
            $this->assertSame('invalidArguments', $this->securityCallError($token, 'AppPassword/set', ['accountId' => 'bob', 'destroy' => $destroy]));
        }
        $this->assertCount(1, $this->securityList($token, 'AppPassword'));
    }

    public function test_query_pages_with_position_limit_and_total(): void
    {
        foreach (['A', 'B', 'C'] as $name) {
            $this->createAppPassword('bob', $name);
        }
        $token = $this->issueBearerTokenFor('bob');
        $ids = array_column($this->securityList($token, 'AppPassword'), 'id');

        $page = $this->securityCall($token, 'AppPassword/query', ['accountId' => 'bob', 'position' => 1, 'limit' => 1]);
        $this->assertSame([$ids[1]], $page['ids']);
        $this->assertSame(3, $page['total']);
        $this->assertFalse($page['canCalculateChanges']);
        $this->assertSame('unsupportedSort', $this->securityCallError($token, 'AppPassword/query', ['accountId' => 'bob', 'sort' => [['property' => 'name']]]));
        $this->assertSame('unsupportedFilter', $this->securityCallError($token, 'AppPassword/query', ['accountId' => 'bob', 'filter' => ['name' => 'A']]));
        $this->assertSame('cannotCalculateChanges', $this->securityCallError($token, 'AppPassword/queryChanges', ['accountId' => 'bob', 'sinceQueryState' => $page['queryState']]));
    }

    public function test_the_jmap_endpoint_needs_a_signed_in_account(): void
    {
        $this->postJson('/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core', 'urn:wgw:jmap:account-security'],
            'methodCalls' => [['AppPassword/get', ['accountId' => 'bob'], 'a']],
        ])->assertUnauthorized();
    }

    // ---- DAV and Meet Basic -------------------------------------------------

    public function test_dav_basic_accepts_an_app_password_and_still_the_account_password(): void
    {
        $plain = $this->createAppPassword('bob');

        $this->dav('bob', $plain)->assertStatus(207);
        $this->dav('bob', implode(' ', str_split($plain, 4)))->assertStatus(207);
        $this->dav('bob', 'secret')->assertStatus(207);
        $this->dav('bob', strtoupper($plain))->assertStatus(401);
    }

    public function test_dav_basic_refuses_an_app_password_of_another_user(): void
    {
        $carolPassword = $this->createAppPassword('carol');

        $this->dav('bob', $carolPassword)->assertStatus(401);
        $this->dav('carol', $carolPassword)->assertStatus(207);
    }

    public function test_dav_basic_refuses_the_app_password_of_a_disabled_user(): void
    {
        $plain = $this->createAppPassword('bob');
        User::query()->where('username', 'bob')->update(['enabled' => false]);

        $this->dav('bob', $plain)->assertStatus(401);
    }

    public function test_meet_basic_accepts_an_app_password_and_still_the_account_password(): void
    {
        $plain = $this->createAppPassword('bob');
        $carolPassword = $this->createAppPassword('carol');

        $this->assertSame('bob', $this->meet('bob', $plain));
        $this->assertSame('bob', $this->meet('bob', implode(' ', str_split($plain, 4))));
        $this->assertSame('bob', $this->meet('bob', 'secret'));
        $this->assertNull($this->meet('bob', $carolPassword));

        AppPassword::query()->where('username', 'bob')->update(['revoked_at' => Carbon::now()]);
        $this->assertNull($this->meet('bob', $plain));
    }

    public function test_app_password_is_not_remembered(): void
    {
        $this->rememberIn(Cache::store('array'));
        $plain = $this->createAppPassword('bob');

        $this->dav('bob', $plain)->assertStatus(207);
        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame([], $this->rememberedIn);

        // The account password is still remembered as before, in the memory store only.
        $this->dav('bob', 'secret')->assertStatus(207);
        $this->assertSame(['array'], $this->rememberedIn);
    }

    public function test_failed_app_password_shaped_dav_attempts_count_on_the_protocol_limiter(): void
    {
        $plain = $this->createAppPassword('bob');
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->dav('bob', str_repeat('q', 16))->assertStatus(401);
        }

        // Locked: the account password and wrong app passwords wait, and the
        // answer says how long. A valid app password still gets in (#2273).
        $locked = $this->dav('bob', 'secret');
        $locked->assertStatus(429);
        $this->assertGreaterThan(0, (int) $locked->headers->get('Retry-After'));
        $this->dav('bob', str_repeat('q', 16))->assertStatus(429);
        $this->dav('bob', $plain)->assertStatus(207);
        $this->dav('carol', 'secret')->assertStatus(207);
    }

    public function test_a_valid_app_password_signs_in_on_dav_while_the_account_password_is_throttled(): void
    {
        $plain = $this->createAppPassword('bob');
        $revoked = $this->createAppPassword('bob', 'Old phone');
        AppPassword::query()->where('name', 'Old phone')->update(['revoked_at' => Carbon::now()]);
        $carols = $this->createAppPassword('carol');

        // An old client keeps sending a wrong account password from this address.
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->dav('bob', 'old-password')->assertStatus(401);
        }

        $this->dav('bob', 'secret')->assertStatus(429);
        $this->dav('bob', $revoked)->assertStatus(429);
        $this->dav('bob', $carols)->assertStatus(429);
        $this->dav('bob', $plain)->assertStatus(207);
        $this->dav('bob', implode(' ', str_split($plain, 4)))->assertStatus(207);
        // That success neither resets nor counts: still throttled for the rest.
        $this->dav('bob', 'secret')->assertStatus(429);
        // A disabled user's valid app password does not get through either.
        User::query()->where('username', 'bob')->update(['enabled' => false]);
        $this->dav('bob', $plain)->assertStatus(429);
    }

    public function test_refused_attempts_while_throttled_do_not_fill_the_wider_limits(): void
    {
        $plain = $this->createAppPassword('bob');

        // One address keeps retrying a wrong account password on DAV, then on Meet.
        for ($attempt = 1; $attempt <= 60; $attempt++) {
            $this->dav('bob', 'old-password')->assertStatus($attempt <= LoginRateLimiter::PROTOCOL_USER_IP_LIMIT ? 401 : 429);
        }
        for ($attempt = 1; $attempt <= 60; $attempt++) {
            try {
                $this->meet('bob', 'old-password');
                $this->fail('Throttled Meet Basic accepted a wrong account password.');
            } catch (ApiHttpException $locked) {
                $this->assertSame(429, $locked->getStatusCode());
            }
        }

        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', $plain));
        $this->dav('bob', 'old-password')->assertStatus(429);
        // The refusals added no hits: other addresses and users are not locked out.
        $this->dav('bob', 'secret', ['REMOTE_ADDR' => '192.0.2.50'])->assertStatus(207);
        $this->dav('carol', 'secret')->assertStatus(207);
    }

    public function test_a_valid_app_password_signs_in_from_any_address_while_the_user_wide_limit_is_reached(): void
    {
        $plain = $this->createAppPassword('bob');

        // Failures spread over many addresses reach the per-user limit.
        for ($attempt = 0; $attempt < LoginRateLimiter::USER_LIMIT; $attempt++) {
            $this->dav('bob', 'old-password', ['REMOTE_ADDR' => '198.51.100.'.(1 + intdiv($attempt, 5))])->assertStatus(401);
        }

        $this->dav('bob', 'secret', ['REMOTE_ADDR' => '192.0.2.50'])->assertStatus(429);
        $this->dav('bob', $plain, ['REMOTE_ADDR' => '192.0.2.50'])->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', $plain));
    }

    public function test_a_valid_app_password_signs_in_on_meet_while_throttled(): void
    {
        $plain = $this->createAppPassword('bob');
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->assertNull($this->meet('bob', 'old-password'));
        }

        $this->assertSame('bob', $this->meet('bob', $plain));
        foreach (['secret', str_repeat('q', 16)] as $refused) {
            try {
                $this->meet('bob', $refused);
                $this->fail('Throttled Meet Basic accepted something other than a valid app password.');
            } catch (ApiHttpException $locked) {
                $this->assertSame(429, $locked->getStatusCode());
                $this->assertGreaterThan(0, (int) ($locked->getHeaders()['Retry-After'] ?? 0));
            }
        }
    }

    public function test_failed_app_password_shaped_meet_attempts_count_on_the_protocol_limiter(): void
    {
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->assertNull($this->meet('bob', str_repeat('q', 16)));
        }

        try {
            $this->meet('bob', 'secret');
            $this->fail('The eleventh Meet Basic attempt was not throttled.');
        } catch (ApiHttpException $locked) {
            $this->assertSame(429, $locked->getStatusCode());
            $this->assertSame('throttled', $locked->errorCode());
            $this->assertGreaterThan(0, (int) ($locked->getHeaders()['Retry-After'] ?? 0));
        }
        // DAV and Meet Basic share the protocol keys.
        $this->dav('bob', 'secret')->assertStatus(429);
    }

    public function test_last_used_is_written_at_most_once_per_five_minutes(): void
    {
        $plain = $this->createAppPassword('bob');
        $start = Carbon::parse('2026-11-19 10:00:00');
        Carbon::setTestNow($start);

        $this->dav('bob', $plain, ['HTTP_USER_AGENT' => 'DAVx5/4.4'])->assertStatus(207);
        $this->dav('bob', 'secret')->assertStatus(207);
        Carbon::setTestNow($start->copy()->addSeconds(200));
        $this->dav('bob', $plain, ['HTTP_USER_AGENT' => 'Other/1.0'])->assertStatus(207);
        $this->dav('bob', 'secret')->assertStatus(207);

        $row = AppPassword::query()->sole();
        $this->assertSame($start->toIso8601String(), $row->last_used_at?->toIso8601String());
        $this->assertSame('DAVx5/4.4', $row->last_used_client);
        $this->assertSame($start->toIso8601String(), $this->accountPasswordUsedAt('bob'));

        Carbon::setTestNow($start->copy()->addSeconds(301));
        $this->assertSame('bob', $this->meet('bob', $plain, str_repeat('u', 200)));
        $this->assertSame('bob', $this->meet('bob', 'secret'));

        $row->refresh();
        $this->assertSame($start->copy()->addSeconds(301)->toIso8601String(), $row->last_used_at?->toIso8601String());
        $this->assertSame(str_repeat('u', 120), $row->last_used_client);
        $this->assertSame($start->copy()->addSeconds(301)->toIso8601String(), $this->accountPasswordUsedAt('bob'));
        Carbon::setTestNow();
    }

    public function test_an_app_password_sign_in_does_not_count_as_account_password_use(): void
    {
        $plain = $this->createAppPassword('bob');

        $this->dav('bob', $plain)->assertStatus(207);
        $this->assertSame('bob', $this->meet('bob', $plain));

        $this->assertNull($this->accountPasswordUsedAt('bob'));
    }

    // ---- Routes that never take an app password -----------------------------

    public function test_an_app_password_does_not_sign_in_on_the_web(): void
    {
        $plain = $this->createAppPassword('bob');

        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => $plain])
            ->assertUnauthorized()
            ->assertCookieMissing('wgw_refresh');
    }

    public function test_an_app_password_does_not_start_an_assistant_session(): void
    {
        $this->enableMcp();
        $plain = $this->createAppPassword('bob');

        $intent = app(ConsentIntent::class)->issue('_login', 'session');

        $this->postJson('/oauth/session', ['username' => 'bob', 'password' => $plain, 'intent' => $intent])
            ->assertUnauthorized();
        $this->assertGuest('web');
    }

    public function test_deleting_a_user_removes_their_app_passwords(): void
    {
        $plain = $this->createAppPassword('carol');

        app(AdminUserProvisionerService::class)->delete('carol');
        $this->seedWgwUser('carol', displayName: 'Carol again');

        $this->assertSame(0, AppPassword::query()->where('username', 'carol')->count());
        $this->dav('carol', $plain)->assertStatus(401);
    }

    // ---- Helpers -----------------------------------------------------------

    private function createAppPassword(string $username, string $name = 'Phone'): string
    {
        return app(AppPasswordService::class)->create($username, $name)['password'];
    }

    private function accountPasswordUsedAt(string $username): ?string
    {
        $value = User::query()->where('username', $username)->value('dav_password_used_at');

        return $value === null ? null : Carbon::parse((string) $value)->toIso8601String();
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

    /**
     * @param  array<string, string>  $server
     */
    private function dav(string $username, string $password, array $server = []): TestResponse
    {
        return $this->call('PROPFIND', '/files', [], [], [], array_merge([
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            'HTTP_DEPTH' => '0',
            'REMOTE_ADDR' => '203.0.113.9',
        ], $server));
    }

    /**
     * The Meet Basic branch, called the way Meet, RTC and presence routes call it.
     */
    private function meet(string $username, string $password, ?string $userAgent = null): ?string
    {
        $server = ['REMOTE_ADDR' => '203.0.113.9', 'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password)];
        if ($userAgent !== null) {
            $server['HTTP_USER_AGENT'] = $userAgent;
        }

        return app(MeetRequestAuth::class)->tryAuthenticatedUsername(
            Request::create('/api/v1/rooms/x/configuration', 'GET', server: $server),
            'SabreDAV',
        );
    }
}
