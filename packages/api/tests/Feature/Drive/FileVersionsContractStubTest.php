<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwRoleFixtures;

/**
 * Epic #2399 chunk 0: the version history routes exist with the contract's
 * paths and answer 501 `not_implemented` until chunk A2 replaces the stubs.
 * A2 replaces this test with the real feature tests.
 */
final class FileVersionsContractStubTest extends WgwDatabaseTestCase
{
    use WgwRoleFixtures;

    private const VERSION_ID = '01JDV0A0000000000000000007';

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureRoleMatrix();
    }

    /**
     * @return iterable<string, array{0: string, 1: string}>
     */
    public static function routes(): iterable
    {
        yield 'list' => ['GET', '/api/v1/files/versions?nodeId=fn-'.str_repeat('0', 32)];
        yield 'name' => ['POST', '/api/v1/files/versions'];
        yield 'checkpoints' => ['POST', '/api/v1/files/versions/checkpoints'];
        yield 'rename' => ['PATCH', '/api/v1/files/versions/'.self::VERSION_ID];
        yield 'content' => ['GET', '/api/v1/files/versions/'.self::VERSION_ID.'/content'];
        yield 'restore' => ['POST', '/api/v1/files/versions/'.self::VERSION_ID.'/restore'];
    }

    #[DataProvider('routes')]
    public function test_route_is_a_501_stub_for_a_signed_in_user(string $method, string $uri): void
    {
        $this->withHeaders($this->bearerHeaders($this->userBearerToken()))
            ->json($method, $uri, [])
            ->assertStatus(501)
            ->assertJson(['code' => 'not_implemented']);
    }

    #[DataProvider('routes')]
    public function test_route_requires_sign_in(string $method, string $uri): void
    {
        $this->json($method, $uri, [])->assertUnauthorized();
    }

    public function test_a_malformed_version_id_does_not_reach_the_controller(): void
    {
        $this->withHeaders($this->bearerHeaders($this->userBearerToken()))
            ->getJson('/api/v1/files/versions/not-a-ulid/content')
            ->assertNotFound();
    }
}
