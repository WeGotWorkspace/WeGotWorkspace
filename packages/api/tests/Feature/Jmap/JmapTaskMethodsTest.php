<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\CalendarObject;
use App\Models\CollabEpoch;
use App\Models\CollabUpdateLogEntry;
use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #3170 chunk C: Task/get|changes|set|query|queryChanges
 * (draft-ietf-jmap-tasks-07) with per-task changes, state rows and `wgw:etag` concurrency.
 */
final class JmapTaskMethodsTest extends WgwDatabaseTestCase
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
    }

    public function test_get_returns_the_07_shape_with_an_etag_and_not_found(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'one.ics', $this->ics('One', 'u-one', "STATUS:IN-PROCESS\r\nPERCENT-COMPLETE:30\r\nCATEGORIES:home\r\n"));

        $all = $this->call1('bob', 'Task/get', ['accountId' => 'bob']);
        $this->assertSame([$id], array_column($all['list'], 'id'));
        $task = $all['list'][0];
        $this->assertSame([self::INBOX => true], $task['taskListIds']);
        $this->assertSame('in-process', $task['progress']);
        $this->assertSame(30, $task['percentComplete']);
        $this->assertSame(['home' => true], $task['keywords']);
        $this->assertFalse($task['useDefaultAlerts']);
        $this->assertMatchesRegularExpression('/^"[^"]+"$/', $task['wgw:etag']);
        foreach (['taskListId', 'workflowStatus', 'categories', 'etag', 'icsProps'] as $restOnly) {
            $this->assertArrayNotHasKey($restOnly, $task);
        }

        $byId = $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id, 'missing'], 'properties' => ['title']]);
        $this->assertSame(['missing'], $byId['notFound']);
        $this->assertEqualsCanonicalizing(['id', 'title'], array_keys($byId['list'][0]));
        $this->assertSame($all['state'], $byId['state']);
        $this->assertSame($all['state'], $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []])['state']);

        // Carol cannot see Bob's Inbox task.
        $this->assertSame([$id], $this->call1('carol', 'Task/get', ['accountId' => 'carol', 'ids' => [$id]])['notFound']);
    }

    public function test_one_edit_is_exactly_one_updated_id_and_a_destroy_is_destroyed(): void
    {
        $edited = $this->seedTaskViaPdo('bob', 'edited.ics', $this->ics('Edited', 'u-edited'));
        $kept = $this->seedTaskViaPdo('bob', 'kept.ics', $this->ics('Kept', 'u-kept'));
        $gone = $this->seedTaskViaPdo('bob', 'gone.ics', $this->ics('Gone', 'u-gone'));
        $since = $this->call1('bob', 'Task/get', ['accountId' => 'bob'])['state'];

        $set = $this->call1('bob', 'Task/set', [
            'accountId' => 'bob',
            'ifInState' => $since,
            'create' => ['n1' => ['taskListIds' => [self::INBOX => true], 'title' => 'New one']],
            'update' => [$edited => ['progress' => 'completed', 'keywords/errand' => true]],
            'destroy' => [$gone],
        ]);
        $this->assertSame($since, $set['oldState']);
        $this->assertNotSame($since, $set['newState']);
        $this->assertSame([], $set['notUpdated'], json_encode($set['notUpdated']) ?: '');
        $created = $set['created']['n1']['id'];
        $this->assertIsString($set['updated'][$edited]['wgw:etag']);
        $this->assertSame([$gone], $set['destroyed']);

        $changes = $this->call1('bob', 'Task/changes', ['accountId' => 'bob', 'sinceState' => $since]);
        $this->assertSame([$created], $changes['created']);
        $this->assertSame([$edited], $changes['updated']);
        $this->assertSame([$gone], $changes['destroyed']);
        $this->assertFalse($changes['hasMoreChanges']);
        $this->assertSame($set['newState'], $changes['newState']);
        $this->assertNotContains($kept, array_merge($changes['created'], $changes['updated'], $changes['destroyed']));

        $task = $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$edited]])['list'][0];
        $this->assertSame('completed', $task['progress']);
        $this->assertSame(['errand' => true], $task['keywords']);
        $this->assertSame($set['updated'][$edited]['wgw:etag'], $task['wgw:etag']);

        $none = $this->call1('bob', 'Task/changes', ['accountId' => 'bob', 'sinceState' => $changes['newState']]);
        $this->assertSame([[], [], []], [$none['created'], $none['updated'], $none['destroyed']]);
    }

    public function test_a_caldav_edit_shows_up_in_changes(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'dav.ics', $this->ics('Dav', 'u-dav'));
        $since = $this->call1('bob', 'Task/get', ['accountId' => 'bob'])['state'];
        $this->updateTaskViaPdo('bob', 'dav.ics', $this->ics('Dav edited', 'u-dav'));

        $this->assertSame([$id], $this->call1('bob', 'Task/changes', ['accountId' => 'bob', 'sinceState' => $since])['updated']);
    }

    public function test_if_in_state_mismatch_is_a_state_mismatch(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'guarded.ics', $this->ics('Guarded', 'u-guarded'));

        $this->jmap('bob', [['Task/set', ['accountId' => 'bob', 'ifInState' => 'stale', 'update' => [$id => ['title' => 'x']]], 'c0']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'stateMismatch');
    }

    public function test_a_stale_if_match_refuses_only_that_id(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'guarded.ics', $this->ics('Guarded', 'u-guarded'));
        $other = $this->seedTaskViaPdo('bob', 'other.ics', $this->ics('Other', 'u-other'));
        $read = $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id, $other]])['list'];
        $etags = array_column($read, 'wgw:etag', 'id');

        // A write in between makes the client's etag stale; the other id still applies.
        $this->updateTaskViaPdo('bob', 'guarded.ics', $this->ics('Changed elsewhere', 'u-guarded'));
        $set = $this->call1('bob', 'Task/set', [
            'accountId' => 'bob',
            'wgw:ifMatch' => $etags,
            'update' => [$id => ['title' => 'Mine'], $other => ['title' => 'Other mine']],
        ]);
        $fresh = $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0];
        $this->assertSame('wgw:etagMismatch', $set['notUpdated'][$id]['type']);
        $this->assertSame($fresh['wgw:etag'], $set['notUpdated'][$id]['wgw:etag']);
        $this->assertNotSame($etags[$id], $fresh['wgw:etag']);
        $this->assertSame('Changed elsewhere', $fresh['title']);
        $this->assertArrayHasKey($other, $set['updated']);

        // A patch that changes nothing still answers a stale etag.
        $noop = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'wgw:ifMatch' => [$id => $etags[$id]], 'update' => [$id => ['title' => 'Changed elsewhere']]]);
        $this->assertSame('wgw:etagMismatch', $noop['notUpdated'][$id]['type']);

        $ok = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'wgw:ifMatch' => [$id => $fresh['wgw:etag']], 'update' => [$id => ['title' => 'Mine']]]);
        $this->assertArrayHasKey($id, $ok['updated']);

        // Destroy: the same check, per id.
        $stale = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'wgw:ifMatch' => [$id => $fresh['wgw:etag']], 'destroy' => [$id]]);
        $this->assertSame('wgw:etagMismatch', $stale['notDestroyed'][$id]['type']);
        $this->assertSame($ok['updated'][$id]['wgw:etag'], $stale['notDestroyed'][$id]['wgw:etag']);
        $gone = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'wgw:ifMatch' => [$id => $ok['updated'][$id]['wgw:etag']], 'destroy' => [$id]]);
        $this->assertSame([$id], $gone['destroyed']);

        // Ids that are not listed apply without a check.
        $this->assertArrayHasKey($other, $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$other => ['title' => 'Unguarded']]])['updated']);

        $this->jmap('bob', [['Task/set', ['accountId' => 'bob', 'wgw:ifMatch' => ['x'], 'update' => []], 'c0']])
            ->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
    }

    public function test_a_task_list_ids_patch_moves_the_task(): void
    {
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $id = $this->seedTaskViaPdo('bob', 'mover.ics', $this->ics('Mover', 'u-mover'));
        $since = $this->call1('bob', 'Task/get', ['accountId' => 'bob'])['state'];

        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['taskListIds' => [$team => true]]]]);
        $this->assertArrayHasKey($id, $set['updated'], json_encode($set['notUpdated']) ?: '');

        $this->assertSame([$team => true], $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0]['taskListIds']);
        $changes = $this->call1('bob', 'Task/changes', ['accountId' => 'bob', 'sinceState' => $since]);
        // The id is stable across a move, so the client that holds it sees an update.
        $this->assertContains($id, $changes['updated']);
        $this->assertNotContains($id, $changes['created']);
        $this->assertNotContains($id, $changes['destroyed']);

        // Carol shares the Team list and sees the moved task.
        $this->call1('carol', 'TaskList/get', ['accountId' => 'carol']);
        $this->assertSame([], $this->call1('carol', 'Task/get', ['accountId' => 'carol', 'ids' => [$id]])['notFound']);
    }

    public function test_a_move_and_a_destroy_drop_the_tasks_collab_log(): void
    {
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $mover = $this->seedTaskViaPdo('bob', 'mover.ics', $this->ics('Mover', 'u-mover'));
        $gone = $this->seedTaskViaPdo('bob', 'gone.ics', $this->ics('Gone', 'u-gone'));
        $log = app(CollabUpdateLog::class);
        foreach (['mover.ics' => 'u-mover', 'gone.ics' => 'u-gone'] as $uri => $uid) {
            $objectId = (int) CalendarObject::query()->where('uri', $uri)->value('id');
            $log->append(CollabLogIds::task($objectId, $uid), 'e0', "\x02typed", 0, $objectId);
        }
        $this->assertSame(2, CollabEpoch::query()->count());

        // #2446: a move makes a new calendar object, so the text-fields document id
        // changes and the old log goes with the old object; a destroy drops it too.
        $set = $this->call1('bob', 'Task/set', [
            'accountId' => 'bob',
            'update' => [$mover => ['taskListIds' => [$team => true]]],
            'destroy' => [$gone],
        ]);
        $this->assertArrayHasKey($mover, $set['updated'], json_encode($set['notUpdated']) ?: '');
        $this->assertSame([$gone], $set['destroyed']);

        $this->assertSame(0, CollabEpoch::query()->count());
        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
    }

    public function test_a_patch_removes_single_alerts_and_participants(): void
    {
        $alarm = static fn (string $trigger): string => "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:r\r\nTRIGGER:{$trigger}\r\nEND:VALARM\r\n";
        $id = $this->seedTaskViaPdo('bob', 'alerts.ics', $this->ics(
            'Alerts',
            'u-alerts',
            "DUE:20260601T090000Z\r\nATTENDEE;CN=Guest;RSVP=TRUE:mailto:guest@ex.com\r\n".$alarm('-PT10M').$alarm('-PT1H'),
        ));
        $read = fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0];
        $alerts = array_keys($read()['alerts']);
        $this->assertCount(2, $alerts);

        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ["alerts/{$alerts[0]}" => null]]]);
        $this->assertArrayHasKey($id, $set['updated'], json_encode($set['notUpdated']) ?: '');
        // Alert ids are positional (alert1, alert2, ...), as on Calendar: the
        // alarm that is left is renumbered, so check it by its trigger.
        $left = array_values($read()['alerts']);
        $this->assertCount(1, $left);
        $this->assertSame('-PT1H', $left[0]['trigger']['offset']);

        $participant = array_key_first($read()['participants']);
        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ["participants/{$participant}" => null]]]);
        $this->assertArrayHasKey($id, $set['updated'], json_encode($set['notUpdated']) ?: '');
        $this->assertEmpty($read()['participants'] ?? []);

        // A whole-map replacement and an empty map drop entries the same way.
        $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['alerts' => [
            'x1' => ['@type' => 'Alert', 'trigger' => ['@type' => 'OffsetTrigger', 'offset' => '-PT5M', 'relativeTo' => 'start']],
            'x2' => ['@type' => 'Alert', 'trigger' => ['@type' => 'OffsetTrigger', 'offset' => '-PT30M', 'relativeTo' => 'start']],
        ]]]]);
        $this->assertCount(2, $read()['alerts']);
        $keys = array_keys($read()['alerts']);
        $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['alerts' => [$keys[0] => $read()['alerts'][$keys[0]]]]]]);
        $this->assertSame([$keys[0]], array_keys($read()['alerts']));
        $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['alerts' => (object) []]]]);
        $this->assertEmpty($read()['alerts'] ?? []);
    }

    public function test_a_patch_removes_a_recurrence_override(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
            ."BEGIN:VTODO\r\nUID:u-rec\r\nSUMMARY:Monthly\r\nDUE;VALUE=DATE:20260720\r\nRRULE:FREQ=MONTHLY;COUNT=3\r\nEND:VTODO\r\n"
            ."BEGIN:VTODO\r\nUID:u-rec\r\nRECURRENCE-ID;VALUE=DATE:20260820\r\nSUMMARY:Monthly\r\nDUE;VALUE=DATE:20260820\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\n"
            ."END:VCALENDAR\r\n";
        $id = $this->seedTaskViaPdo('bob', 'rec.ics', $ics);
        $read = fn (): array => $this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0];
        $overrides = $read()['recurrenceOverrides'] ?? [];
        $this->assertCount(1, $overrides);
        $this->assertSame('completed', reset($overrides)['progress']);

        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['recurrenceOverrides/'.array_key_first($overrides) => null]]]);
        $this->assertArrayHasKey($id, $set['updated'], json_encode($set['notUpdated']) ?: '');
        $this->assertEmpty($read()['recurrenceOverrides'] ?? []);
    }

    public function test_a_refused_assignee_is_invalid_participant(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'assign.ics', $this->ics('Assign', 'u-assign'));

        // Carol cannot see Bob's Inbox, so she cannot be assigned.
        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => [
            'participants/u:carol' => ['@type' => 'Participant', 'roles' => ['attendee' => true]],
        ]]]);
        $this->assertSame('invalidParticipant', $set['notUpdated'][$id]['type'], json_encode($set) ?: '');
        $this->assertSame(['participants'], $set['notUpdated'][$id]['properties']);
        $this->assertEmpty($this->call1('bob', 'Task/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0]['participants'] ?? []);
    }

    public function test_a_multi_vtodo_task_cannot_move_and_two_lists_are_refused(): void
    {
        $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
            ."BEGIN:VTODO\r\nUID:a\r\nSUMMARY:A\r\nEND:VTODO\r\nBEGIN:VTODO\r\nUID:b\r\nSUMMARY:B\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'pair.ics', $ics);
        $ids = array_column($this->call1('bob', 'Task/get', ['accountId' => 'bob'])['list'], 'id');
        $this->assertEqualsCanonicalizing(['pair#a', 'pair#b'], $ids);

        $set = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [
            'pair#a' => ['taskListIds' => [$team => true]],
            'pair#b' => ['taskListIds' => [$team => true, self::INBOX => true]],
        ]]);
        $this->assertSame('invalidProperties', $set['notUpdated']['pair#a']['type']);
        $this->assertSame(['taskListIds'], $set['notUpdated']['pair#a']['properties']);
        $this->assertSame(['taskListIds'], $set['notUpdated']['pair#b']['properties']);
    }

    public function test_a_create_resent_with_its_uid_returns_the_existing_task(): void
    {
        $create = ['taskListIds' => [self::INBOX => true], 'title' => 'Once', 'uid' => 'client-uid-1'];
        $first = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'create' => ['n1' => $create]])['created']['n1'];
        $again = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'create' => ['n2' => $create]]);

        $this->assertSame($first['id'], $again['created']['n2']['id']);
        $this->assertSame('client-uid-1', $again['created']['n2']['uid']);
        $this->assertCount(1, $this->call1('bob', 'Task/get', ['accountId' => 'bob'])['list']);
    }

    public function test_invalid_writes_name_their_properties(): void
    {
        $id = $this->seedTaskViaPdo('bob', 'strict.ics', $this->ics('Strict', 'u-strict'));
        $set = $this->call1('bob', 'Task/set', [
            'accountId' => 'bob',
            'create' => [
                'noList' => ['title' => 'x'],
                'noTitle' => ['taskListIds' => [self::INBOX => true]],
                'rest' => ['taskListIds' => [self::INBOX => true], 'title' => 'x', 'workflowStatus' => 'completed'],
            ],
            'update' => [$id => ['progress' => 'pending', 'uid' => 'other']],
            'destroy' => ['missing'],
        ]);

        $this->assertSame(['taskListIds'], $set['notCreated']['noList']['properties']);
        $this->assertSame(['title'], $set['notCreated']['noTitle']['properties']);
        $this->assertSame(['workflowStatus'], $set['notCreated']['rest']['properties']);
        $this->assertSame(['uid'], $set['notUpdated'][$id]['properties']);
        $this->assertSame('notFound', $set['notDestroyed']['missing']['type']);

        $progress = $this->call1('bob', 'Task/set', ['accountId' => 'bob', 'update' => [$id => ['progress' => 'pending']]]);
        $this->assertSame(['progress'], $progress['notUpdated'][$id]['properties']);
    }

    public function test_query_filters_and_sorts(): void
    {
        $this->seedTaskViaPdo('bob', 'a.ics', $this->ics('Buy milk', 'u-a', "STATUS:COMPLETED\r\nDUE:20260601T090000Z\r\nPRIORITY:5\r\n"));
        $this->seedTaskViaPdo('bob', 'b.ics', $this->ics('Call Anna', 'u-b', "DUE:20260301T090000Z\r\nPRIORITY:1\r\nDESCRIPTION:about the milk\r\n"));
        $this->seedTaskViaPdo('bob', 'c.ics', $this->ics('No date', 'u-c'));

        $byDue = $this->call1('bob', 'Task/query', ['accountId' => 'bob', 'sort' => [['property' => 'due', 'isAscending' => true]]]);
        $this->assertSame(['b', 'a', 'c'], $byDue['ids']);
        $this->assertSame(3, $byDue['total']);
        $this->assertFalse($byDue['canCalculateChanges']);
        // An unset due sorts last in either direction.
        $this->assertSame(['a', 'b', 'c'], $this->ids(['sort' => [['property' => 'due', 'isAscending' => false]]]));
        $this->assertSame(['b', 'a', 'c'], $this->ids(['sort' => [['property' => 'priority', 'isAscending' => true]]]));

        $this->assertSame(['a'], $this->ids(['filter' => ['progress' => 'completed']]));
        $this->assertSame(['a'], $this->ids(['filter' => ['title' => 'MILK']]));
        $this->assertSame(['a', 'b'], $this->ids(['filter' => ['text' => 'milk']]));
        $this->assertSame(['b'], $this->ids(['filter' => ['uid' => 'u-b']]));
        $this->assertSame(['a'], $this->ids(['filter' => ['after' => '2026-04-01T00:00:00', 'before' => '2026-12-01T00:00:00']]));
        $this->assertSame(['b'], $this->ids(['filter' => ['before' => '2026-04-01T00:00:00Z']]));
        $this->assertSame(['a', 'b', 'c'], $this->ids(['filter' => ['inTaskList' => self::INBOX]]));
        $this->assertSame([], $this->ids(['filter' => ['inTaskList' => 'not-mine']]));

        $page = $this->call1('bob', 'Task/query', ['accountId' => 'bob', 'position' => 1, 'limit' => 1, 'sort' => [['property' => 'id', 'isAscending' => true]]]);
        $this->assertSame(['b'], $page['ids']);
        $this->assertSame(3, $page['total']);
    }

    public function test_query_refusals_and_query_changes(): void
    {
        $this->assertError('Task/query', ['expandRecurrences' => true], 'invalidArguments');
        $this->assertError('Task/query', ['sort' => [['property' => 'title']]], 'unsupportedSort');
        $this->assertError('Task/query', ['filter' => ['operator' => 'AND', 'conditions' => []]], 'unsupportedFilter');
        $this->assertError('Task/query', ['timeZone' => 'Not/AZone'], 'invalidArguments');
        $this->assertError('Task/queryChanges', ['sinceQueryState' => 'x'], 'cannotCalculateChanges');
        $this->assertError('Task/changes', ['sinceState' => 'garbage'], 'cannotCalculateChanges');
    }

    /**
     * @param  array<string, mixed>  $args
     */
    private function assertError(string $method, array $args, string $type): void
    {
        $this->jmap('bob', [[$method, ['accountId' => 'bob'] + $args, 'c0']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', $type);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return list<string>
     */
    private function ids(array $args): array
    {
        return $this->call1('bob', 'Task/query', ['accountId' => 'bob'] + $args)['ids'];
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
        $response = $this->jmap($user, [[$method, $args, 'c0']])->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), json_encode($response->json('methodResponses.0.1')) ?: '');

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(string $user, array $calls): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor($user))
            ->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls]);
    }
}
