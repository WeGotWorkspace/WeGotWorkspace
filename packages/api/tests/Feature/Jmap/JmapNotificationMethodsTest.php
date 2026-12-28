<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Notification;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\NotificationChangeLog;
use App\Services\Notify\NotificationInboxMarkers;
use App\Services\Notify\NotificationRetention;
use App\Services\Notify\NotificationTeamSweep;
use Illuminate\Support\Carbon;
use Illuminate\Testing\TestResponse;
use Tests\Support\SeedsInboxNotifications;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The notification inbox over JMAP (urn:wgw:jmap:notifications): get, query,
 * changes, queryChanges, set (read, unread, dismiss) and localAck, each only
 * over the caller's own rows.
 */
final class JmapNotificationMethodsTest extends WgwDatabaseTestCase
{
    use SeedsInboxNotifications;

    private const UNKNOWN_ID = '01UNKNOWNNOTIFICATIONID000';

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function jmap(array $calls, string $user = 'alice'): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor($user))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::NOTIFICATIONS],
            'methodCalls' => $calls,
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jcall(string $method, array $args, string $user = 'alice'): array
    {
        $response = $this->jmap([[$method, ['accountId' => $user, ...$args], 'c1']], $user);
        $this->assertSame($method, $response->json('methodResponses.0.0'), json_encode($response->json()) ?: '');

        return $response->json('methodResponses.0.1');
    }

    private function state(string $user = 'alice'): string
    {
        return (string) $this->jcall('Notification/get', ['ids' => []], $user)['state'];
    }

    public function test_the_session_offers_the_capability(): void
    {
        $session = $this->withBearer($this->issueBearerTokenFor('alice'))->getJson('/api/v1/jmap/session')->assertOk();

        $this->assertArrayHasKey(JmapCapabilities::NOTIFICATIONS, $session->json('capabilities'));
        $this->assertSame('alice', $session->json('primaryAccounts')[JmapCapabilities::NOTIFICATIONS] ?? null);
    }

    public function test_query_and_get_give_the_unread_bell_in_one_request(): void
    {
        Carbon::setTestNow(Carbon::parse('2026-12-28T10:00:00Z'));
        $older = $this->seedNotification('alice', 'older');
        Carbon::setTestNow(Carbon::parse('2026-12-28T10:05:00Z'));
        $newer = $this->seedNotification('alice', 'newer');
        $read = $this->seedNotification('alice', 'read');
        Notification::query()->whereKey($read)->first()?->fill(['read_at' => Carbon::now()])->save();
        $this->seedNotification('bob', 'his');
        Carbon::setTestNow();

        $response = $this->jmap([
            ['Notification/query', [
                'accountId' => 'alice',
                'filter' => ['isUnread' => true],
                'sort' => [['property' => 'createdAt', 'isAscending' => false]],
                'limit' => 100,
                'calculateTotal' => true,
            ], 'q'],
            ['Notification/get', ['accountId' => 'alice', '#ids' => ['resultOf' => 'q', 'name' => 'Notification/query', 'path' => '/ids']], 'g'],
        ]);

        $this->assertSame([$newer, $older], $response->json('methodResponses.0.1.ids'));
        $this->assertSame(2, $response->json('methodResponses.0.1.total'));
        $this->assertTrue($response->json('methodResponses.0.1.canCalculateChanges'));
        $list = $response->json('methodResponses.1.1.list');
        $this->assertSame([$newer, $older], array_column($list, 'id'));
        $this->assertSame('docs', $list[0]['domain']);
        $this->assertNull($list[0]['readAt']);
        $this->assertSame(
            ['id', 'eventId', 'domain', 'action', 'data', 'title', 'body', 'navigate', 'tag', 'projectId', 'groupSlug', 'readAt', 'createdAt'],
            array_keys($list[0]),
        );
        $this->assertSame($response->json('methodResponses.0.1.queryState'), $response->json('methodResponses.1.1.state'));
    }

    public function test_query_pages_with_position_and_limit_and_counts_every_match(): void
    {
        $ids = [];
        foreach (['a', 'b', 'c', 'd', 'e'] as $minute => $tag) {
            Carbon::setTestNow(Carbon::parse('2026-12-28T10:0'.$minute.':00Z'));
            $ids[] = $this->seedNotification('alice', $tag);
        }
        Carbon::setTestNow();
        $newestFirst = array_reverse($ids);

        $page = $this->jcall('Notification/query', ['position' => 2, 'limit' => 2, 'calculateTotal' => true]);
        $this->assertSame(array_slice($newestFirst, 2, 2), $page['ids']);
        $this->assertSame(2, $page['position']);
        $this->assertSame(5, $page['total']);

        $last = $this->jcall('Notification/query', ['position' => 4, 'limit' => 2]);
        $this->assertSame([$newestFirst[4]], $last['ids']);
    }

    public function test_another_users_notifications_are_not_visible(): void
    {
        $bobs = $this->seedNotification('bob', 'his');
        $this->seedNotification('alice', 'mine');

        $get = $this->jcall('Notification/get', ['ids' => [$bobs]]);
        $this->assertSame([], $get['list']);
        $this->assertSame([$bobs], $get['notFound']);

        $this->assertNotContains($bobs, $this->jcall('Notification/query', [])['ids']);
        $this->assertNotContains($bobs, array_column($this->jcall('Notification/get', ['ids' => null])['list'], 'id'));

        $set = $this->jcall('Notification/set', ['update' => [$bobs => ['readAt' => '2026-12-28T10:00:00Z']], 'destroy' => [$bobs]]);
        $this->assertSame('notFound', $set['notUpdated'][$bobs]['type']);
        $this->assertSame('notFound', $set['notDestroyed'][$bobs]['type']);
        $this->assertNull(Notification::query()->find($bobs)?->read_at);

        $response = $this->jmap([['Notification/get', ['accountId' => 'bob', 'ids' => [$bobs]], 'c1']]);
        $this->assertSame('error', $response->json('methodResponses.0.0'));
    }

    public function test_changes_report_created_read_and_dismissed_rows(): void
    {
        $kept = $this->seedNotification('alice', 'kept');
        $dismissed = $this->seedNotification('alice', 'dismissed');
        $since = $this->state();

        $created = $this->seedNotification('alice', 'created');
        $set = $this->jcall('Notification/set', [
            'update' => [$kept => ['readAt' => '2000-01-01T00:00:00Z']],
            'destroy' => [$dismissed],
        ]);
        $this->assertSame([$dismissed], $set['destroyed']);
        // The server keeps its own read time.
        $this->assertNotSame('2000-01-01T00:00:00+00:00', $set['updated'][$kept]['readAt']);
        $this->assertNotNull($set['updated'][$kept]['readAt']);
        $this->assertNotSame($set['oldState'], $set['newState']);

        $changes = $this->jcall('Notification/changes', ['sinceState' => $since]);
        $this->assertSame([$created], $changes['created']);
        $this->assertSame([$kept], $changes['updated']);
        $this->assertSame([$dismissed], $changes['destroyed']);
        $this->assertFalse($changes['hasMoreChanges']);
        $this->assertSame($this->state(), $changes['newState']);

        $none = $this->jcall('Notification/changes', ['sinceState' => $changes['newState']]);
        $this->assertSame([[], [], []], [$none['created'], $none['updated'], $none['destroyed']]);
    }

    public function test_a_row_created_and_dismissed_since_the_state_is_not_reported(): void
    {
        $since = $this->state();
        $id = $this->seedNotification('alice', 'brief');
        $this->jcall('Notification/set', ['destroy' => [$id]]);

        $changes = $this->jcall('Notification/changes', ['sinceState' => $since]);
        $this->assertSame([[], [], []], [$changes['created'], $changes['updated'], $changes['destroyed']]);
    }

    public function test_mark_all_read_is_one_state_change_and_never_split_over_pages(): void
    {
        $ids = array_map(fn (int $i): string => $this->seedNotification('alice', 'row'.$i), range(1, 5));
        $since = $this->state();

        $set = $this->jcall('Notification/set', ['update' => array_fill_keys($ids, ['readAt' => '2026-12-28T10:00:00Z'])]);
        $this->assertSame((int) $set['oldState'] + 1, (int) $set['newState']);

        $changes = $this->jcall('Notification/changes', ['sinceState' => $since, 'maxChanges' => 2]);
        $this->assertEqualsCanonicalizing($ids, $changes['updated']);
        $this->assertFalse($changes['hasMoreChanges']);
    }

    public function test_changes_page_with_max_changes(): void
    {
        $since = $this->state();
        $first = $this->seedNotification('alice', 'first');
        $second = $this->seedNotification('alice', 'second');
        $third = $this->seedNotification('alice', 'third');

        $page = $this->jcall('Notification/changes', ['sinceState' => $since, 'maxChanges' => 2]);
        $this->assertSame([$first, $second], $page['created']);
        $this->assertTrue($page['hasMoreChanges']);

        $rest = $this->jcall('Notification/changes', ['sinceState' => $page['newState'], 'maxChanges' => 2]);
        $this->assertSame([$third], $rest['created']);
        $this->assertFalse($rest['hasMoreChanges']);
    }

    public function test_unknown_future_and_pruned_states_cannot_be_calculated(): void
    {
        $this->seedNotification('alice', 'one');
        foreach (['abc', '999999', '-1'] as $state) {
            $response = $this->jmap([['Notification/changes', ['accountId' => 'alice', 'sinceState' => $state], 'c1']]);
            $this->assertSame('error', $response->json('methodResponses.0.0'));
            $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
        }

        $since = $this->state();
        $id = $this->seedNotification('alice', 'two');
        $this->jcall('Notification/set', ['destroy' => [$id]]);
        Carbon::setTestNow(Carbon::now()->addDays(NotificationChangeLog::TOMBSTONE_DAYS + 1));
        app(NotificationRetention::class)->prune();
        Carbon::setTestNow();

        $response = $this->jmap([['Notification/changes', ['accountId' => 'alice', 'sinceState' => $since], 'c1']]);
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
    }

    public function test_server_side_deletes_are_destroyed_in_changes(): void
    {
        $teamRow = $this->seedNotification('alice', 'team');
        Notification::query()->whereKey($teamRow)->update(['group_slug' => 'studio']);
        $since = $this->state();

        app(NotificationTeamSweep::class)->afterLeavingTeam('alice', 'studio');

        $changes = $this->jcall('Notification/changes', ['sinceState' => $since]);
        $this->assertSame([$teamRow], $changes['destroyed']);
    }

    public function test_unread_again_and_rejected_patches(): void
    {
        $id = $this->seedNotification('alice', 'one');
        $this->jcall('Notification/set', ['update' => [$id => ['readAt' => '2026-12-28T10:00:00Z']]]);

        $set = $this->jcall('Notification/set', ['update' => [$id => ['readAt' => null]]]);
        $this->assertSame([$id => ['readAt' => null]], $set['updated']);
        $this->assertNull(Notification::query()->find($id)?->read_at);

        $bad = $this->jcall('Notification/set', ['update' => [$id => ['title' => 'x']], 'create' => ['n1' => ['title' => 'x']]]);
        $this->assertSame('invalidProperties', $bad['notUpdated'][$id]['type']);
        $this->assertSame('forbidden', $bad['notCreated']['n1']['type']);
        $this->assertSame($bad['oldState'], $bad['newState']);

        $stale = $this->jmap([['Notification/set', ['accountId' => 'alice', 'ifInState' => '0', 'destroy' => [$id]], 'c1']]);
        $this->assertSame('stateMismatch', $stale->json('methodResponses.0.1.type'));
        $this->assertNotNull(Notification::query()->find($id));
    }

    public function test_reading_acks_the_local_delivery(): void
    {
        $id = $this->seedNotification('alice', 'one');

        $this->jcall('Notification/set', ['update' => [$id => ['readAt' => '2026-12-28T10:00:00Z']]]);

        $this->assertNotNull($this->localDelivery($id)->acked_at);
    }

    public function test_local_ack_skips_push_without_changing_the_state(): void
    {
        $own = $this->seedNotification('alice', 'mine');
        $bobs = $this->seedNotification('bob', 'his');
        $state = $this->state();

        $answer = $this->jcall('Notification/localAck', ['ids' => [$own, $bobs, self::UNKNOWN_ID]]);

        $this->assertSame(['accountId' => 'alice'], $answer);
        $this->assertNotNull($this->localDelivery($own)->acked_at);
        $this->assertNull($this->localDelivery($bobs)->acked_at);
        $this->assertNull(Notification::query()->find($own)?->read_at);
        $this->assertSame($state, $this->state());

        $tooMany = $this->jmap([['Notification/localAck', ['accountId' => 'alice', 'ids' => array_map(static fn (int $i): string => 'id'.$i, range(1, 101))], 'c1']]);
        $this->assertSame('requestTooLarge', $tooMany->json('methodResponses.0.1.type'));
    }

    public function test_query_changes_add_new_unread_rows_and_remove_read_ones(): void
    {
        $read = $this->seedNotification('alice', 'read');
        $query = $this->jcall('Notification/query', ['filter' => ['isUnread' => true]]);

        $new = $this->seedNotification('alice', 'new');
        $this->jcall('Notification/set', ['update' => [$read => ['readAt' => '2026-12-28T10:00:00Z']]]);

        $changes = $this->jcall('Notification/queryChanges', ['sinceQueryState' => $query['queryState'], 'filter' => ['isUnread' => true], 'calculateTotal' => true]);
        $this->assertSame([['id' => $new, 'index' => 0]], $changes['added']);
        $this->assertContains($read, $changes['removed']);
        $this->assertSame(1, $changes['total']);
        $this->assertSame($this->state(), $changes['newQueryState']);
    }

    public function test_query_refuses_other_sorts_and_filters(): void
    {
        foreach ([
            ['sort' => [['property' => 'title']]],
            ['sort' => [['property' => 'createdAt', 'isAscending' => true]]],
            ['filter' => ['domain' => 'docs']],
        ] as $args) {
            $response = $this->jmap([['Notification/query', ['accountId' => 'alice', ...$args], 'c1']]);
            $this->assertSame('error', $response->json('methodResponses.0.0'));
        }
    }

    public function test_the_state_is_the_inbox_push_state(): void
    {
        $this->seedNotification('alice', 'one');

        $this->assertSame((string) app(NotificationInboxMarkers::class)->markerFor('alice'), $this->state());
    }
}
