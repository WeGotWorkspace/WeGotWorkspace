<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarShareDismissal;
use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Tasks\InboxTaskListProvisioner;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * TaskList/set shareWith + task ACL on shared VTODO collections (Task #650 / Chunk A), over JMAP (#3170).
 */
final class TasksTaskListsShareWithTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    private const TEAM = 'team';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        $team = $this->seedWgwGroup('principals/groups/'.self::TEAM, 'Team');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        $this->seedSharedTeam('colleagues', 'alice', 'bob', 'carol');
    }

    public function test_owner_can_share_personal_list_read_only(): void
    {
        $listId = $this->createPersonalList('bob', 'Shared Projects');

        $owner = $this->tasksAs('bob')->updateTaskList($listId, [
            'shareWith' => ['alice' => ['mayReadItems' => true]],
        ])
            ->assertSucceeded();
        $shareWith = $owner->json('shareWith');
        $this->assertIsArray($shareWith['alice'] ?? null);
        $this->assertFalse($shareWith['alice']['mayWrite']);
        $this->assertFalse($shareWith['alice']['mayShare']);

        $shared = $this->listNamed('alice', 'Shared Projects');
        $this->assertNotSame($listId, $shared['id']);
        $this->assertNull($shared['shareWith']);
        $this->assertTrue($shared['isSharee']);
        $this->assertFalse($shared['myRights']['mayShare']);
        $this->assertFalse($shared['myRights']['mayWrite']);
        $this->assertTrue($shared['myRights']['mayReadItems']);
    }

    public function test_shared_inbox_is_not_recipient_default(): void
    {
        $this->tasksAs('bob')->updateTaskList(InboxTaskListProvisioner::URI, [
            'shareWith' => ['alice' => ['mayWriteAll' => true]],
        ])
            ->assertJsonPath('role', 'inbox')
            ->assertJsonPath('isDefault', true);

        $lists = collect($this->tasksAs('alice')->taskLists()->assertSucceeded()->json('list'));

        $ownInbox = $lists->first(
            static fn (array $row): bool => ($row['role'] ?? null) === 'inbox' && ($row['isDefault'] ?? false) === true
        );
        $this->assertIsArray($ownInbox);
        $this->assertSame(InboxTaskListProvisioner::URI, $ownInbox['id']);
        $this->assertFalse($ownInbox['isSharee']);

        $sharedInbox = $lists->first(
            static fn (array $row): bool => ($row['isSharee'] ?? false) === true && ($row['name'] ?? '') === InboxTaskListProvisioner::DISPLAY_NAME
        );
        $this->assertIsArray($sharedInbox);
        $this->assertTrue($sharedInbox['isSharee']);
        $this->assertNotSame('inbox', $sharedInbox['role']);
        $this->assertFalse($sharedInbox['isDefault']);
        $this->assertNull($sharedInbox['shareWith']);
        $this->assertFalse($sharedInbox['myRights']['mayShare']);
        $sharedInboxId = (string) $sharedInbox['id'];

        $this->tasksAs('bob')->updateTaskList(InboxTaskListProvisioner::URI, [
            'shareWith' => ['alice' => null],
        ])
            ->assertJsonPath('shareWith', null);

        $afterRevoke = collect($this->tasksAs('alice')->taskLists()->assertSucceeded()->json('list'));

        $ownInboxAfter = $afterRevoke->first(
            static fn (array $row): bool => ($row['role'] ?? null) === 'inbox' && ($row['isDefault'] ?? false) === true
        );
        $this->assertIsArray($ownInboxAfter);
        $this->assertSame(InboxTaskListProvisioner::URI, $ownInboxAfter['id']);
        $this->assertFalse($ownInboxAfter['isSharee']);

        $this->assertNull(
            $afterRevoke->first(
                static fn (array $row): bool => ($row['id'] ?? null) === $sharedInboxId
                    || (($row['isSharee'] ?? false) === true && ($row['name'] ?? '') === InboxTaskListProvisioner::DISPLAY_NAME)
            ),
            'Expected the shared Inbox to disappear after revoke',
        );
    }

    public function test_read_share_denies_task_create_update_and_delete(): void
    {
        $listId = $this->createPersonalList('bob', 'Read Only Share');
        $this->shareList('bob', $listId, 'alice', write: false);
        $sharedId = (string) $this->listNamed('alice', 'Read Only Share')['id'];

        $ownerTaskId = (string) $this->tasksAs('bob')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Owner task',
        ])
            ->assertSucceeded()
            ->json('id');

        $this->tasksAs('alice')->task($ownerTaskId)
            ->assertJsonPath('title', 'Owner task');

        $this->tasksAs('alice')->create([
            'taskListIds' => [$sharedId => true],
            'title' => 'Should fail',
        ])
            ->assertSetError('forbidden');

        $etag = $this->tasksAs('alice')->etag($ownerTaskId);

        $this->tasksAs('alice')->patch($ownerTaskId, ['title' => 'Hijacked'], $etag)
            ->assertSetError('forbidden');

        $this->tasksAs('alice')->delete($ownerTaskId, $etag)
            ->assertSetError('forbidden');
    }

    public function test_write_share_allows_task_create_update_and_delete(): void
    {
        $listId = $this->createPersonalList('bob', 'Write Share');
        $this->shareList('bob', $listId, 'alice', write: true);
        $sharedId = (string) $this->listNamed('alice', 'Write Share')['id'];

        $taskId = (string) $this->tasksAs('alice')->create([
            'taskListIds' => [$sharedId => true],
            'title' => 'Alice task',
        ])
            ->assertSucceeded()
            ->json('id');

        $this->tasksAs('alice')->patch($taskId, ['title' => 'Alice task edited'], $this->tasksAs('alice')->etag($taskId))
            ->assertJsonPath('title', 'Alice task edited');

        $this->tasksAs('alice')->delete($taskId, $this->tasksAs('alice')->etag($taskId))
            ->assertSucceeded();
    }

    public function test_owner_can_change_permission_and_revoke(): void
    {
        $listId = $this->createPersonalList('bob', 'Revoke Share');
        $this->shareList('bob', $listId, 'alice', write: false);

        $this->tasksAs('bob')->updateTaskList($listId, [
            'shareWith' => ['alice' => ['mayWriteAll' => true]],
        ])
            ->assertSucceeded();
        $this->assertTrue($this->listNamed('alice', 'Revoke Share')['myRights']['mayWrite']);

        $this->tasksAs('bob')->updateTaskList($listId, [
            'shareWith' => ['alice' => null],
        ])
            ->assertJsonPath('shareWith', null);

        $aliceNames = collect($this->tasksAs('alice')->taskLists()->assertSucceeded()->json('list'))
            ->pluck('name')
            ->all();
        $this->assertNotContains('Revoke Share', $aliceNames);
    }

    public function test_sharee_can_set_own_name_and_color(): void
    {
        $listId = $this->createPersonalList('bob', 'Color Share', '#6366f1');
        $this->shareList('bob', $listId, 'alice', write: false);
        $sharedId = (string) $this->listNamed('alice', 'Color Share')['id'];

        $this->tasksAs('alice')->updateTaskList($sharedId, [
            'name' => 'Family (mine)',
            'color' => '#ef4444',
        ])
            ->assertJsonPath('name', 'Family (mine)')
            ->assertJsonPath('color', '#ef4444');

        $owner = $this->tasksAs('bob')->taskList($listId)->assertSucceeded()->json();
        $this->assertSame('Color Share', $owner['name']);
        $this->assertSame('#6366f1', $owner['color']);
    }

    public function test_sharee_cannot_change_share_with_or_description(): void
    {
        $listId = $this->createPersonalList('bob', 'Locked Fields');
        $this->shareList('bob', $listId, 'alice', write: true);
        $sharedId = (string) $this->listNamed('alice', 'Locked Fields')['id'];

        $this->tasksAs('alice')->updateTaskList($sharedId, [
            'shareWith' => ['carol' => ['mayReadItems' => true]],
        ])
            ->assertSetError('forbidden');

        $this->tasksAs('alice')->updateTaskList($sharedId, [
            'description' => 'Hijacked',
        ])
            ->assertSetError('forbidden');
    }

    public function test_sharee_delete_dismisses_without_destroying_owner_list(): void
    {
        $listId = $this->createPersonalList('bob', 'Leave Me');
        $this->shareList('bob', $listId, 'alice', write: false);
        $shared = $this->listNamed('alice', 'Leave Me');
        $sharedId = (string) $shared['id'];
        $this->assertTrue($shared['myRights']['mayDelete']);

        $this->tasksAs('alice')->deleteTaskList($sharedId)
            ->assertSucceeded();

        $this->assertTrue(
            CalendarShareDismissal::query()->where('username', 'alice')->exists(),
            'Expected a share dismissal for alice',
        );

        $aliceNames = collect($this->tasksAs('alice')->taskLists()->assertSucceeded()->json('list'))
            ->pluck('name')
            ->all();
        $this->assertNotContains('Leave Me', $aliceNames);

        $owner = $this->tasksAs('bob')->taskList($listId)->assertSucceeded()->json();
        $this->assertSame('Leave Me', $owner['name']);
        $this->assertIsArray($owner['shareWith']['alice'] ?? null);
    }

    public function test_owner_can_share_personal_list_with_a_group(): void
    {
        $listId = $this->createPersonalList('bob', 'Group Share');

        $this->tasksAs('bob')->updateTaskList($listId, [
            'shareWith' => ['groups/'.self::TEAM => ['mayWriteAll' => true]],
        ])
            ->assertSucceeded();
        $grant = $this->tasksAs('bob')->taskList($listId)->assertSucceeded()->json('shareWith.groups/'.self::TEAM);
        $this->assertIsArray($grant);
        $this->assertTrue($grant['mayWrite']);

        $bobMatches = collect($this->tasksAs('bob')->taskLists()->assertSucceeded()->json('list'))
            ->where('name', 'Group Share');
        $this->assertCount(1, $bobMatches);
        $this->assertFalse((bool) $bobMatches->first()['isSharee']);

        $alice = Principal::forUsername('alice');
        $team = Principal::query()->where('uri', 'principals/groups/'.self::TEAM)->first();
        $this->assertNotNull($alice);
        $this->assertNotNull($team);
        $this->addPrincipalToGroup($team, $alice);

        $shared = $this->listNamed('alice', 'Group Share');
        $this->assertNotSame($listId, $shared['id']);
        $this->assertTrue($shared['isSharee']);
        $this->assertTrue($shared['myRights']['mayWrite']);
        $this->assertNull($shared['shareWith']);
    }

    public function test_read_group_share_cannot_write_tasks(): void
    {
        $listId = $this->createPersonalList('bob', 'Read Group Share');
        $this->shareList('bob', $listId, 'groups/'.self::TEAM, write: false);

        $alice = Principal::forUsername('alice');
        $team = Principal::query()->where('uri', 'principals/groups/'.self::TEAM)->first();
        $this->assertNotNull($alice);
        $this->assertNotNull($team);
        $this->addPrincipalToGroup($team, $alice);

        $sharedId = (string) $this->listNamed('alice', 'Read Group Share')['id'];
        $this->assertFalse($this->listNamed('alice', 'Read Group Share')['myRights']['mayWrite']);

        $this->tasksAs('alice')->create([
            'taskListIds' => [$sharedId => true],
            'title' => 'Group write should fail',
        ])
            ->assertSetError('forbidden');
    }

    public function test_group_member_not_manager_still_sees_group_list_as_owned_scope(): void
    {
        $listId = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $groupList = $this->tasksAs('bob')->taskList($listId)->assertSucceeded()->json();
        $this->assertSame('group', $groupList['scope']);
        $this->assertSame('group', $groupList['role']);
        $this->assertSame(self::TEAM, $groupList['groupSlug']);
        $this->assertFalse($groupList['isSharee']);
        $this->assertTrue($groupList['myRights']['mayWrite']);

        $ids = collect($this->tasksAs('bob')->taskLists()->assertSucceeded()->json('list'))
            ->pluck('id')
            ->all();
        $this->assertContains($listId, $ids);
    }

    public function test_inbox_still_cannot_be_deleted_after_share(): void
    {
        $this->tasksAs('bob')->updateTaskList(InboxTaskListProvisioner::URI, [
            'shareWith' => ['alice' => ['mayReadItems' => true]],
        ])
            ->assertSucceeded();

        $this->tasksAs('bob')->deleteTaskList(InboxTaskListProvisioner::URI)
            ->assertSetError('forbidden');
    }

    /**
     * @return array<string, array{0: bool, 1: bool}>
     */
    public static function overlappingSharesProvider(): array
    {
        return [
            'direct read, group write, group shared first' => [false, true],
            'direct read, group write, direct shared first' => [false, false],
            'direct write, group read, group shared first' => [true, true],
            'direct write, group read, direct shared first' => [true, false],
        ];
    }

    #[DataProvider('overlappingSharesProvider')]
    public function test_task_resolves_through_the_strongest_of_overlapping_shares(bool $directWrite, bool $groupFirst): void
    {
        // The owner shares with a Team, so must be in it (Epic #1915).
        $this->seedSharedTeam(self::TEAM, 'carol');
        $listId = $this->createPersonalList('carol', 'Overlap');
        $grants = [
            'groups/'.self::TEAM => ! $directWrite,
            'bob' => $directWrite,
        ];
        if (! $groupFirst) {
            $grants = array_reverse($grants, true);
        }
        foreach ($grants as $sharee => $write) {
            $this->shareList('carol', $listId, $sharee, write: $write);
        }
        $taskId = (string) $this->tasksAs('carol')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Carol task',
        ])
            ->assertSucceeded()
            ->json('id');

        $listed = $this->listNamed('bob', 'Overlap');
        $this->assertTrue($listed['myRights']['mayWrite']);
        $this->tasksAs('bob')->task($taskId)
            ->assertJsonPath('taskListId', (string) $listed['id']);

        $this->tasksAs('bob')->patch($taskId, ['title' => 'Edited'], $this->tasksAs('bob')->etag($taskId))
            ->assertJsonPath('title', 'Edited');

        $this->tasksAs('bob')->delete($taskId, $this->tasksAs('bob')->etag($taskId))
            ->assertSucceeded();
    }

    public function test_task_resolves_through_the_listed_instance_when_equal_shares_overlap(): void
    {
        // The owner shares with a Team, so must be in it (Epic #1915).
        $this->seedSharedTeam(self::TEAM, 'carol');
        $listId = $this->createPersonalList('carol', 'Equal');
        $this->shareList('carol', $listId, 'groups/'.self::TEAM, write: true);
        $this->shareList('carol', $listId, 'bob', write: true);
        $taskId = (string) $this->tasksAs('carol')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Carol task',
        ])
            ->assertSucceeded()
            ->json('id');

        $listed = $this->listNamed('bob', 'Equal');

        $this->tasksAs('bob')->task($taskId)
            ->assertJsonPath('taskListId', (string) $listed['id']);
    }

    private function createPersonalList(string $username, string $name, ?string $color = null): string
    {
        $payload = ['name' => $name];
        if ($color !== null) {
            $payload['color'] = $color;
        }

        return (string) $this->tasksAs($username)->createTaskList($payload)
            ->assertSucceeded()
            ->json('id');
    }

    private function shareList(string $owner, string $listId, string $sharee, bool $write): void
    {
        $rights = $write
            ? ['mayWriteAll' => true]
            : ['mayReadItems' => true];

        $this->tasksAs($owner)->updateTaskList($listId, [
            'shareWith' => [$sharee => $rights],
        ])
            ->assertSucceeded();
    }

    /**
     * @return array<string, mixed>
     */
    private function listNamed(string $username, string $name): array
    {
        $list = $this->tasksAs($username)->taskLists()->assertSucceeded()->json('list');
        $row = collect($list)->first(static fn (array $item): bool => ($item['name'] ?? '') === $name);
        $this->assertIsArray($row, "Expected {$username} to see task list {$name}");

        return $row;
    }
}
