<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Services\Tasks\InboxTaskListProvisioner;
use App\Support\WgwSettings;
use Tests\Support\CalDavCollectionSharingInterop;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * CalDAV calendarserver-sharing ↔ REST shareWith interop for VTODO collections
 * (Task #650 / Chunk B). Shared cases live in {@see CalDavCollectionSharingInterop}.
 */
final class TasksCalDavSharingTest extends WgwDatabaseTestCase
{
    use CalDavCollectionSharingInterop;
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->setAppSetting(WgwSettings::CALENDAR_ENABLED, true);
        $this->seedInboxTaskListFor('alice');
        $this->setUpCalDavSharingInterop();
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function calDavSharingComponentSet(): string
    {
        return 'VTODO';
    }

    protected function optionsCollectionUri(string $username): string
    {
        return InboxTaskListProvisioner::URI;
    }

    protected function createSharingCollection(string $username, string $name, string $uri): string
    {
        // TaskList/set picks the id from the name; the URIs callers pass are those slugs.
        $id = (string) $this->tasksAs($username)->createTaskList(['name' => $name])->assertSucceeded()->json('id');
        $this->assertSame($uri, $id);

        return $id;
    }

    protected function shareCollectionViaApp(string $owner, string $collectionId, string $sharee, bool $write): void
    {
        $rights = $write
            ? ['mayWriteAll' => true]
            : ['mayReadItems' => true];

        $this->tasksAs($owner)->updateTaskList($collectionId, [
            'shareWith' => [$sharee => $rights],
        ])
            ->assertSucceeded();
    }

    protected function revokeCollectionViaApp(string $owner, string $collectionId, string $sharee): void
    {
        $this->tasksAs($owner)->updateTaskList($collectionId, [
            'shareWith' => [$sharee => null],
        ])
            ->assertSucceeded();
    }

    protected function ownerCollectionShareWith(string $username, string $collectionId): ?array
    {
        $shareWith = $this->tasksAs($username)->taskList($collectionId)
            ->assertSucceeded()
            ->json('shareWith');

        return is_array($shareWith) ? $shareWith : null;
    }

    protected function collectionNamedForViewer(string $username, string $name): array
    {
        $list = $this->tasksAs($username)->taskLists()->assertSucceeded()->json('list');
        $row = collect($list)->first(static fn (array $item): bool => ($item['name'] ?? '') === $name);
        $this->assertIsArray($row, "Expected {$username} to see task list {$name}");

        return $row;
    }

    protected function collectionNamesForViewer(string $username): array
    {
        $list = $this->tasksAs($username)->taskLists()->assertSucceeded()->json('list');

        return array_values(array_map(
            static fn (array $row): string => (string) $row['name'],
            $list,
        ));
    }

    protected function sharingObjectIcs(string $summary): string
    {
        return $this->sampleTodoIcs($summary);
    }
}
