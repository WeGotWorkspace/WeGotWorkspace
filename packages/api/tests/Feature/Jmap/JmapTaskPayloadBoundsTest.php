<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Services\VObject\VObjectPayloadGuard;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Task payload bounds over JMAP (#3170 chunk C), as JmapCalendarPayloadBoundsTest
 * for CalendarEvent: an oversized write is tooLarge, an over-cap stored object
 * is notFound in get and missing from query, and the get/set object bounds hold.
 */
final class JmapTaskPayloadBoundsTest extends WgwDatabaseTestCase
{
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_an_oversized_task_set_is_too_large(): void
    {
        $overrides = [];
        for ($day = 1; $day <= 200; $day++) {
            $overrides[sprintf('2026-%02d-%02dT09:00:00', intdiv($day - 1, 28) + 1, ($day - 1) % 28 + 1)] = ['title' => str_repeat('x', 4000)];
        }
        $response = $this->jmap([['Task/set', ['accountId' => 'bob', 'create' => ['k0' => [
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Big',
            'start' => '2026-01-01T09:00:00',
            'recurrenceRules' => [['@type' => 'RecurrenceRule', 'frequency' => 'daily']],
            'recurrenceOverrides' => $overrides,
        ]]], 'c0']])->assertOk();

        $this->assertSame('tooLarge', $response->json('methodResponses.0.1.notCreated.k0.type'));
        $this->assertStringContainsString((string) VObjectPayloadGuard::MAX_ICS_BYTES, (string) $response->json('methodResponses.0.1.notCreated.k0.description'));
    }

    public function test_an_over_cap_object_is_not_found_in_get_and_missing_from_query(): void
    {
        $normal = $this->seedTaskViaPdo('bob', 'normal.ics', $this->sampleTodoIcs('FindMe', 'normal'));
        $chunks = [];
        for ($i = 0; $i <= VObjectPayloadGuard::MAX_ICALENDAR_COMPONENTS; $i++) {
            $chunks[] = "BEGIN:VTODO\r\nUID:over-{$i}\r\nSUMMARY:FindMe\r\nEND:VTODO";
        }
        $overCap = $this->seedTaskViaPdo('bob', 'over-cap.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n".implode("\r\n", $chunks)."\r\nEND:VCALENDAR\r\n");

        $query = $this->jmap([['Task/query', ['accountId' => 'bob', 'filter' => ['title' => 'FindMe']], 'q0']])->assertOk();
        $this->assertSame([$normal], $query->json('methodResponses.0.1.ids'));

        $get = $this->jmap([['Task/get', ['accountId' => 'bob', 'ids' => [$normal, $overCap]], 'g0']])->assertOk();
        $this->assertSame([$normal], array_column((array) $get->json('methodResponses.0.1.list'), 'id'));
        $this->assertSame([$overCap], $get->json('methodResponses.0.1.notFound'));
        $all = $this->jmap([['Task/get', ['accountId' => 'bob'], 'g1']])->assertOk();
        $this->assertSame([$normal], array_column((array) $all->json('methodResponses.0.1.list'), 'id'));
    }

    public function test_get_and_set_object_bounds_are_request_too_large(): void
    {
        $ids = array_map(static fn (int $i): string => 'id'.$i, range(0, JmapCapabilities::MAX_OBJECTS_IN_GET));
        $this->jmap([['Task/get', ['accountId' => 'bob', 'ids' => $ids], 'g0']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.1.type', 'requestTooLarge');

        $this->jmap([['Task/set', ['accountId' => 'bob', 'destroy' => array_map(static fn (int $i): string => 'id'.$i, range(0, JmapCapabilities::MAX_OBJECTS_IN_SET))], 's0']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.1.type', 'requestTooLarge');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(array $calls): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor('bob'))
            ->postJson('/api/v1/jmap', ['using' => [JmapCapabilities::CORE, JmapCapabilities::TASKS], 'methodCalls' => $calls]);
    }
}
