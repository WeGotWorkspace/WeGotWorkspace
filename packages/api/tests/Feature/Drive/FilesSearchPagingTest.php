<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * GET /files?search= pages with `cursor` and `nextCursor` (#3141).
 */
final class FilesSearchPagingTest extends WgwDatabaseTestCase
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

    public function test_search_pages_to_the_end_with_next_cursor(): void
    {
        $token = $this->userBearerToken();
        foreach (['pagedq-a.md', 'pagedq-b.md', 'pagedq-c.md'] as $name) {
            $this->createDriveFile($token, '/users/bob', $name);
        }

        $first = $this->withBearer($token)->getJson('/api/v1/files?search=pagedq&limit=2');
        $first->assertOk();
        $this->assertCount(2, (array) $first->json('list'));
        $this->assertIsString($first->json('nextCursor'));

        $second = $this->withBearer($token)->getJson('/api/v1/files?search=pagedq&limit=2&cursor='.urlencode((string) $first->json('nextCursor')));
        $second->assertOk();
        $this->assertCount(1, (array) $second->json('list'));
        $second->assertJsonPath('nextCursor', null);

        $names = array_merge(
            array_column((array) $first->json('list'), 'name'),
            array_column((array) $second->json('list'), 'name'),
        );
        sort($names);
        $this->assertSame(['pagedq-a.md', 'pagedq-b.md', 'pagedq-c.md'], $names);
    }

    public function test_search_that_fits_one_page_has_no_next_cursor(): void
    {
        $token = $this->userBearerToken();
        $this->createDriveFile($token, '/users/bob', 'pagedq-only.md');

        $page = $this->withBearer($token)->getJson('/api/v1/files?search=pagedq&limit=2');

        $page->assertOk();
        $page->assertJsonPath('nextCursor', null);
    }

    public function test_search_rejects_a_cursor_from_nowhere(): void
    {
        $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/files?search=pagedq&cursor=not-a-cursor')
            ->assertStatus(400);
    }
}
