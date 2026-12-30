<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\JmapTaskState;
use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Services\Tasks\JmapTaskQuery;
use App\Services\Tasks\JmapTaskReader;
use App\Services\Tasks\TaskQueryIndex;
use Illuminate\Support\Facades\DB;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #3304: Task/query answers from the stored query index and Task/get
 * resolves its ids in one batch. Both answer exactly what reading every task
 * answered, follow writes, keep the access rules, and stay within a fixed
 * number of queries however many tasks there are.
 */
final class JmapTaskQueryIndexTest extends WgwDatabaseTestCase
{
    use TasksTestFixtures;

    private const INBOX = InboxTaskListProvisioner::URI;

    private const TEAM = 'team';

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $team = $this->seedWgwGroup('principals/groups/'.self::TEAM, 'Team');
        foreach (['bob', 'carol'] as $member) {
            $principal = Principal::forUsername($member);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($team, $principal);
        }
        $this->seedInboxTaskListFor('alice');
    }

    public function test_query_answers_what_reading_every_task_answers(): void
    {
        $this->seedVariedTasks();

        $sorts = [[]];
        foreach (JmapTaskQuery::SORTS as $property) {
            $sorts[] = [['property' => $property, 'isAscending' => true]];
            $sorts[] = [['property' => $property, 'isAscending' => false]];
        }
        $sorts[] = [['property' => 'progress', 'isAscending' => true], ['property' => 'due', 'isAscending' => false]];
        $sorts[] = [['property' => 'priority', 'isAscending' => false], ['property' => 'start', 'isAscending' => true]];
        $filters = [
            [],
            ['progress' => 'completed'],
            ['progress' => 'needs-action'],
            ['uid' => 'u-local'],
            ['uid' => 'b'],
            ['after' => '2026-04-01T00:00:00'],
            ['before' => '2026-04-01T00:00:00Z'],
            ['after' => '2026-03-01T00:00:00', 'before' => '2026-07-01T00:00:00'],
            ['inTaskList' => self::INBOX],
            ['inTaskList' => CalendarCollectionUris::groupTaskListApiId(self::TEAM)],
            ['inTaskList' => 'not-mine'],
        ];
        $windows = [[], ['position' => 2, 'limit' => 3], ['position' => -3], ['position' => 100, 'limit' => 5]];

        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $cases = [];
        foreach ($sorts as $sort) {
            foreach ($filters as $filter) {
                foreach (['Etc/UTC', 'Pacific/Auckland'] as $timeZone) {
                    foreach ($windows as $window) {
                        $cases[] = ['sort' => $sort, 'filter' => $filter, 'timeZone' => $timeZone] + $window;
                    }
                }
            }
        }
        $checked = 0;
        foreach (array_chunk($cases, JmapCapabilities::MAX_CALLS_IN_REQUEST) as $chunk) {
            $calls = array_map(static fn (array $args, int $n): array => ['Task/query', ['accountId' => 'bob'] + $args, "c{$n}"], $chunk, array_keys($chunk));
            $responses = $this->withBearer($this->issueBearerTokenFor('bob'))
                ->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls])
                ->assertOk()
                ->json('methodResponses');
            foreach ($chunk as $n => $args) {
                $this->assertSame('Task/query', $responses[$n][0], (string) json_encode($responses[$n][1]));
                $answer = $responses[$n][1];
                $this->assertSame(
                    $this->referenceWindow('bob', $args),
                    [$answer['ids'], $answer['total'], $answer['position']],
                    (string) json_encode($args),
                );
                $checked++;
            }
        }
        $this->assertGreaterThan(500, $checked);
    }

    public function test_get_by_ids_answers_what_reading_each_id_answers(): void
    {
        $this->seedVariedTasks();
        $reader = app(JmapTaskReader::class);
        $ids = array_column($this->call1('bob', 'Task/get', ['accountId' => 'bob'])['list'], 'id');
        $this->assertCount(11, $ids);
        // Unknown ids, a UID the file does not hold, and the bare id of a two-VTODO file.
        $asked = [...array_reverse($ids), 'missing', 'pair#zzz', 'pair', 'a#u-a'];

        foreach (['bob', 'carol', 'alice'] as $username) {
            $answer = $this->call1($username, 'Task/get', ['accountId' => $username, 'ids' => $asked]);
            $expected = [];
            $notFound = [];
            foreach ($asked as $id) {
                $task = $reader->task($username, $id);
                if ($task === null) {
                    $notFound[] = $id;
                } else {
                    $expected[] = $task;
                }
            }
            $this->assertSame($expected, $answer['list'], $username);
            $this->assertSame($notFound, $answer['notFound'], $username);
        }
    }

    public function test_query_follows_caldav_writes_and_deletes(): void
    {
        $this->seedTaskViaPdo('bob', 'early.ics', $this->ics('Early', 'u-early', "DUE:20260101T090000Z\r\n"));
        $this->seedTaskViaPdo('bob', 'late.ics', $this->ics('Late', 'u-late', "DUE:20261201T090000Z\r\n"));
        $byDue = ['sort' => [['property' => 'due', 'isAscending' => true]]];
        $this->assertSame(['early', 'late'], $this->ids('bob', $byDue));

        $this->updateTaskViaPdo('bob', 'early.ics', $this->ics('Early', 'u-early', "DUE:20270101T090000Z\r\n"));
        $this->assertSame(['late', 'early'], $this->ids('bob', $byDue));

        // A file that gains a second VTODO is read again: its ids change with it.
        $this->updateTaskViaPdo('bob', 'late.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
            ."BEGIN:VTODO\r\nUID:x\r\nSUMMARY:X\r\nEND:VTODO\r\nBEGIN:VTODO\r\nUID:y\r\nSUMMARY:Y\r\nEND:VTODO\r\nEND:VCALENDAR\r\n");
        $this->assertSame(['early', 'late#x', 'late#y'], $this->ids('bob', $byDue));

        $this->deleteTaskViaPdo('bob', 'early.ics');
        $this->assertSame(['late#x', 'late#y'], $this->ids('bob', $byDue));

        $this->assertSame(1, app(TaskQueryIndex::class)->prune());
        $this->assertSame(['late#x', 'late#y'], $this->ids('bob', $byDue));
    }

    public function test_a_query_page_records_state_rows_for_its_own_ids_only(): void
    {
        foreach (['a', 'b', 'c', 'd'] as $name) {
            $this->seedTaskViaPdo('bob', "{$name}.ics", $this->ics(strtoupper($name), "u-{$name}"));
        }

        $page = $this->call1('bob', 'Task/query', ['accountId' => 'bob', 'position' => 1, 'limit' => 2]);
        $this->assertSame(['b', 'c'], $page['ids']);
        $this->assertSame(4, $page['total']);

        $rows = JmapTaskState::query()->where('username', 'bob')->orderBy('task_id')->get();
        $this->assertSame(['b', 'c'], $rows->pluck('task_id')->all());
        $this->assertSame([self::INBOX, self::INBOX], $rows->pluck('task_list_id')->all());
        $etags = $rows->pluck('etag')->all();
        $read = $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => ['b', 'c']])['list'];
        $this->assertSame(array_column($read, 'wgw:etag'), $etags);
    }

    public function test_access_rules_hold_for_a_user_without_access_to_one_list(): void
    {
        // Bob may share with Alice through a Team they are both in; Carol is not in it.
        $this->seedSharedTeam('colleagues', 'alice', 'bob');
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $projects = (string) $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'create' => ['n' => ['name' => 'Projects']]])['created']['n']['id'];
        $created = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'create' => [
            'inbox' => ['taskListIds' => [self::INBOX => true], 'title' => 'Inbox task'],
            'team' => ['taskListIds' => [$team => true], 'title' => 'Team task'],
            'project' => ['taskListIds' => [$projects => true], 'title' => 'Project task'],
        ]])['created'];
        $inboxId = (string) $created['inbox']['id'];
        $teamId = (string) $created['team']['id'];
        $projectId = (string) $created['project']['id'];
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$projects => ['shareWith' => ['alice' => ['mayReadItems' => true, 'mayWrite' => false]]]]]);
        $all = [$inboxId, $teamId, $projectId];

        // Bob sees all three.
        $this->assertEqualsCanonicalizing($all, $this->ids('bob', []));
        $this->assertSame([], $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => $all])['notFound']);

        // Carol is in the Team, not on Bob's Inbox or his shared list.
        $this->assertSame([$teamId], $this->ids('carol', []));
        $carol = $this->call1('carol', 'Task/get', ['accountId' => 'carol', 'ids' => $all]);
        $this->assertSame([$teamId], array_column($carol['list'], 'id'));
        $this->assertSame([$inboxId, $projectId], $carol['notFound']);
        $this->assertSame([], $this->ids('carol', ['filter' => ['inTaskList' => $projects]]));

        // Alice reads the shared list through her copy, and nothing else of Bob's.
        $aliceCopy = $this->listIdNamed('alice', 'Projects');
        $this->assertSame([$projectId], $this->ids('alice', []));
        $alice = $this->call1('alice', 'Task/get', ['accountId' => 'alice', 'ids' => $all]);
        $this->assertSame([$projectId], array_column($alice['list'], 'id'));
        $this->assertSame([$aliceCopy => true], $alice['list'][0]['taskListIds']);
        $this->assertSame([$inboxId, $teamId], $alice['notFound']);

        // Once Alice dismisses her copy, neither method reaches the list.
        $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'destroy' => [$aliceCopy]]);
        $this->assertSame([], $this->ids('alice', []));
        $this->assertSame($all, $this->call1('alice', 'Task/get', ['accountId' => 'alice', 'ids' => $all])['notFound']);
    }

    public function test_task_get_on_many_ids_stays_within_a_fixed_number_of_queries(): void
    {
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $ids = [];
        for ($n = 0; $n < 150; $n++) {
            $ids[] = $this->seedTaskViaPdo('bob', "task-{$n}.ics", $this->ics("Task {$n}", "u-{$n}", 'DUE:202606'.sprintf('%02d', $n % 28 + 1)."T090000Z\r\n"));
        }
        $teamIds = array_values(array_map(
            static fn (array $task): string => (string) $task['id'],
            $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'create' => array_combine(
                array_map(static fn (int $n): string => "t{$n}", range(0, 49)),
                array_map(static fn (int $n): array => ['taskListIds' => [$team => true], 'title' => "Team {$n}"], range(0, 49)),
            )])['created'],
        ));
        $few = array_merge(array_slice($ids, 0, 5), array_slice($teamIds, 0, 5));
        $many = array_merge($ids, $teamIds);

        [$fewQueries, $fewAnswer] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [...$few, 'missing']]));
        [$manyQueries, $manyAnswer] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [...$many, 'missing']]));

        $this->assertCount(10, $fewAnswer['list']);
        $this->assertCount(200, $manyAnswer['list']);
        $this->assertSame(['missing'], $manyAnswer['notFound']);
        $this->assertSame($many, array_column($manyAnswer['list'], 'id'));
        // 20 times the ids, a handful more queries at most (the state rows are written in chunks).
        $this->assertLessThanOrEqual($fewQueries + 2, $manyQueries, "few: {$fewQueries}, many: {$manyQueries}");
        $this->assertLessThanOrEqual(60, $manyQueries);

        // Read again: the state rows are there, so the count does not grow at all.
        [$again] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [...$many, 'missing']]));
        [$againFew] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [...$few, 'missing']]));
        $this->assertSame($againFew, $again);
    }

    public function test_a_query_page_stays_within_a_fixed_number_of_queries(): void
    {
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        for ($n = 0; $n < 30; $n++) {
            $this->seedTaskViaPdo('bob', "task-{$n}.ics", $this->ics("Task {$n}", "u-{$n}"));
        }
        $args = ['accountId' => 'bob', 'sort' => [['property' => 'id', 'isAscending' => true]], 'position' => 10, 'limit' => 10];
        // The first query reads the new tasks into the index.
        $this->call1('bob', 'Task/query', $args);
        [$small] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/query', $args));

        for ($n = 30; $n < 400; $n++) {
            $this->seedTaskViaPdo('bob', "task-{$n}.ics", $this->ics("Task {$n}", "u-{$n}"));
        }
        $this->call1('bob', 'Task/query', $args);
        [$large, $answer] = $this->countQueries(fn (): array => $this->call1('bob', 'Task/query', $args));

        $this->assertSame(400, $answer['total']);
        $this->assertCount(10, $answer['ids']);
        $this->assertSame($small, $large, "30 tasks: {$small}, 400 tasks: {$large}");
        $this->assertLessThanOrEqual(60, $large);
    }

    /**
     * Inbox and Team tasks of every shape the stored columns read: UTC,
     * local and date-only times, a task time zone, priorities, sort orders,
     * progress, percent complete, created and updated, and a file of two VTODOs.
     */
    private function seedVariedTasks(): void
    {
        $this->seedTaskViaPdo('bob', 'a.ics', $this->ics('Buy milk', 'u-a', "STATUS:COMPLETED\r\nDUE:20260601T090000Z\r\nPRIORITY:5\r\nPERCENT-COMPLETE:100\r\n"));
        $this->seedTaskViaPdo('bob', 'b.ics', $this->ics('Call Anna', 'u-b', "DUE:20260301T090000Z\r\nPRIORITY:1\r\nX-APPLE-SORT-ORDER:20\r\nCREATED:20250101T000000Z\r\n"));
        $this->seedTaskViaPdo('bob', 'c.ics', $this->ics('No date', 'u-c', "PRIORITY:0\r\nX-APPLE-SORT-ORDER:10\r\n"));
        $this->seedTaskViaPdo('bob', 'local.ics', $this->ics('Local', 'u-local', "DTSTART;TZID=Europe/Amsterdam:20260401T080000\r\nDUE;TZID=Europe/Amsterdam:20260401T170000\r\nSTATUS:IN-PROCESS\r\nPERCENT-COMPLETE:40\r\n"));
        $this->seedTaskViaPdo('bob', 'floating.ics', $this->ics('Floating', 'u-floating', "DUE:20260401T120000\r\nLAST-MODIFIED:20260102T000000Z\r\n"));
        $this->seedTaskViaPdo('bob', 'allday.ics', $this->ics('All day', 'u-allday', "DTSTART;VALUE=DATE:20260315\r\nDUE;VALUE=DATE:20260316\r\nSTATUS:CANCELLED\r\nPRIORITY:9\r\n"));
        $this->seedTaskViaPdo('bob', 'pair.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
            ."BEGIN:VTODO\r\nUID:b\r\nSUMMARY:Second\r\nDUE:20260501T000000Z\r\nEND:VTODO\r\n"
            ."BEGIN:VTODO\r\nUID:a\r\nSUMMARY:First\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\nEND:VCALENDAR\r\n");
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'create' => [
            't1' => ['taskListIds' => [$team => true], 'title' => 'Team one', 'due' => '2026-05-01T10:00:00', 'timeZone' => 'America/New_York', 'priority' => 3],
            't2' => ['taskListIds' => [$team => true], 'title' => 'Team two', 'progress' => 'completed', 'start' => '2026-02-01T10:00:00'],
            't3' => ['taskListIds' => [$team => true], 'title' => 'Team three'],
        ]]);
    }

    /**
     * What Task/query answered before #3304: every task of every matching
     * list, read in full, then filtered, sorted and cut.
     *
     * @param  array<string, mixed>  $args
     * @return array{0: list<string>, 1: int, 2: int} ids, total, position
     */
    private function referenceWindow(string $username, array $args): array
    {
        $reader = app(JmapTaskReader::class);
        /** @var array<string, mixed> $filter */
        $filter = $args['filter'];
        $query = JmapTaskQuery::fromArgs($args, $filter);
        $lists = array_keys($reader->lists($username));
        $listIds = isset($filter['inTaskList']) ? array_intersect([$filter['inTaskList']], $lists) : $lists;
        $tasks = [];
        foreach ($listIds as $taskListId) {
            array_push($tasks, ...$reader->tasksInList($username, (string) $taskListId));
        }
        $ids = $query->ids($tasks);
        $position = (int) ($args['position'] ?? 0);
        if ($position < 0) {
            $position = max(0, count($ids) + $position);
        }

        return [array_slice($ids, $position, $args['limit'] ?? null), count($ids), $position];
    }

    /**
     * @param  callable(): array<string, mixed>  $run
     * @return array{0: int, 1: array<string, mixed>}
     */
    private function countQueries(callable $run): array
    {
        DB::connection('wgw')->flushQueryLog();
        DB::flushQueryLog();
        DB::connection('wgw')->enableQueryLog();
        DB::enableQueryLog();
        $answer = $run();
        // Both names can be one connection (tests): count its queries once.
        $queries = count(DB::connection('wgw')->getQueryLog());
        if (DB::connection('wgw') !== DB::connection()) {
            $queries += count(DB::getQueryLog());
        }
        DB::connection('wgw')->disableQueryLog();
        DB::disableQueryLog();

        return [$queries, $answer];
    }

    private function deleteTaskViaPdo(string $username, string $objectUri): void
    {
        $caldav = app(WgwCalendarBackendFactory::class)->calBackend();
        foreach ($caldav->getCalendarsForUser('principals/'.$username) as $calendar) {
            if (($calendar['uri'] ?? '') === self::INBOX) {
                $caldav->deleteCalendarObject($calendar['id'], $objectUri);

                return;
            }
        }
        $this->fail('No Inbox for '.$username);
    }

    private function listIdNamed(string $username, string $name): string
    {
        foreach ($this->call1($username, 'TaskList/get', ['accountId' => $username])['list'] as $list) {
            if (($list['name'] ?? null) === $name) {
                return (string) $list['id'];
            }
        }
        $this->fail("{$username} has no list named {$name}");
    }

    /**
     * @param  array<string, mixed>  $args
     * @return list<string>
     */
    private function ids(string $username, array $args): array
    {
        return $this->call1($username, 'Task/query', ['accountId' => $username] + $args)['ids'];
    }

    private function ics(string $summary, string $uid, string $extra = ''): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:{$uid}\r\nSUMMARY:{$summary}\r\n{$extra}END:VTODO\r\nEND:VCALENDAR\r\n";
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function call1(string $user, string $method, array $args): array
    {
        $response = $this->withBearer($this->issueBearerTokenFor($user))
            ->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => [[$method, $args, 'c0']]])
            ->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), json_encode($response->json('methodResponses.0.1')) ?: '');

        return (array) $response->json('methodResponses.0.1');
    }
}
