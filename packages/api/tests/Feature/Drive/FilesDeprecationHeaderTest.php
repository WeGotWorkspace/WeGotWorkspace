<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Files answers send one resource as itself: no old `data` copy and no
 * `Deprecation` header (#3138, #3146).
 */
final class FilesDeprecationHeaderTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_resource_answers_and_the_share_delete_carry_no_old_copy(): void
    {
        $token = $this->userBearerToken();

        $create = $this->withBearer($token)->postJson('/api/v1/files/shares', [
            'path' => '/users/bob/shared.md',
            'kind' => 'public',
            'defaultAccess' => 'view',
        ]);
        $create->assertCreated()->assertHeaderMissing('Deprecation')->assertJsonMissingPath('data');

        $this->withBearer($token)->deleteJson('/api/v1/files/shares/'.$create->json('id'))
            ->assertOk()
            ->assertHeaderMissing('Deprecation')
            ->assertExactJson(['deleted' => true]);
    }
}
