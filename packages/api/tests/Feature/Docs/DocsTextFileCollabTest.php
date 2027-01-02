<?php

declare(strict_types=1);

namespace Tests\Feature\Docs;

use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DocsTestFixtures;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/** A `.txt` file is a collab doc: it takes threads and comment shares like a `.md` file. */
#[Group('MySQLParity')]
final class DocsTextFileCollabTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use ThreadsOverJmap;

    private const PATH = '/users/bob/docs/notes.txt';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'notes.txt', 'Plain notes');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_thread_can_be_created_on_a_txt_file(): void
    {
        $created = $this->threadsAs('bob', $this->userBearerToken())
            ->createDocThread(self::PATH, [
                'id' => '01J6Y6M0R2V9GKJ4W1T8Q3ZBTX',
                'kind' => 'comment',
                'body' => 'on a text file',
                'anchorText' => 'Plain',
                'anchorFrom' => 0,
                'anchorTo' => 5,
                'anchorOccurrence' => 0,
            ])->assertSucceeded()->json();

        $this->assertSame(self::PATH, $created['path']);
        $this->assertSame('on a text file', $created['messages'][0]['body']);
    }

    public function test_comment_share_on_a_txt_file_grants_may_comment(): void
    {
        $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'comment',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated();

        $this->withBearer($this->adminBearerToken())
            ->shareJmap('GET', '/api/v1/files/shares/at-path?path='.urlencode(self::PATH))
            ->assertOk()
            ->assertJsonPath('data.myRights.mayComment', true)
            ->assertJsonPath('data.myRights.mayEditContent', false);
    }
}
