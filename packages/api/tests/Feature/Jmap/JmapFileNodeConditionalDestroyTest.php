<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\JmapContentHashJob;
use App\Models\JmapFileNode;
use App\Services\Chat\ChatAttachmentFolders;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Drive\CollabDocFormats;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Drive\DriveShareGrantResolver;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Drive\DriveSharePathScope;
use App\Services\Drive\DriveTrashNames;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeSequence;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectFolderRegistry;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use Illuminate\Contracts\Filesystem\Filesystem;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `destroyExpectedBlobIds` on FileNode/set: a destroy that names the version it saw
 * never deletes a newer one. Without the argument a destroy behaves as before.
 */
final class JmapFileNodeConditionalDestroyTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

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
     * @return array{0: string, 1: array<string, mixed>}
     */
    private function call1(string $method, array $args, bool $versionCheck = true): array
    {
        $using = [JmapCapabilities::CORE, JmapCapabilities::FILENODE];
        if ($versionCheck) {
            $using[] = JmapCapabilities::FILENODE_VERSION_CHECK;
        }

        return $this->withBearer($this->token)
            ->postJson('/api/v1/jmap', ['using' => $using, 'methodCalls' => [[$method, ['accountId' => 'bob', ...$args], 'c']]])
            ->assertOk()->json('methodResponses.0');
    }

    /** @return array<string, mixed> */
    private function node(string $name): array
    {
        return (array) collect($this->call1('FileNode/get', ['ids' => null])[1]['list'])->firstWhere('name', $name);
    }

    private function replaceContent(string $nodeId, string $bytes): void
    {
        $blobId = (string) $this->call('POST', '/api/v1/jmap/upload/bob', server: $this->transformHeadersToServerVars([
            'Authorization' => 'Bearer '.$this->token,
            'Content-Type' => 'text/plain',
        ]), content: $bytes)->assertStatus(201)->json('blobId');
        $this->assertEmpty($this->call1('FileNode/set', ['update' => [$nodeId => ['blobId' => $blobId]]])[1]['notUpdated']);
    }

    private function exists(string $path): bool
    {
        return app(WgwStorage::class)->files()->fileExists('users/bob/'.$path);
    }

    public function test_a_matching_version_is_deleted(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame([$node['id']], $result['destroyed']);
        $this->assertFalse($this->exists('plan.txt'));
        $this->assertNotNull(JmapFileNode::query()->where('node_id', $node['id'])->value('deleted_at'));
        $this->assertFalse((bool) JmapFileNode::query()->where('node_id', $node['id'])->value('hash_pending'));
        $this->assertSame(0, JmapContentHashJob::query()->where('node_id', $node['id'])->count());
    }

    public function test_a_file_that_changed_elsewhere_is_kept_and_the_rest_is_deleted(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $this->seedPrivateFile('bob', 'old.txt', 'old');
        $plan = $this->node('plan.txt');
        $old = $this->node('old.txt');
        $this->replaceContent($plan['id'], 'changed elsewhere');
        $current = $this->node('plan.txt')['blobId'];

        [, $result] = $this->call1('FileNode/set', [
            'destroy' => [$plan['id'], $old['id']],
            'destroyExpectedBlobIds' => [$plan['id'] => $plan['blobId'], $old['id'] => $old['blobId']],
        ]);

        $this->assertSame([$old['id']], $result['destroyed']);
        $error = $result['notDestroyed'][$plan['id']];
        $this->assertSame('versionMismatch', $error['type']);
        $this->assertSame($plan['id'], $error['existingId']);
        $this->assertSame($current, $error['existingBlobId']);
        $this->assertTrue($this->exists('plan.txt'));

        // The version the server named deletes it.
        [, $again] = $this->call1('FileNode/set', ['destroy' => [$plan['id']], 'destroyExpectedBlobIds' => [$plan['id'] => $error['existingBlobId']]]);
        $this->assertSame([$plan['id']], $again['destroyed']);
    }

    public function test_a_folder_in_the_same_call_does_not_take_a_changed_file_with_it(): void
    {
        $this->seedPrivateFile('bob', 'Trip/Day 1/plan.txt', 'version one');
        $this->seedPrivateFile('bob', 'Trip/other.txt', 'other');
        foreach (['bob', 'Trip', 'Day 1'] as $folder) {
            $this->call1('FileNode/query', ['filter' => ['parentId' => $this->node($folder)['id']]]);
        }
        $trip = $this->node('Trip');
        $plan = $this->node('plan.txt');
        $this->replaceContent($plan['id'], 'changed elsewhere');

        [, $result] = $this->call1('FileNode/set', [
            'destroy' => [$trip['id'], $plan['id']],
            'onDestroyRemoveChildren' => true,
            'destroyExpectedBlobIds' => [$plan['id'] => $plan['blobId']],
        ]);

        $this->assertSame([], $result['destroyed']);
        $this->assertSame('versionMismatch', $result['notDestroyed'][$plan['id']]['type']);
        $this->assertSame('nodeHasChildren', $result['notDestroyed'][$trip['id']]['type']);
        $this->assertTrue($this->exists('Trip/Day 1/plan.txt'));
        $this->assertTrue($this->exists('Trip/other.txt'));
    }

    public function test_a_file_with_a_pending_hash_is_kept(): void
    {
        config(['wgw.jmap.discovery_hash_max_bytes' => 10]);
        $this->seedPrivateFile('bob', 'restored.bin', str_repeat('r', 500));
        $node = $this->node('restored.bin');

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame('versionMismatch', $result['notDestroyed'][$node['id']]['type']);
        $this->assertTrue($this->exists('restored.bin'));
    }

    public function test_a_folder_has_no_version_to_expect(): void
    {
        $this->seedPrivateFile('bob', 'Trip/plan.txt', 'one');
        $trip = $this->node('Trip');

        [, $result] = $this->call1('FileNode/set', [
            'destroy' => [$trip['id']], 'onDestroyRemoveChildren' => true, 'destroyExpectedBlobIds' => [$trip['id'] => 'fnb-x'],
        ]);

        $this->assertSame('invalidProperties', $result['notDestroyed'][$trip['id']]['type']);
        $this->assertTrue($this->exists('Trip/plan.txt'));
    }

    public function test_a_delete_that_fails_on_disk_can_be_tried_again_with_the_same_version(): void
    {
        $this->seedPrivateFile('bob', 'Locked/plan.txt', 'version one');
        $this->call1('FileNode/query', ['filter' => ['parentId' => $this->node('Locked')['id']]]);
        $node = $this->node('plan.txt');
        $folder = app(WgwStorage::class)->files()->path('users/bob/Locked');
        chmod($folder, 0555);
        try {
            $response = $this->withBearer($this->token)->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE, JmapCapabilities::FILENODE_VERSION_CHECK],
                'methodCalls' => [['FileNode/set', ['accountId' => 'bob', 'destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]], 'c']],
            ]);
            if (! $this->exists('Locked/plan.txt')) {
                $this->markTestSkipped('This user may delete from a read-only folder.');
            }
            $this->assertNotSame([$node['id']], $response->json('methodResponses.0.1.destroyed'));
            $this->assertFalse((bool) JmapFileNode::query()->where('node_id', $node['id'])->value('hash_pending'));
        } finally {
            chmod($folder, 0755);
        }

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame([$node['id']], $result['destroyed']);
    }

    public function test_someone_it_is_shared_with_moves_the_version_they_saw_to_the_owners_trash(): void
    {
        $this->seedPrivateFile('alice', 'Shared/plan.txt', 'version one');
        $this->withBearer($this->issueBearerToken('alice'))->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/Shared', 'shareWith' => ['bob' => ['access' => 'full']],
        ])->assertSuccessful();
        $this->call1('FileNode/query', ['filter' => ['parentId' => $this->node('Shared')['id']]]);
        $node = $this->node('plan.txt');

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame([$node['id']], $result['destroyed'], json_encode($result, JSON_THROW_ON_ERROR));
        $row = JmapFileNode::query()->where('node_id', $node['id'])->firstOrFail();
        $this->assertSame('users/alice/.Trash/plan.txt', $row->storage_key);
        $this->assertFalse((bool) $row->hash_pending);
    }

    /** Another writer replaces the bytes and takes the pending state, as a PUT racing the destroy would. */
    private function rivalWrite(string $nodeId): void
    {
        $key = (string) JmapFileNode::query()->where('node_id', $nodeId)->value('storage_key');
        app(WgwStorage::class)->files()->put($key, 'written by someone else');
        JmapFileNode::query()->where('node_id', $nodeId)->update([
            'content_sha256' => str_repeat('b', 64),
            'hash_pending' => true,
            'change_seq' => app(FileNodeSequence::class)->next(),
        ]);
        JmapContentHashJob::query()->updateOrCreate(['node_id' => $nodeId], ['basis' => '0:0', 'hashed_bytes' => 0]);
    }

    private function assertRivalWriteSurvived(string $nodeId, string $storageKey): void
    {
        $row = JmapFileNode::query()->where('node_id', $nodeId)->firstOrFail();
        $this->assertNull($row->deleted_at);
        $this->assertSame($storageKey, $row->storage_key);
        $this->assertSame('written by someone else', app(WgwStorage::class)->files()->get($storageKey));
        $this->assertTrue((bool) $row->hash_pending);
        $this->assertSame(1, JmapContentHashJob::query()->where('node_id', $nodeId)->count());
    }

    public function test_an_owner_destroy_that_loses_the_claim_to_another_write_keeps_that_write(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');
        $this->app->instance(DriveShareAuthorizer::class, new class(...array_map(fn (string $c) => app($c), [StoragePaths::class, DriveGroupResolver::class, DriveShareGrantResolver::class, DriveSharePathScope::class, CollabDocFormats::class, FileNodeIndexService::class, DriveShareOwnerReach::class, ProjectFolderRegistry::class, ChatAttachmentFolders::class, ChatChannelRepository::class, ProjectCollaboratorGrants::class])) extends DriveShareAuthorizer
        {
            public ?\Closure $rival = null;

            public function memberGrantOwner(string $virtualPath, array $principal): ?string
            {
                $owner = parent::memberGrantOwner($virtualPath, $principal);
                if ($owner === null && $this->rival !== null) {
                    ($this->rival)();
                    $this->rival = null;
                }

                return $owner;
            }
        });
        app(DriveShareAuthorizer::class)->rival = fn () => $this->rivalWrite($node['id']);

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame('versionMismatch', $result['notDestroyed'][$node['id']]['type']);
        $this->assertRivalWriteSurvived($node['id'], 'users/bob/plan.txt');
    }

    public function test_a_destroy_that_loses_the_claim_to_a_metadata_write_leaves_the_file_destroyable(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');
        $this->app->instance(DriveShareAuthorizer::class, new class(...array_map(fn (string $c) => app($c), [StoragePaths::class, DriveGroupResolver::class, DriveShareGrantResolver::class, DriveSharePathScope::class, CollabDocFormats::class, FileNodeIndexService::class, DriveShareOwnerReach::class, ProjectFolderRegistry::class, ChatAttachmentFolders::class, ChatChannelRepository::class, ProjectCollaboratorGrants::class])) extends DriveShareAuthorizer
        {
            public ?\Closure $rival = null;

            public function memberGrantOwner(string $virtualPath, array $principal): ?string
            {
                $owner = parent::memberGrantOwner($virtualPath, $principal);
                if ($owner === null && $this->rival !== null) {
                    ($this->rival)();
                    $this->rival = null;
                }

                return $owner;
            }
        });
        // A tag edit or rename: it bumps change_seq and leaves the content and hash_pending alone.
        app(DriveShareAuthorizer::class)->rival = fn () => JmapFileNode::query()->where('node_id', $node['id'])->update(['change_seq' => app(FileNodeSequence::class)->next()]);

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame('versionMismatch', $result['notDestroyed'][$node['id']]['type']);
        $this->assertFalse((bool) JmapFileNode::query()->where('node_id', $node['id'])->value('hash_pending'));
        $this->assertTrue($this->exists('plan.txt'));

        $fresh = $this->node('plan.txt');
        [, $retry] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $fresh['blobId']]]);

        $this->assertSame([$node['id']], $retry['destroyed']);
    }

    public function test_a_grantee_destroy_that_loses_the_claim_to_another_write_keeps_that_write(): void
    {
        $this->seedPrivateFile('alice', 'Shared/plan.txt', 'version one');
        $this->withBearer($this->issueBearerToken('alice'))->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/Shared', 'shareWith' => ['bob' => ['access' => 'full']],
        ])->assertSuccessful();
        $this->call1('FileNode/query', ['filter' => ['parentId' => $this->node('Shared')['id']]]);
        $node = $this->node('plan.txt');
        $rival = fn () => $this->rivalWrite($node['id']);
        $this->app->instance(DriveTrashNames::class, new class($rival) extends DriveTrashNames
        {
            public function __construct(private readonly \Closure $rival) {}

            public function unique(Filesystem $disk, string $trashStorageKey, string $name): string
            {
                ($this->rival)();

                return parent::unique($disk, $trashStorageKey, $name);
            }
        });

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]]);

        $this->assertSame('versionMismatch', $result['notDestroyed'][$node['id']]['type']);
        $this->assertRivalWriteSurvived($node['id'], 'users/alice/Shared/plan.txt');
    }

    /** @return array<string, array{mixed}> */
    public static function badArguments(): array
    {
        return [
            'not an object' => ['fnb-1'],
            'an empty version' => [['ID' => '']],
            'a number' => [['ID' => 5]],
            'an id that is not destroyed' => [['fn-other' => 'fnb-1']],
        ];
    }

    #[DataProvider('badArguments')]
    public function test_a_bad_argument_refuses_the_whole_call(mixed $versions): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $id = $this->node('plan.txt')['id'];
        if (is_array($versions) && array_key_exists('ID', $versions)) {
            $versions = [$id => $versions['ID']];
        }

        [$name, $error] = $this->call1('FileNode/set', ['destroy' => [$id], 'destroyExpectedBlobIds' => $versions]);

        $this->assertSame('error', $name);
        $this->assertSame('invalidArguments', $error['type']);
        $this->assertTrue($this->exists('plan.txt'));
    }

    public function test_without_the_capability_the_argument_is_refused_and_not_ignored(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');

        [$name, $error] = $this->call1('FileNode/set', ['destroy' => [$node['id']], 'destroyExpectedBlobIds' => [$node['id'] => $node['blobId']]], versionCheck: false);

        $this->assertSame('error', $name);
        $this->assertSame('invalidArguments', $error['type']);
        $this->assertTrue($this->exists('plan.txt'));
    }

    public function test_a_plain_destroy_still_deletes_whatever_is_there(): void
    {
        $this->seedPrivateFile('bob', 'plan.txt', 'version one');
        $node = $this->node('plan.txt');
        $this->replaceContent($node['id'], 'changed elsewhere');

        [, $result] = $this->call1('FileNode/set', ['destroy' => [$node['id']]], versionCheck: false);

        $this->assertSame([$node['id']], $result['destroyed']);
        $this->assertFalse($this->exists('plan.txt'));
    }
}
