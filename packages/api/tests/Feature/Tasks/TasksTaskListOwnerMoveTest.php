<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use Tests\Support\GroupCollectionOwnerMoves;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Task list owner moves over TaskList/set `wgw:groupSlug`: only a team admin
 * moves a Team task list out of its Team or into it (#2278). The same cases as
 * {@see GroupCollectionOwnerMoves}, which notebooks and chat channels run over REST.
 */
final class TasksTaskListOwnerMoveTest extends WgwDatabaseTestCase
{
    use GroupCollectionOwnerMoves;
    use TasksOverJmap;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedGroupCollectionOwnerMoves();
    }

    public function test_only_a_team_admin_moves_a_group_task_list_out_of_its_group(): void
    {
        $alice = $this->tasksAs('alice');
        $bob = $this->tasksAs('bob');
        $id = (string) $alice->createTaskList(['name' => 'Crew things', 'groupSlug' => self::MOVE_GROUP])
            ->assertSucceeded()
            ->json('id');

        foreach ([null, self::MOVE_OTHER_GROUP] as $target) {
            $refused = $bob->updateTaskList($id, ['groupSlug' => $target])->assertSetError('forbidden');
            $this->assertSame(self::MOVE_ADMIN_ONLY, $refused->error()['description'] ?? null);
        }
        $bob->updateTaskList($id, ['name' => 'Crew renamed', 'groupSlug' => self::MOVE_GROUP])
            ->assertJsonPath('name', 'Crew renamed');
        $bob->taskList($id)
            ->assertJsonPath('scope', 'group')
            ->assertJsonPath('groupSlug', self::MOVE_GROUP);

        $alice->updateTaskList($id, ['groupSlug' => null])
            ->assertJsonPath('scope', 'personal')
            ->assertJsonPath('groupSlug', null);
        $bob->taskList($id)->assertSetError('notFound');
    }

    public function test_only_a_team_admin_moves_a_personal_task_list_into_a_group(): void
    {
        $alice = $this->tasksAs('alice');
        $bob = $this->tasksAs('bob');
        $id = (string) $bob->createTaskList(['name' => 'Mine'])->assertSucceeded()->json('id');
        $refused = $bob->updateTaskList($id, ['groupSlug' => self::MOVE_GROUP])->assertSetError('forbidden');
        $this->assertSame('Only a team admin can add a collection to a team.', $refused->error()['description'] ?? null);
        $bob->taskList($id)->assertJsonPath('scope', 'personal');

        $id = (string) $alice->createTaskList(['name' => 'Hers'])->assertSucceeded()->json('id');
        $alice->updateTaskList($id, ['groupSlug' => self::MOVE_GROUP])
            ->assertJsonPath('scope', 'group')
            ->assertJsonPath('groupSlug', self::MOVE_GROUP);
    }
}
