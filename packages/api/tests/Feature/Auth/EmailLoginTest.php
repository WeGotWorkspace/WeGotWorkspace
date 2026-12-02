<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Models\User;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Mcp\ConsentIntent;
use App\Services\Meet\MeetRequestAuth;
use Illuminate\Http\Request;
use Tests\Support\ConfiguresMcp;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk B: every password path accepts the account's email as well as its username. */
final class EmailLoginTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use SettingsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpSettingsFixtures();
        $this->enableMcp();
        $this->configureWgwJwtKeys();
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->setAppSetting('auth_realm', 'SabreDAV');
    }

    protected function tearDown(): void
    {
        $this->tearDownSettingsFixtures();
        parent::tearDown();
    }

    public function test_resolver_maps_username_and_email_to_the_username(): void
    {
        $resolver = app(LoginIdentifierResolver::class);

        $this->assertSame('alice', $resolver->resolveUsername('alice'));
        $this->assertSame('alice', $resolver->resolveUsername('  ALICE '));
        $this->assertSame('alice', $resolver->resolveUsername('Alice@Example.TEST'));
        $this->assertNull($resolver->resolveUsername('nobody@example.test'));
        $this->assertNull($resolver->resolveUsername('nobody'));
        $this->assertNull($resolver->resolveUsername(''));
    }

    public function test_an_email_never_matches_a_username_lookup(): void
    {
        // An identifier with "@" is an email lookup only, so a group principal
        // or a user never answers to it by name.
        $this->assertNull(app(LoginIdentifierResolver::class)->resolveUsername('@example.test'));
    }

    public function test_token_sign_in_by_username_and_by_email(): void
    {
        $this->postJson('/api/v1/auth/token', ['username' => 'alice', 'password' => 'secret'])
            ->assertOk()
            ->assertJsonPath('username', 'alice');
        $this->postJson('/api/v1/auth/token', ['username' => 'Alice@Example.test', 'password' => 'secret'])
            ->assertOk()
            ->assertJsonPath('username', 'alice');
    }

    public function test_token_sign_in_accepts_a_254_character_identifier(): void
    {
        $limit = str_repeat('a', 241).'@example.test';
        $this->assertSame(254, strlen($limit));
        $this->postJson('/api/v1/auth/token', ['username' => $limit.'x', 'password' => 'x'])
            ->assertStatus(422);
        $this->postJson('/api/v1/auth/token', ['username' => $limit, 'password' => 'x'])
            ->assertStatus(401);
    }

    public function test_wrong_password_unknown_email_and_disabled_user_fail_the_same_way(): void
    {
        User::query()->where('username', 'bob')->update(['enabled' => false]);

        $wrong = $this->postJson('/api/v1/auth/token', ['username' => 'alice@example.test', 'password' => 'nope']);
        $unknown = $this->postJson('/api/v1/auth/token', ['username' => 'ghost@example.test', 'password' => 'secret']);
        $disabled = $this->postJson('/api/v1/auth/token', ['username' => 'bob@example.test', 'password' => 'secret']);

        foreach ([$wrong, $unknown, $disabled] as $response) {
            $response->assertStatus(401)->assertExactJson($wrong->json());
        }
    }

    public function test_mcp_oauth_sign_in_by_email(): void
    {
        $this->postJson('/oauth/session', [
            'username' => 'alice@example.test',
            'password' => 'secret',
            'intent' => app(ConsentIntent::class)->issue('_login', 'session'),
        ])->assertSuccessful();
        $this->assertAuthenticatedAs(User::query()->where('username', 'alice')->firstOrFail(), 'web');
    }

    public function test_mcp_oauth_unknown_email_is_not_recognized(): void
    {
        $this->postJson('/oauth/session', [
            'username' => 'ghost@example.test',
            'password' => 'secret',
            'intent' => app(ConsentIntent::class)->issue('_login', 'session'),
        ])->assertUnauthorized()
            ->assertJsonPath('error', 'Those credentials were not recognized.');
        $this->assertGuest('web');
    }

    public function test_meet_basic_auth_by_email_returns_the_username(): void
    {
        $this->assertSame('alice', $this->meet('alice@example.test', 'secret'));
        $this->assertSame('alice', $this->meet('alice', 'secret'));
        $this->assertNull($this->meet('alice@example.test', 'wrong'));
        $this->assertNull($this->meet('ghost@example.test', 'secret'));
    }

    private function meet(string $identifier, string $password): ?string
    {
        return app(MeetRequestAuth::class)->tryAuthenticatedUsername(
            Request::create('/api/v1/rooms/x/configuration', 'GET', server: [
                'REMOTE_ADDR' => '203.0.113.9',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($identifier.':'.$password),
            ]),
            'SabreDAV',
        );
    }
}
