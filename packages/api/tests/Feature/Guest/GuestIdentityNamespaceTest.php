<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Dav\Auth\UiAuthSecret;
use App\Exceptions\ApiHttpException;
use App\Models\ApiRefreshToken;
use App\Models\GuestIdentity;
use App\Models\Principal;
use App\Models\User;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Auth\SabreCredentialValidator;
use App\Services\Auth\UiSessionService;
use App\Services\Guest\GuestIdentities;
use App\Services\Identity\ReservedUsername;
use App\Services\Installer\InstallerWizardService;
use App\Services\Installer\WgwInstallEnv;
use App\Support\WgwInstallConfig;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * Epic #2840 chunk A: an invited guest is a `gst-` user with no password, no DAV, no app
 * passwords, no home collections and no local email slot.
 */
final class GuestIdentityNamespaceTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;
    use GuestTestFixtures;

    private string $dataDir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->setAppSetting('auth_realm', 'SabreDAV');

        $installRoot = sys_get_temp_dir().'/wgw-guest-identity-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $this->dataDir = $installRoot.'/wgw-content';
        mkdir($this->dataDir.'/files/users', 0775, true);
        mkdir($this->dataDir.'/files/groups', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $this->dataDir);
        WgwInstallFixture::markInstalled($installRoot, $this->dataDir, 'installer');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $this->dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        // After the install fixture, which swaps the database connection the users live on.
        $this->setUpAdminFixtures();
        WgwTestDisks::refresh($this->dataDir);
        unset($_COOKIE['sabre_ui_auth']);
    }

    protected function tearDown(): void
    {
        unset($_COOKIE['sabre_ui_auth']);
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_guest_username_has_the_reserved_shape_and_origin(): void
    {
        $guest = $this->seedGuest();
        $user = User::query()->where('username', $guest->username)->firstOrFail();

        $this->assertMatchesRegularExpression('/^gst-[a-z2-7]{16}$/', $guest->username);
        $this->assertMatchesRegularExpression('/^[a-z0-9][a-z0-9_-]{1,62}$/', $guest->username);
        $this->assertTrue($user->isGuest());
        $this->assertFalse($user->hasLocalCredentials());
        $this->assertFalse($user->is_admin);
        $this->assertSame('', $user->digest);
        $this->assertSame('Gina Outside', Principal::forUsername($guest->username)?->displayname);
    }

    public function test_guest_row_has_no_local_password_path(): void
    {
        $name = $this->seedGuest()->username;
        $validator = app(SabreCredentialValidator::class);

        foreach (['', 'secret', 'anything-at-all', $name] as $password) {
            $this->assertFalse($validator->validate($name, $password, 'SabreDAV'), 'validator');
        }
        User::query()->where('username', $name)->update(['digest' => password_hash('guess', PASSWORD_DEFAULT)]);
        $this->assertFalse($validator->validate($name, 'guess', 'SabreDAV'), 'even with a real hash stored');

        $resolver = app(LoginIdentifierResolver::class);
        $this->assertNull($resolver->resolveUser($name));
        $this->assertNull($resolver->resolveUser(strtoupper($name)));
        $this->assertNull($resolver->resolveUser('gina@outside.example'));

        $this->postJson('/api/v1/auth/token', ['username' => $name, 'password' => 'guess'])
            ->assertUnauthorized()
            ->assertJson(['detail' => 'Invalid credentials.']);
        $this->postJson('/api/v1/auth/token', ['username' => 'gina@outside.example', 'password' => 'guess'])
            ->assertUnauthorized();
    }

    public function test_dav_refuses_a_guest_with_basic_and_with_a_ui_cookie(): void
    {
        $name = $this->seedGuest()->username;
        mkdir($this->dataDir.'/files/users/'.$name, 0775, true);
        User::query()->where('username', $name)->update(['digest' => password_hash('guess', PASSWORD_DEFAULT)]);

        $this->call('PROPFIND', '/files', [], [], [], [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($name.':guess'),
            'HTTP_DEPTH' => '0',
            'REMOTE_ADDR' => '203.0.113.9',
        ])->assertStatus(401);

        // The server never builds one, so forge a correctly signed cookie for the guest.
        $this->propfindWithCookie($this->forgedUiCookie($name))->assertStatus(401);

        // Control: the same forged shape works for a local user.
        @mkdir($this->dataDir.'/files/users/bob', 0775, true);
        $this->propfindWithCookie($this->forgedUiCookie('bob'))->assertStatus(207);
    }

    public function test_the_ui_cookie_is_never_built_for_a_guest(): void
    {
        $name = $this->seedGuest()->username;

        $this->expectException(\RuntimeException::class);
        $this->app->make(UiSessionService::class)->buildCookie($name, 'SabreDAV', '/');
    }

    public function test_a_guest_cannot_create_an_app_password(): void
    {
        $name = $this->seedGuest()->username;

        try {
            $this->app->make(AppPasswordService::class)->create($name, 'Phone');
            $this->fail('An app password was created for a guest.');
        } catch (ApiHttpException $e) {
            $this->assertSame(403, $e->getStatusCode());
        }
        $this->assertSame(0, DB::connection('wgw')->table('app_passwords')->where('username', $name)->count());
    }

    public function test_a_guest_does_not_occupy_a_local_email_slot(): void
    {
        $guest = $this->seedGuest('anna@home.example');

        $this->assertNull(Principal::forUsername($guest->username)?->email);
        $this->seedWgwUser('dave', email: 'anna@home.example');
        $this->assertSame('anna@home.example', Principal::forUsername('dave')?->email);
        $this->assertSame(0, Principal::query()->where('uri', 'like', 'principals/gst-%')->whereNotNull('email')->count());
    }

    public function test_an_address_of_a_local_account_still_gets_its_own_guest(): void
    {
        $this->seedWgwUser('dave', email: 'dave@example.test');

        $guest = $this->seedGuest('Dave@Example.test');

        $this->assertNotSame('dave', $guest->username);
        $this->assertSame('dave@example.test', $guest->email_normalized);
        $this->assertSame('dave@example.test', Principal::forUsername('dave')?->email);
    }

    public function test_two_invitations_to_one_address_make_one_guest(): void
    {
        $first = $this->seedGuest('gina@outside.example', 'Gina', 'alice');
        $second = $this->seedGuest('  GINA@Outside.example ', 'Someone else', 'bob');

        $this->assertSame($first->username, $second->username);
        $this->assertSame(1, GuestIdentity::query()->count());
        $this->assertSame('Gina', $second->display_name);
    }

    public function test_display_names_are_plain_and_at_most_64_characters(): void
    {
        $guest = $this->seedGuest('long@outside.example', "Name\twith\x01control ".str_repeat('é', 100));

        $this->assertLessThanOrEqual(64, mb_strlen($guest->display_name));
        $this->assertStringNotContainsString("\t", $guest->display_name);
        $this->assertSame('empty@outside.example', $this->seedGuest('empty@outside.example', '   ')->display_name);
    }

    public function test_an_invalid_address_is_refused(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $this->seedGuest('not-an-address');
    }

    public function test_creating_a_guest_provisions_no_home_collections(): void
    {
        $name = $this->seedGuest()->username;
        $uri = 'principals/'.$name;

        $this->assertSame(0, DB::connection('wgw')->table('calendarinstances')->where('principaluri', $uri)->count());
        $this->assertSame(0, DB::connection('wgw')->table('addressbooks')->where('principaluri', $uri)->count());
        $this->assertFalse(Principal::query()->where('uri', $uri.'/calendar-proxy-read')->exists());
        $this->assertDirectoryDoesNotExist($this->dataDir.'/files/users/'.$name);
    }

    public function test_every_username_check_refuses_the_gst_prefix(): void
    {
        $token = $this->adminBearerToken();
        foreach (['gst-abc', 'GST-abc', ' gst-aaaaaaaaaaaaaaaa'] as $username) {
            $set = $this->adminCreateUser($token, 'alice', [
                'username' => $username,
                'password' => 'a-long-enough-password',
                'displayName' => 'X',
            ]);
            $this->assertSame('invalidProperties', $this->adminSetError($set)['type'] ?? null, $username);
        }
        $this->assertFalse(User::query()->where('username', 'like', 'gst-%')->exists());
        $this->assertTrue(ReservedUsername::isReserved('fed-x'));
        $this->assertTrue(ReservedUsername::isReserved('Gst-x'));
        $this->assertFalse(ReservedUsername::isReserved('a-gst-user'));

        foreach ([WgwInstallEnv::class, InstallerWizardService::class] as $class) {
            $source = (string) file_get_contents((string) (new \ReflectionClass($class))->getFileName());
            $this->assertStringContainsString('ReservedUsername::isReserved($username)', $source, $class);
        }

        $this->expectException(\InvalidArgumentException::class);
        app(AdminUserProvisionerService::class)->create('gst-abc', 'a-long-enough-password', 'X', null, [], false);
    }

    public function test_admin_cannot_give_a_guest_a_password_email_or_admin_role(): void
    {
        $name = $this->seedGuest()->username;
        $token = $this->adminBearerToken();

        foreach ([['password' => 'a-long-enough-password'], ['email' => 'gina@outside.example'], ['isAdmin' => true]] as $change) {
            $set = $this->adminUpdateUser($token, 'alice', $name, $change);
            $this->assertSame('invalidProperties', $this->adminSetError($set)['type'] ?? null, (string) json_encode($change));
        }
        $this->assertFalse(User::query()->where('username', $name)->firstOrFail()->is_admin);
        $this->assertNull(Principal::forUsername($name)?->email);
        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', $name, ['displayName' => 'Gina O.']));
    }

    public function test_blocking_a_guest_revokes_their_sessions(): void
    {
        $guest = $this->seedGuest();
        $bearer = $this->guestBearerToken($guest);
        $this->assertGreaterThan(0, ApiRefreshToken::query()->where('username', $guest->username)->where('revoked', 0)->count());
        $this->withBearer($bearer)->getJson('/api/v1/me')->assertOk();

        $this->app->make(GuestIdentities::class)->block($guest->username);

        $this->assertSame(0, ApiRefreshToken::query()->where('username', $guest->username)->where('revoked', 0)->count());
        $this->withBearer($bearer)->getJson('/api/v1/me')->assertUnauthorized();
        $this->assertSame(GuestIdentity::BLOCKED, $guest->refresh()->state);
    }

    public function test_deleting_a_guest_removes_the_identity(): void
    {
        $name = $this->seedGuest()->username;

        $this->assertAdminSetOk($this->adminDestroyUser($this->adminBearerToken(), 'alice', $name));

        $this->assertFalse(GuestIdentity::query()->where('username', $name)->exists());
        $this->assertNull($this->app->make(GuestIdentities::class)->findByEmail('gina@outside.example'));
    }

    private function forgedUiCookie(string $username): string
    {
        UiAuthSecret::ensure(app(WgwInstallConfig::class));
        $secret = UiAuthSecret::read();
        $this->assertNotNull($secret);
        $user = User::query()->where('username', $username)->firstOrFail();
        $exp = time() + 3600;
        $payload = json_encode([
            'v' => 3, 'u' => $username, 'r' => 'SabreDAV', 'e' => $exp, 'exp' => $exp,
            'ep' => (int) $user->ui_session_epoch, 'uid' => (int) $user->id,
        ], JSON_THROW_ON_ERROR);
        $b64Payload = rtrim(strtr(base64_encode($payload), '+/', '-_'), '=');
        $sig = rtrim(strtr(base64_encode(hash_hmac('sha256', $b64Payload, $secret, true)), '+/', '-_'), '=');

        return $b64Payload.'.'.$sig;
    }

    private function propfindWithCookie(string $cookie): TestResponse
    {
        $_COOKIE['sabre_ui_auth'] = $cookie;
        try {
            return $this->withUnencryptedCookie('sabre_ui_auth', $cookie)
                ->call('PROPFIND', '/files', [], [], [], ['HTTP_DEPTH' => '0', 'HTTP_ACCEPT' => '*/*']);
        } finally {
            unset($_COOKIE['sabre_ui_auth']);
        }
    }
}
