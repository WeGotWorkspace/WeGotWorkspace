<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Support\WgwSettings;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class TasksAccessControlTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_guest_cannot_access_tasks_endpoints(): void
    {
        $this->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::TASKS],
            'methodCalls' => [['TaskList/get', ['accountId' => 'bob'], 'c0']],
        ])->assertUnauthorized();
        $this->getJson('/api/v1/tasks/items/some-task/text')->assertUnauthorized();
        $this->get('/api/v1/tasks/items/some-task/text?format=yjs')->assertUnauthorized();
        $this->putJson('/api/v1/tasks/items/some-task/text', [])->assertUnauthorized();
    }

    public function test_authenticated_user_can_access_tasks_when_enabled(): void
    {
        $bob = $this->tasksAs('bob');

        $bob->taskLists()->assertSucceeded();
        $bob->tasksIn(InboxTaskListProvisioner::URI)->assertSucceeded();
    }

    public function test_tasks_disabled_refuses_the_tasks_capability_and_text(): void
    {
        $this->setAppSetting(WgwSettings::TASKS_ENABLED, false);
        $token = $this->userBearerToken();
        $bob = $this->tasksAs('bob', $token);

        foreach ([$bob->taskLists(), $bob->tasksIn(InboxTaskListProvisioner::URI), $bob->create(['title' => 'x'])] as $refused) {
            $refused->assertSetError('urn:ietf:params:jmap:error:unknownCapability');
            $this->assertSame(400, $refused->httpStatus());
        }
        $this->withBearer($token)->getJson('/api/v1/tasks/items/some-task/text')->assertForbidden();
        $this->withBearer($token)->get('/api/v1/tasks/items/some-task/text?format=yjs')->assertForbidden();
        $this->withBearer($token)->putJson('/api/v1/tasks/items/some-task/text', [])->assertForbidden();
    }
}
