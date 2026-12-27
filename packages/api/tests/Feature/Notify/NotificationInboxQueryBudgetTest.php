<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Notify\NotificationInboxService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Building notifications from their source (#3034) must not cost a query per
 * row: a full inbox of every kind stays within a fixed number of queries.
 */
final class NotificationInboxQueryBudgetTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    private const KINDS = [
        ['chat', 'message_posted'], ['chat', 'mentioned'], ['meet', 'started'],
        ['docs', 'shared'], ['docs', 'thread_activity'], ['docs', 'mentioned'], ['sheets', 'mentioned'],
        ['tasks', 'mentioned'], ['tasks', 'assigned'], ['tasks', 'status_changed'], ['tasks', 'alert_due'],
        ['calendar', 'alert_due'], ['calendar', 'invite'], ['calendar', 'rsvp'],
        ['calendar', 'shared'], ['notes', 'shared'], ['tasks', 'list_shared'],
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->seedDefaultCalendarFor('alice');
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $this->addPrincipalToGroup($team, $alice);
        // bob is a Team member, so his event on the Team calendar is his own; dave and erin are not.
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->seedWgwUser('erin', displayName: 'Erin');
        app(UserCalendarCollectionsProvisioner::class)->ensureForGroupPrincipal('principals/groups/team', 'Team');
    }

    public function test_a_mixed_inbox_of_100_rows_stays_within_its_query_budget(): void
    {
        for ($n = 0; $n < 100; $n++) {
            [$domain, $action] = self::KINDS[$n % count(self::KINDS)];
            Notification::query()->create([
                'id' => (string) Str::ulid(),
                'principal' => 'alice',
                'event_id' => (string) Str::ulid(),
                'domain' => $domain,
                'action' => $action,
                'data' => $this->data($domain, $action, $n),
                'title' => 'Notification',
                'body' => null,
                'navigate' => '/'.$domain,
                'tag' => null,
                'dedupe_key' => "{$domain}.{$action}:{$n}",
                'created_at' => Carbon::now()->subSeconds($n),
            ]);
        }
        $inbox = app(NotificationInboxService::class);

        DB::connection('wgw')->enableQueryLog();
        DB::enableQueryLog();
        $list = $inbox->list('alice')['list'];
        // Both names can be one connection (tests): count its queries once.
        $queries = count(DB::connection('wgw')->getQueryLog());
        if (DB::connection('wgw') !== DB::connection()) {
            $queries += count(DB::getQueryLog());
        }

        $this->assertCount(100, $list);
        // Each source costs a fixed number of queries whatever the row count; the
        // ceiling covers every source together. Measured with the reminder and
        // calendar scheduling sources resolving: 17; with the docs source too: 20 (spec §5).
        $this->assertLessThanOrEqual(20, $queries);

        // The lookups resolve: a row is not the neutral line because a lookup came back empty.
        $titles = array_map(static fn (array $item): string => (string) $item['title'], $list);
        $titleOf = static fn (string $needle): array => array_values(array_filter($titles, static fn (string $title): bool => str_contains($title, $needle)));
        $this->assertNotSame([], $titleOf('Event budget-invite-12'), 'invite with a personal copy');
        $this->assertNotSame([], $titleOf('Event budget-invite-63'), 'invite copy moved to the Team calendar');
        $this->assertSame([], $titleOf('Event budget-invite-80'), 'the organizer\'s own Team event is not a copy');
        $this->assertNotSame([], $titleOf('Event budget-rsvp-13'), 'reply to an event on the Team calendar');

        // Docs rows are resolved (bob has an account here: his display name names him) from their own file, not served from stored text.
        $shared = array_values(array_filter($list, static fn (array $item): bool => $item['domain'] === 'docs' && $item['action'] === 'shared'));
        $this->assertNotEmpty($shared);
        foreach ($shared as $item) {
            $this->assertMatchesRegularExpression('/^Bob shared doc-\d+\.md with you$/', $item['title']);
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function data(string $domain, string $action, int $n): array
    {
        if ($action === 'alert_due') {
            return ['uid' => "uid-{$n}", 'start' => '2026-09-12T12:15:00+00:00', 'end' => null];
        }
        if (in_array($domain, ['docs', 'sheets'], true)) {
            return $this->docsData($action, $n);
        }
        if ($domain !== 'calendar' || ! in_array($action, ['invite', 'rsvp'], true)) {
            return ['actor' => 'Bob', 'summary' => "Item {$n}"];
        }
        // A reference row about its own event: one on alice's calendar, one on the
        // Team calendar and one whose event no longer exists.
        $uid = "budget-{$action}-{$n}";
        $dates = ['start' => '2030-01-15T10:00:00+00:00', 'end' => '2030-01-15T10:30:00+00:00'];
        if ($action === 'invite') {
            // Six invites from four organizers: a copy on alice's calendar (bob, carol, dave),
            // a copy moved to the Team calendar (erin, dave) and, last, only the organizer's
            // own event on the Team calendar (bob).
            [$organizer, $where] = [
                ['bob', 'personal'], ['carol', 'personal'], ['dave', 'personal'],
                ['erin', 'team'], ['bob', 'organizer-team'], ['dave', 'team'],
            ][intdiv($n, count(self::KINDS))];
            $ics = $this->ics($uid, $organizer);
            if ($where === 'personal') {
                $this->seedEventViaPdo('alice', "{$uid}.ics", $ics);
            } else {
                $this->seedEventViaPdo('groups/team', "{$uid}.ics", $ics, 'team');
            }

            return ['uid' => $uid, 'organizerUsername' => $organizer, ...$dates];
        }
        if ($n % 3 === 0) {
            $this->seedEventViaPdo('alice', "{$uid}.ics", $this->ics($uid, 'alice'));
        } elseif ($n % 3 === 1) {
            $this->seedEventViaPdo('groups/team', "{$uid}.ics", $this->ics($uid, 'alice'), 'team');
        }

        return ['uid' => $uid, 'attendee' => 'bob', 'participationStatus' => 'accepted', ...$dates];
    }

    private function ics(string $uid, string $organizer): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:{$uid}\r\nSUMMARY:Event {$uid}\r\n"
            ."DTSTART:20300115T100000Z\r\nDTEND:20300115T103000Z\r\nORGANIZER:mailto:{$organizer}\r\n"
            ."ATTENDEE:mailto:bob\r\nATTENDEE:mailto:alice\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    /**
     * A docs row that points at a real file node.
     *
     * @return array<string, mixed>
     */
    private function docsData(string $action, int $n): array
    {
        $nodeId = 'fn-'.str_pad(dechex($n), 32, '0', STR_PAD_LEFT);
        JmapFileNode::query()->create([
            'node_id' => $nodeId,
            'storage_key' => "users/alice/docs/doc-{$n}.md",
            'name' => "doc-{$n}.md",
            'is_dir' => false,
            'hash_pending' => false,
            'created_seq' => $n + 1,
            'change_seq' => $n + 1,
        ]);
        $messageId = (string) Str::ulid();

        return match ($action) {
            'shared' => ['actorUsername' => 'bob', 'shareId' => (string) $n, 'nodeId' => $nodeId],
            'mentioned' => ['actorUsername' => 'bob', 'nodeId' => $nodeId, 'subjectId' => $messageId, 'messageId' => $messageId, 'kind' => 'comment'],
            default => ['actorUsername' => 'bob', 'nodeId' => $nodeId, 'threadId' => $messageId, 'messageId' => $messageId, 'kind' => 'comment', 'isReply' => false],
        };
    }
}
