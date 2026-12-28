<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Dav\Storage\FlysystemFile;
use App\Models\FileVersion;
use App\Services\Jmap\JmapCapabilities;
use App\Storage\WgwStorage;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `modified` on FileNode/set behind the client-modified capability: it becomes the file's
 * mtime on create and update, and nothing changes for a client without the capability.
 */
final class JmapFileNodeClientModifiedTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    private const EDITED = '2024-03-05T10:20:30Z';

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        config(['wgw.jmap.maintenance_share' => 0]);
        $this->token = $this->userBearerToken();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmap(string $method, array $args, bool $clientModified = true): array
    {
        $using = [JmapCapabilities::CORE, JmapCapabilities::FILENODE, JmapCapabilities::FILENODE_VERSION_CHECK];
        if ($clientModified) {
            $using[] = JmapCapabilities::FILENODE_CLIENT_MODIFIED;
        }

        return (array) $this->withBearer($this->token)
            ->postJson('/api/v1/jmap', ['using' => $using, 'methodCalls' => [[$method, ['accountId' => 'bob', ...$args], 'c']]])
            ->assertOk()->json('methodResponses.0.1');
    }

    /** @return array<string, mixed> */
    private function node(string $name): array
    {
        return (array) collect($this->jmap('FileNode/get', ['ids' => null])['list'])->firstWhere('name', $name);
    }

    private function upload(string $bytes): string
    {
        return (string) $this->call('POST', '/api/v1/jmap/upload/bob', server: $this->transformHeadersToServerVars([
            'Authorization' => 'Bearer '.$this->token,
            'Content-Type' => 'text/plain',
        ]), content: $bytes)->assertStatus(201)->json('blobId');
    }

    private function mtime(string $name): int
    {
        return app(WgwStorage::class)->files()->lastModified('users/bob/'.$name);
    }

    private function davEtag(string $name): string
    {
        return (string) (new FlysystemFile(app(WgwStorage::class)->files(), 'users/bob/'.$name))->getETag();
    }

    public function test_the_session_advertises_the_capability(): void
    {
        $session = $this->withBearer($this->token)->getJson('/api/v1/jmap/session')->assertOk()->json();

        $this->assertSame([], $session['capabilities'][JmapCapabilities::FILENODE_CLIENT_MODIFIED]);
        $this->assertSame([], $session['accounts']['bob']['accountCapabilities'][JmapCapabilities::FILENODE_CLIENT_MODIFIED]);
    }

    public function test_a_created_file_and_folder_keep_the_time_of_the_client(): void
    {
        $this->seedPrivateFile('bob', 'seed.txt', 'seed');
        $home = $this->node('bob')['id'];

        $result = $this->jmap('FileNode/set', ['create' => [
            'file' => ['parentId' => $home, 'name' => 'plan.txt', 'blobId' => $this->upload('plan'), 'modified' => self::EDITED],
            'folder' => ['parentId' => $home, 'name' => 'Trip', 'modified' => '2024-03-05T12:20:30.250+02:00'],
        ]]);

        $this->assertEmpty($result['notCreated']);
        $this->assertSame(self::EDITED, $result['created']['file']['modified']);
        $this->assertSame(self::EDITED, $result['created']['folder']['modified']);
        $this->assertSame(strtotime(self::EDITED), $this->mtime('plan.txt'));
    }

    public function test_a_content_update_stores_the_time_and_the_version_check_still_holds(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');

        $result = $this->jmap('FileNode/set', ['update' => [
            $node['id'] => ['blobId' => $this->upload('version two, longer'), 'expectedBlobId' => $node['blobId'], 'modified' => self::EDITED],
        ]]);

        $this->assertEmpty($result['notUpdated']);
        $this->assertSame(self::EDITED, $result['updated'][$node['id']]['modified']);
        $this->assertSame(self::EDITED, $this->node('plan.txt')['modified']);

        $stale = $this->jmap('FileNode/set', ['update' => [
            $node['id'] => ['blobId' => $this->upload('late'), 'expectedBlobId' => $node['blobId'], 'modified' => '2020-01-01T00:00:00Z'],
        ]]);

        $this->assertSame('versionMismatch', $stale['notUpdated'][$node['id']]['type']);
        $this->assertSame(self::EDITED, $this->node('plan.txt')['modified']);
    }

    public function test_only_the_time_can_change_and_the_change_feed_reports_it(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');
        $state = $this->jmap('FileNode/get', ['ids' => []])['state'];

        $result = $this->jmap('FileNode/set', ['update' => [$node['id'] => ['modified' => self::EDITED]]]);

        $this->assertSame(['modified' => self::EDITED], $result['updated'][$node['id']]);
        $this->assertSame([$node['id']], $this->jmap('FileNode/changes', ['sinceState' => $state])['updated']);
        $this->assertSame($node['blobId'], $this->node('plan.txt')['blobId']);
    }

    public function test_a_rename_with_a_time_keeps_both(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');

        $this->jmap('FileNode/set', ['update' => [$node['id'] => ['name' => 'final.txt', 'modified' => self::EDITED]]]);

        $this->assertSame(self::EDITED, $this->node('final.txt')['modified']);
    }

    public function test_a_time_more_than_a_day_ahead_becomes_now_and_a_small_skew_stays(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];
        $before = time();

        $this->jmap('FileNode/set', ['update' => [$id => ['modified' => gmdate('Y-m-d\TH:i:s\Z', $before + 90_000)]]]);
        $this->assertEqualsWithDelta($before, $this->mtime('plan.txt'), 30);

        $this->jmap('FileNode/set', ['update' => [$id => ['modified' => gmdate('Y-m-d\TH:i:s\Z', $before + 3_600)]]]);
        $this->assertSame($before + 3_600, $this->mtime('plan.txt'));
    }

    /** @return array<string, array{mixed}> */
    public static function badTimes(): array
    {
        return [
            'null' => [null],
            'number' => [1_700_000_000],
            'relative' => ['yesterday'],
            'no zone' => ['2024-03-05T10:20:30'],
            'impossible day' => ['2024-02-31T10:20:30Z'],
            'trailing text' => ['2024-03-05T10:20:30Z junk'],
        ];
    }

    #[DataProvider('badTimes')]
    public function test_a_bad_time_is_refused_and_nothing_changes(mixed $modified): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];

        $error = $this->jmap('FileNode/set', ['update' => [$id => ['name' => 'moved.txt', 'modified' => $modified]]])['notUpdated'][$id];

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['modified'], $error['properties']);
        $this->assertNotEmpty($this->node('plan.txt'));
    }

    public function test_new_bytes_with_the_old_size_and_time_still_change_the_dav_etag(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];
        $this->jmap('FileNode/set', ['update' => [$id => ['modified' => self::EDITED]]]);
        $etag = $this->davEtag('plan.txt');
        $this->assertNotSame('', $etag);

        $result = $this->jmap('FileNode/set', ['update' => [$id => ['blobId' => $this->upload('version two'), 'modified' => self::EDITED]]]);

        $this->assertSame('2024-03-05T10:20:31Z', $result['updated'][$id]['modified']);
        $this->assertNotSame($etag, $this->davEtag('plan.txt'));
    }

    public function test_a_stored_time_is_not_taken_for_a_change_outside_the_workspace(): void
    {
        $this->seedPrivateFile('bob', 'plan.md', 'one');
        $id = $this->node('plan.md')['id'];
        foreach (['two' => self::EDITED, 'three' => '2024-03-06T10:20:30Z', 'four' => '2024-03-07T10:20:30Z'] as $text => $modified) {
            $this->jmap('FileNode/set', ['update' => [$id => ['blobId' => $this->upload($text), 'modified' => $modified]]]);
        }

        $versions = FileVersion::query()->where('document_id', $id)->orderBy('id')->get();
        $this->assertCount(4, $versions);
        $this->assertNotContains(FileVersion::LABEL_AFTER_GAP, $versions->pluck('label')->all());
        $this->assertFalse($versions->contains(fn (FileVersion $version): bool => (bool) $version->gap_after));
    }

    public function test_without_the_capability_an_update_refuses_the_property_and_a_create_ignores_it(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];
        $before = time();

        $error = $this->jmap('FileNode/set', ['update' => [$id => ['modified' => self::EDITED]]], clientModified: false)['notUpdated'][$id];
        $created = $this->jmap('FileNode/set', ['create' => [
            'n' => ['parentId' => $this->node('bob')['id'], 'name' => 'new.txt', 'blobId' => $this->upload('new'), 'modified' => self::EDITED],
        ]], clientModified: false)['created']['n'];

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['modified'], $error['properties']);
        $this->assertGreaterThanOrEqual($before, strtotime((string) $created['modified']));
    }

    public function test_an_update_without_a_time_gets_the_time_of_the_write(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];
        $this->jmap('FileNode/set', ['update' => [$id => ['modified' => self::EDITED]]]);
        $before = time();

        $result = $this->jmap('FileNode/set', ['update' => [$id => ['blobId' => $this->upload('version two')]]], clientModified: false);

        $this->assertArrayNotHasKey('modified', $result['updated'][$id]);
        $this->assertGreaterThanOrEqual($before, $this->mtime('plan.txt'));
    }
}
