<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Models\Principal;
use App\Models\User;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Auth\SabreCredentialValidator;
use App\Services\Federation\Host\FederatedUsername;
use App\Services\Installer\WgwInstallEnv;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T12: a federated identity never takes over, or becomes reachable as, a local account.
 */
final class FederatedIdentityNamespaceTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;
    use FederationHostFixtures;
    use GuestTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->setUpFederationHost();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_federated_row_has_no_local_password_path(): void
    {
        $identity = $this->federatedPerson($this->approvedPartner());
        $name = $identity->username;
        $this->assertTrue($this->federatedUser($identity)->isFederated());

        // Whatever the digest holds, no password verifies for the row.
        foreach (['', 'secret', 'anything-at-all', $name] as $password) {
            $this->assertFalse(app(SabreCredentialValidator::class)->validate($name, $password, 'SabreDAV'), 'validator');
        }
        User::query()->where('username', $name)->update(['digest' => password_hash('guess', PASSWORD_DEFAULT)]);
        $this->assertFalse(app(SabreCredentialValidator::class)->validate($name, 'guess', 'SabreDAV'), 'even with a real hash stored');

        // The typed username, in any case, is "no such user".
        $resolver = app(LoginIdentifierResolver::class);
        $this->assertNull($resolver->resolveUser($name));
        $this->assertNull($resolver->resolveUser(strtoupper($name)));
        $this->assertNull($resolver->resolveUsername($name));

        // The sign-in endpoint answers like a wrong password.
        $this->postJson('/api/v1/auth/token', ['username' => $name, 'password' => 'guess'])
            ->assertUnauthorized()
            ->assertJson(['detail' => 'Invalid credentials.']);
        // So does password recovery: it does not even find the account.
        $this->assertNull($resolver->resolveUser('anna@home.example'));

        // An invited guest (Epic #2840) has no password path either.
        $guest = $this->seedGuest('gina@outside.example')->username;
        User::query()->where('username', $guest)->update(['digest' => password_hash('guess', PASSWORD_DEFAULT)]);
        $this->assertFalse(app(SabreCredentialValidator::class)->validate($guest, 'guess', 'SabreDAV'), 'guest');
        $this->assertNull($resolver->resolveUser($guest));
        $this->assertNull($resolver->resolveUser('gina@outside.example'));
        $this->postJson('/api/v1/auth/token', ['username' => $guest, 'password' => 'guess'])->assertUnauthorized();
    }

    public function test_principal_email_stays_null(): void
    {
        $identity = $this->federatedPerson($this->approvedPartner());

        $principal = Principal::forUsername($identity->username);
        $this->assertNotNull($principal);
        $this->assertNull($principal->email);
        $this->assertSame('Anna from Home', $principal->displayname);
    }

    public function test_a_federated_identity_does_not_occupy_a_local_email_slot(): void
    {
        $this->federatedPerson($this->approvedPartner());

        // Every email a local account could want is still free, including the default.
        $this->seedWgwUser('dave', email: 'anna@home.example');
        $this->assertSame('anna@home.example', Principal::forUsername('dave')?->email);
        $this->assertSame(0, Principal::query()->whereIn('uri', Principal::query()->pluck('uri'))->whereNotNull('email')->where('uri', 'like', 'principals/fed-%')->count());
    }

    public function test_a_guest_identity_does_not_occupy_a_local_email_slot(): void
    {
        $guest = $this->seedGuest('erin@outside.example');

        $this->assertNull(Principal::forUsername($guest->username)?->email);
        $this->seedWgwUser('erin', email: 'erin@outside.example');
        $this->assertSame('erin@outside.example', Principal::forUsername('erin')?->email);
    }

    public function test_federated_username_has_the_reserved_shape(): void
    {
        $name = $this->federatedPerson($this->approvedPartner())->username;

        $this->assertMatchesRegularExpression('/^fed-[a-z2-7]{16}$/', $name);
        $this->assertMatchesRegularExpression('/^[a-z0-9][a-z0-9_-]{1,62}$/', $name);
    }

    public function test_admin_creation_refuses_the_fed_prefix(): void
    {
        $token = $this->adminBearerToken();

        foreach (['fed-abc', 'FED-abc', 'fed-aaaaaaaaaaaaaaaa'] as $username) {
            $set = $this->adminCreateUser($token, 'alice', [
                'username' => $username,
                'password' => 'a-long-enough-password',
                'displayName' => 'X',
            ]);
            $this->assertSame('invalidProperties', $this->adminSetError($set)['type']);
        }
        $this->assertFalse(User::query()->where('username', 'like', 'fed-%')->exists());

        // The service refuses it too, whoever calls it.
        $this->expectException(\InvalidArgumentException::class);
        app(AdminUserProvisionerService::class)->create('fed-abc', 'a-long-enough-password', 'X', null, [], false);
    }

    public function test_a_name_that_only_contains_fed_is_still_allowed(): void
    {
        $this->assertAdminSetOk($this->adminCreateUser($this->adminBearerToken(), 'alice', [
            'username' => 'a-fed-user',
            'password' => 'a-long-enough-password',
            'displayName' => 'Fed',
        ]));
    }

    public function test_install_env_refuses_the_fed_prefix(): void
    {
        $reflection = new \ReflectionClass(WgwInstallEnv::class);
        $source = (string) file_get_contents((string) $reflection->getFileName());
        $this->assertStringContainsString('ReservedUsername::isReserved($username)', $source);
        $this->assertTrue(FederatedUsername::isReserved('fed-xyz'));
    }

    public function test_admin_cannot_give_a_federated_person_a_password_email_or_admin_role(): void
    {
        $name = $this->federatedPerson($this->approvedPartner())->username;
        $token = $this->adminBearerToken();

        foreach ([['password' => 'a-long-enough-password'], ['email' => 'anna@example.test'], ['isAdmin' => true]] as $change) {
            $set = $this->adminUpdateUser($token, 'alice', $name, $change);
            $this->assertSame('invalidProperties', $this->adminSetError($set)['type']);
        }
        $this->assertFalse(User::query()->where('username', $name)->firstOrFail()->is_admin);
        $this->assertNull(Principal::forUsername($name)?->email);

        // Renaming the display name and disabling are still the admin's.
        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', $name, ['displayName' => 'Anna H.']));
    }
}
