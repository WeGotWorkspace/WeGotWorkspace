<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\GuestIdentity;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #3170 chunk B: an invited guest keeps the tasks capability (Project
 * collaborators use Tasks) but may not create a list of their own; and the
 * TaskNotification methods answer empty.
 */
final class JmapTasksGuestAndNotificationTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use GuestTestFixtures;

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    private GuestIdentity $guest;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->guest = $this->seedGuest();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_guest_keeps_tasks_but_may_not_create_a_task_list(): void
    {
        $this->assertNotContains(JmapCapabilities::TASKS, ExternalUserGate::EXCLUDED_JMAP_CAPABILITIES);
        $token = $this->guestBearerToken($this->guest);
        $session = $this->withBearer($token)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::TASKS, (array) $session->json('capabilities'));
        $account = (array) $session->json('accounts.'.$this->guest->username.'.accountCapabilities');
        $this->assertFalse($account[JmapCapabilities::TASKS]['mayCreateTaskList']);
        $this->assertSame(1, $account[JmapCapabilities::TASKS]['maxTaskListsPerTask']);

        $response = $this->jmap($token, [
            ['TaskList/get', ['accountId' => $this->guest->username], 'g'],
            ['TaskList/set', ['accountId' => $this->guest->username, 'create' => ['n1' => ['name' => 'Mine']]], 's'],
        ])->assertOk();
        $this->assertSame([], $response->json('methodResponses.0.1.list'));
        $this->assertSame('forbidden', $response->json('methodResponses.1.1.notCreated.n1.type'));

        // A member is told they may.
        $member = $this->withBearer($this->issueBearerTokenFor('bob'))->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertTrue($member->json('accounts.bob.accountCapabilities')[JmapCapabilities::TASKS]['mayCreateTaskList']);
    }

    public function test_task_notification_methods_answer_empty(): void
    {
        $response = $this->jmap($this->issueBearerTokenFor('bob'), [
            ['TaskNotification/get', ['accountId' => 'bob', 'ids' => ['n1']], 'a'],
            ['TaskNotification/get', ['accountId' => 'bob'], 'b'],
            ['TaskNotification/changes', ['accountId' => 'bob', 'sinceState' => '0'], 'c'],
            ['TaskNotification/query', ['accountId' => 'bob', 'filter' => ['type' => 'created'], 'sort' => [['property' => 'created', 'isAscending' => false]]], 'd'],
            ['TaskNotification/queryChanges', ['accountId' => 'bob', 'sinceQueryState' => '0'], 'e'],
            ['TaskNotification/set', ['accountId' => 'bob', 'destroy' => ['n1'], 'update' => ['n2' => ['type' => 'x']], 'create' => ['k' => []]], 'f'],
            ['TaskNotification/changes', ['accountId' => 'bob', 'sinceState' => 'old'], 'g'],
        ])->assertOk();

        $this->assertSame(['n1'], $response->json('methodResponses.0.1.notFound'));
        $this->assertSame([], $response->json('methodResponses.0.1.list'));
        $this->assertSame([], $response->json('methodResponses.1.1.list'));
        $this->assertSame('0', $response->json('methodResponses.1.1.state'));
        $this->assertSame([], $response->json('methodResponses.2.1.created'));
        $this->assertFalse($response->json('methodResponses.2.1.hasMoreChanges'));
        $this->assertSame([], $response->json('methodResponses.3.1.ids'));
        $this->assertSame(0, $response->json('methodResponses.3.1.total'));
        $this->assertSame([], $response->json('methodResponses.4.1.added'));
        $this->assertSame('notFound', $response->json('methodResponses.5.1.notDestroyed.n1.type'));
        $this->assertSame('notFound', $response->json('methodResponses.5.1.notUpdated.n2.type'));
        $this->assertSame('forbidden', $response->json('methodResponses.5.1.notCreated.k.type'));
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.6.1.type'));
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(string $token, array $calls): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls]);
    }
}
