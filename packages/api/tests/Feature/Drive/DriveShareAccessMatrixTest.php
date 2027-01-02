<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Http\UploadedFile;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithFileNodeStars;
use Tests\Support\WgwDatabaseTestCase;

#[Group('MySQLParity')]
final class DriveShareAccessMatrixTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithFileNodeStars;

    private const SHARE_ROOT = '/users/bob/workspace';

    private string $ownerToken;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->ownerToken = $this->userBearerToken();
        $this->createDriveDirectory('/users/bob', 'workspace');
        $this->createDriveFile($this->ownerToken, self::SHARE_ROOT, 'plan.md');
        $this->createDriveFile($this->ownerToken, self::SHARE_ROOT, 'notes.txt');
        $this->createDriveFile($this->ownerToken, self::SHARE_ROOT, 'report.pdf');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    /**
     * @return iterable<string, array{0: string, 1: bool, 2: bool, 3: bool}>
     */
    public static function accessProvider(): iterable
    {
        yield 'view' => ['view', true, false, false];
        yield 'edit' => ['edit', true, true, false];
        yield 'full' => ['full', true, true, true];
    }

    #[DataProvider('accessProvider')]
    public function test_member_grant_access_matrix_subset(string $access, bool $mayRead, bool $mayEditContent, bool $mayManageStructure): void
    {
        $this->createMemberShareForCarol($access);
        $memberToken = $this->carolBearerToken();

        $children = $this->withBearer($memberToken)->getJson('/api/v1/files/children?path='.self::SHARE_ROOT);
        $mayRead ? $children->assertOk() : $children->assertNotFound();

        $this->withBearer($memberToken)
            ->post('/api/v1/files/content?path='.self::SHARE_ROOT, [
                'file' => UploadedFile::fake()->createWithContent('plan.md', 'edited'),
                'resumableFilename' => 'plan.md',
            ])
            ->assertStatus(405);
        $this->withBearer($memberToken)
            ->postJson('/api/v1/files/directories?path='.self::SHARE_ROOT, [
                'name' => 'new-dir',
                'type' => 'dir',
            ])
            ->assertNotFound();

        $this->assertIsBool($mayEditContent);
        $this->assertIsBool($mayManageStructure);
    }

    public function test_guest_session_access_matrix_view_only_public_link(): void
    {
        $publicToken = $this->createPublicShare('view');
        $guestToken = (string) $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertOk()->json('access_token');

        $this->withBearer($guestToken)->getJson('/api/v1/files/children?path='.self::SHARE_ROOT)
            ->assertOk();

        $this->withBearer($guestToken)->post('/api/v1/files/content?path='.self::SHARE_ROOT, [
            'file' => UploadedFile::fake()->createWithContent('plan.md', 'guest edited'),
            'resumableFilename' => 'plan.md',
            'resumableIdentifier' => 'guest-edit',
            'resumableChunkNumber' => 1,
            'resumableTotalChunks' => 1,
        ])->assertStatus(405);

        $this->withBearer($guestToken)->postJson('/api/v1/files/directories?path='.self::SHARE_ROOT, [
            'name' => 'guest-dir',
            'type' => 'dir',
        ])->assertNotFound();
    }

    private function createMemberShareForCarol(string $access): void
    {
        $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'member',
            'defaultAccess' => $access,
            'shareWith' => [
                'carol' => ['access' => $access],
            ],
        ])->assertCreated();
    }

    private function createPublicShare(string $access): string
    {
        $response = $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'public',
            'defaultAccess' => $access,
        ]);
        $response->assertCreated();

        return (string) $response->json('data.publicToken');
    }

    /**
     * Public links are view, or edit on a folder so guests can add files (#1715).
     *
     * @return iterable<string, array{0: string, 1: string, 2: int}>
     */
    public static function publicLinkLevelProvider(): iterable
    {
        yield 'view on a folder' => [self::SHARE_ROOT, 'view', 201];
        yield 'edit on a folder' => [self::SHARE_ROOT, 'edit', 201];
        yield 'full on a folder' => [self::SHARE_ROOT, 'full', 400];
        yield 'comment on a folder' => [self::SHARE_ROOT, 'comment', 400];
        yield 'view on a file' => [self::SHARE_ROOT.'/plan.md', 'view', 201];
        yield 'edit on a file' => [self::SHARE_ROOT.'/plan.md', 'edit', 400];
    }

    #[DataProvider('publicLinkLevelProvider')]
    public function test_public_link_levels(string $path, string $access, int $status): void
    {
        $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'public',
            'defaultAccess' => $access,
        ])->assertStatus($status);
    }

    public function test_a_public_link_is_raised_to_edit_only_on_a_folder(): void
    {
        $folder = $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT, 'kind' => 'public', 'defaultAccess' => 'view',
        ])->assertCreated();
        $this->withBearer($this->ownerToken)->shareJmap('PATCH', '/api/v1/files/shares/'.$folder->json('data.id'), [
            'defaultAccess' => 'edit', 'updatedAt' => $folder->json('data.updatedAt'),
        ])->assertOk()->assertJsonPath('data.defaultAccess', 'edit');

        $file = $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT.'/plan.md', 'kind' => 'public', 'defaultAccess' => 'view',
        ])->assertCreated();
        $this->withBearer($this->ownerToken)->shareJmap('PATCH', '/api/v1/files/shares/'.$file->json('data.id'), [
            'defaultAccess' => 'edit', 'updatedAt' => $file->json('data.updatedAt'),
        ])->assertStatus(400);
    }

    /**
     * @return iterable<string, array{0: string, 1: string}>
     */
    public static function singleFileTargetProvider(): iterable
    {
        yield 'markdown' => ['plan.md', self::SHARE_ROOT.'/plan.md'];
        yield 'pdf' => ['report.pdf', self::SHARE_ROOT.'/report.pdf'];
        yield 'text' => ['notes.txt', self::SHARE_ROOT.'/notes.txt'];
    }

    #[DataProvider('singleFileTargetProvider')]
    public function test_view_grant_on_single_file_allows_read_and_denies_mutations(string $filename, string $path): void
    {
        $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['carol' => ['access' => 'view']],
        ])->assertCreated();

        $memberToken = $this->carolBearerToken();

        $this->withBearer($memberToken)->get('/api/v1/files/content?path='.urlencode($path))
            ->assertOk();

        $this->withBearer($memberToken)->patchJson('/api/v1/files?path='.urlencode($path), [
            'name' => 'renamed-'.$filename,
        ])->assertNotFound();

        $this->withBearer($memberToken)->deleteJson('/api/v1/files?path='.urlencode($path))
            ->assertNotFound();

        $this->withBearer($memberToken)->patchJson('/api/v1/files?path='.urlencode($path), [
            'destination' => '/users/carol',
        ])->assertNotFound();
    }

    public function test_view_grant_allows_star_inside_and_denies_star_and_search_outside_share_scope(): void
    {
        $this->createMemberShareForCarol('view');
        $memberToken = $this->carolBearerToken();
        $this->createDriveFile($this->ownerToken, '/users/bob', 'outside.md');

        $this->assertStarSet($memberToken, 'carol', self::SHARE_ROOT.'/plan.md', true);
        $this->assertStarRefused($memberToken, 'carol', '/users/bob/outside.md', true);

        // Search is FileNode/query on the name since #3222.
        $search = $this->starJmap($memberToken, [
            ['FileNode/query', ['accountId' => 'carol', 'filter' => ['nodeType' => 'file', 'nameMatch' => '*plan*']], 'q0'],
            ['FileNode/get', [
                'accountId' => 'carol',
                '#ids' => ['resultOf' => 'q0', 'name' => 'FileNode/query', 'path' => '/ids'],
                'properties' => ['name'],
            ], 'g0'],
        ])->assertOk();
        $names = array_column((array) $search->json('methodResponses.1.1.list'), 'name');
        $this->assertContains('plan.md', $names);
        $this->assertNotContains('notes.txt', $names);
    }

    public function test_edit_grant_allows_content_upload_but_denies_structure_ops(): void
    {
        $this->createMemberShareForCarol('edit');
        $memberToken = $this->carolBearerToken();

        $this->withBearer($memberToken)->patchJson('/api/v1/files?path='.self::SHARE_ROOT.'/plan.md', [
            'name' => 'renamed-plan.md',
        ])->assertNotFound();

        $this->withBearer($memberToken)->deleteJson('/api/v1/files?path='.self::SHARE_ROOT.'/plan.md')
            ->assertNotFound();

        $this->withBearer($memberToken)->post('/api/v1/files/content?path='.self::SHARE_ROOT, [
            'file' => UploadedFile::fake()->createWithContent('plan.md', 'edited content'),
            'resumableFilename' => 'plan.md',
            'resumableIdentifier' => 'matrix-edit-upload',
            'resumableChunkNumber' => 1,
            'resumableTotalChunks' => 1,
        ])->assertStatus(405);
    }

    public function test_guest_view_grant_denies_rename_delete_and_star(): void
    {
        $publicToken = $this->createPublicShare('view');
        $guestToken = (string) $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertOk()->json('access_token');

        $this->withBearer($guestToken)->get('/api/v1/files/content?path='.urlencode(self::SHARE_ROOT.'/plan.md'))
            ->assertOk();

        $this->withBearer($guestToken)->patchJson('/api/v1/files?path='.urlencode(self::SHARE_ROOT.'/plan.md'), [
            'name' => 'guest-rename.md',
        ])->assertNotFound();

        $this->withBearer($guestToken)->deleteJson('/api/v1/files?path='.urlencode(self::SHARE_ROOT.'/plan.md'))
            ->assertNotFound();

        // Stars are FileNode/set on the member JMAP endpoint (#3222), which refuses a guest.
        $this->withBearer($guestToken)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE, JmapCapabilities::FILENODE_STARS],
            'methodCalls' => [['FileNode/query', ['accountId' => 'bob', 'filter' => ['isStarred' => true]], 'q0']],
        ])->assertForbidden();
    }

    public function test_guest_public_share_of_single_vcf_allows_content_download(): void
    {
        $this->createDriveFile($this->ownerToken, '/users/bob', 'contacts.vcf');
        $vcfPath = '/users/bob/contacts.vcf';

        $share = $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $vcfPath,
            'kind' => 'public',
            'defaultAccess' => 'view',
        ])->assertCreated();

        $publicToken = (string) $share->json('data.publicToken');
        $guestToken = (string) $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertOk()->json('access_token');

        $this->withBearer($guestToken)->getJson('/api/v1/files/children?path=/users/bob')
            ->assertStatus(404);

        $download = $this->withBearer($guestToken)->get('/api/v1/files/content?path='.urlencode($vcfPath));
        $download->assertOk();
    }
}
