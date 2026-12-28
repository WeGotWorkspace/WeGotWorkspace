<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Files answers that still send their old `data` copy say so with a
 * `Deprecation` header (RFC 9745) until #3146 removes the copy (#3138).
 */
final class FilesDeprecationHeaderTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    /** 2026-12-26T00:00:00Z, the day the Files answers dropped their wrapper. */
    private const DEPRECATED_SINCE = '@1798243200';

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

    public function test_resource_answers_and_the_share_delete_send_the_header(): void
    {
        $token = $this->userBearerToken();

        $this->withBearer($token)->getJson('/api/v1/files/context')
            ->assertOk()
            ->assertHeader('Deprecation', self::DEPRECATED_SINCE);

        $create = $this->withBearer($token)->postJson('/api/v1/files/shares', [
            'path' => '/users/bob/shared.md',
            'kind' => 'public',
            'defaultAccess' => 'view',
        ]);
        $create->assertCreated()->assertHeader('Deprecation', self::DEPRECATED_SINCE);

        $this->withBearer($token)->deleteJson('/api/v1/files/shares/'.$create->json('id'))
            ->assertOk()
            ->assertHeader('Deprecation', self::DEPRECATED_SINCE)
            ->assertJsonPath('data', 'Deleted');
    }

    public function test_star_unstar_and_the_starred_list_send_the_header(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');

        $this->withBearer($token)->postJson('/api/v1/files/star?path='.$path)
            ->assertOk()
            ->assertHeader('Deprecation', self::DEPRECATED_SINCE)
            ->assertJsonPath('data', 'Updated');

        $this->withBearer($token)->getJson('/api/v1/files/starred')
            ->assertOk()
            ->assertHeader('Deprecation', self::DEPRECATED_SINCE)
            ->assertJsonPath('list', [$path]);

        $this->withBearer($token)->deleteJson('/api/v1/files/star?path='.$path)
            ->assertOk()
            ->assertHeader('Deprecation', self::DEPRECATED_SINCE);
    }
}
