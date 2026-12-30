<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\Principal;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk A: an email address belongs to one local account. */
final class AdminUsersEmailUniqueTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    /**
     * @return array<string, mixed>
     */
    private function newUser(string $username, ?string $email): array
    {
        return [
            'username' => $username,
            'password' => 'dave-secret',
            'displayName' => ucfirst($username),
            'email' => $email,
            'groups' => [],
        ];
    }

    public function test_create_rejects_an_address_in_use(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', $this->newUser('dave', 'bob@example.test'))
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request')
            ->assertJsonPath('detail', 'That email address is already in use by another account.');

        $this->assertNull(Principal::forUsername('dave'));
    }

    public function test_create_rejects_a_case_variant_of_an_address_in_use(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', $this->newUser('dave', '  BOB@Example.Test '))
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_create_stores_the_address_normalized(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', $this->newUser('dave', ' Dave@Example.TEST '))
            ->assertNoContent();

        $this->assertSame('dave@example.test', Principal::forUsername('dave')?->email);
    }

    public function test_create_with_empty_email_gets_the_localhost_default(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', $this->newUser('dave', ''))
            ->assertNoContent();

        $this->assertSame('dave@localhost', Principal::forUsername('dave')?->email);
    }

    public function test_localhost_default_is_skipped_when_the_address_is_taken(): void
    {
        $token = $this->adminBearerToken();
        // Someone claims the default address of a future account.
        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/bob', ['email' => 'dave@localhost'])
            ->assertNoContent();

        $this->withBearer($token)
            ->postJson('/api/v1/admin/users', $this->newUser('dave', ''))
            ->assertNoContent();

        $this->assertNull(Principal::forUsername('dave')?->email);
        $this->assertSame('dave@localhost', Principal::forUsername('bob')?->email);
    }

    public function test_update_rejects_an_address_in_use(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->patchJson('/api/v1/admin/users/bob', ['email' => 'Alice@example.test'])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request')
            ->assertJsonPath('detail', 'That email address is already in use by another account.');

        $this->assertSame('bob@example.test', Principal::forUsername('bob')?->email);
    }

    public function test_update_keeping_or_recasing_own_address_is_allowed_and_normalizes(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->patchJson('/api/v1/admin/users/bob', ['email' => ' BOB@example.test '])
            ->assertNoContent();

        $this->assertSame('bob@example.test', Principal::forUsername('bob')?->email);
    }

    public function test_update_to_empty_email_clears_it_to_null_and_frees_the_address(): void
    {
        $token = $this->adminBearerToken();
        $this->withBearer($token)->patchJson('/api/v1/admin/users/bob', ['email' => '  '])->assertNoContent();

        $this->assertNull(Principal::forUsername('bob')?->email);

        $this->withBearer($token)->patchJson('/api/v1/admin/users/alice', ['email' => 'bob@example.test'])->assertNoContent();
        $this->assertSame('bob@example.test', Principal::forUsername('alice')?->email);
    }

    public function test_two_accounts_may_both_have_no_email(): void
    {
        $token = $this->adminBearerToken();
        $this->withBearer($token)->patchJson('/api/v1/admin/users/bob', ['email' => ''])->assertNoContent();
        $this->withBearer($token)->patchJson('/api/v1/admin/users/alice', ['email' => ''])->assertNoContent();

        $this->assertNull(Principal::forUsername('bob')?->email);
        $this->assertNull(Principal::forUsername('alice')?->email);
    }
}
