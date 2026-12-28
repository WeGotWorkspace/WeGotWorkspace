<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Drive\DriveService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\AlertDueScheduler;
use App\Services\Notify\ExternalNotifications;
use App\Services\Notify\NotificationNeutralTitle;
use App\Services\Notify\NotificationReferencesRewrite;
use App\Services\Notify\NotificationViews;
use App\Support\WgwSettings;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\DocsTestFixtures;
use Tests\Support\OptimisticConcurrencyTestHelpers;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The #3034 migration rewrites rows written before references (chunk D):
 * each row of a kind with a source keeps only its references, the neutral
 * title and no body, and then reads through the inbox as a row written
 * today does. Each case starts from a row a producer writes today, turns it
 * back into the shape rows had before (its text, without the keys added
 * since), runs the migration and compares.
 */
final class NotificationReferencesMigrationTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use DocsTestFixtures;
    use OptimisticConcurrencyTestHelpers;
    use TaskThreadFixtures;

    /** For {@see TaskThreadFixtures::ulid()}. */
    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3';

    private const ID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZE';

    private const MIGRATION = 'migrations/wgw/2026_12_26_001100_wgw_notifications_references.php';

    /** Copied text keys: none is left on a rewritten row. */
    private const TEXT_KEYS = [
        'actor', 'calendarName', 'channelName', 'collectionName', 'fileName', 'listName',
        'location', 'notebookName', 'path', 'roomName', 'snippet', 'summary',
    ];

    private const ORIGIN = 'https://workspace.test';

    private const ROOM = 'abcd-efgh-jklm';

    private const EVENT_UID = 'urn:uuid:5b0e2d6c-0a8e-4c55-9a0c-3f1d2e4b6a71';

    private const TASK_UID = 'urn:uuid:9d4c1b2a-6e3f-4a7b-8c9d-0e1f2a3b4c5d';

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_migration_leaves_only_references_and_the_neutral_title(): void
    {
        $this->setUpCalendarsFixtures();
        $this->seedSharedTeamForEveryone();
        $channelId = $this->chatChannel('General');
        $this->postChat($channelId, 'AA', 'hey @bob please look', ['bob']);
        $this->postChat($channelId, 'AB', 'hello team');

        // A post keeps its message id only in `tag`; the scope came later and is not recovered.
        $this->assertMigratesLikeNew('carol', $this->row('carol', 'chat', 'message_posted'), ['messageId', 'channelScope'], lost: ['channelScope']);
        $this->assertMigratesLikeNew('bob', $this->row('bob', 'chat', 'mentioned'), ['channelScope'], lost: ['channelScope']);
    }

    public function test_meet_rows_recover_the_starter_and_the_events_that_link_the_room(): void
    {
        $this->setUpCalendarsFixtures();
        config(['app.url' => self::ORIGIN]);
        $this->seedSharedTeamForEveryone();
        $uid = $this->calendarMeeting();
        $this->startMeeting('bob', self::ROOM);

        $row = $this->row('carol', 'meet', 'started');
        $this->assertSame([$uid], $row->data['uids'] ?? null);
        // carol is not on a channel roster: she reads the row through the event's uid.
        $this->assertMigratesLikeNew('carol', $row, ['uids', 'actorUsername']);
        $this->assertSame([$uid], $this->fresh($row)->data['uids'] ?? null);
        $this->assertSame('bob', $this->fresh($row)->data['actorUsername'] ?? null);
    }

    public function test_docs_and_sheets_rows_recover_their_node_and_message(): void
    {
        $this->setUpDocsFixtures();
        $this->seedSharedTeamForEveryone();
        $plan = $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $sheet = $this->seedDocFile('bob', 'budget.ycsv', "a,b\n1,2");
        $this->shareDoc($plan);
        $this->shareDoc($sheet);
        $this->docComment($plan, 'CA', 'alice', 'please clarify');
        $this->docComment($plan, 'CB', 'bob', 'hey @alice please look');
        $this->docComment($plan, 'CC', 'bob', 'unrelated note');
        $this->docComment($sheet, 'CD', 'bob', 'check @alice');

        $this->assertMigratesLikeNew('bob', $this->row('bob', 'docs', 'thread_activity'), ['nodeId', 'actorUsername'], readFromSource: ['actorUsername']);
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'docs', 'mentioned'), ['nodeId', 'messageId', 'actorUsername'], readFromSource: ['actorUsername']);
        $this->assertSame(self::ID_PREFIX.'CB', $this->fresh($this->row('alice', 'docs', 'mentioned'))->data['messageId'] ?? null);
        // Written while the index had not seen the sheet: no id in `navigate`, so the stored path finds it.
        $sheetRow = $this->row('alice', 'sheets', 'mentioned');
        $this->assertMigratesLikeNew('alice', $sheetRow, ['nodeId', 'messageId', 'actorUsername'], readFromSource: ['actorUsername'], columns: [
            'navigate' => '/sheets?file='.rawurlencode(ltrim($sheet, '/')),
        ]);
        foreach ($this->rows('alice', 'docs', 'shared') as $shared) {
            $this->assertMigratesLikeNew('alice', $shared, ['nodeId', 'shareId', 'actorUsername'], columns: ['navigate' => '/docs']);
        }
    }

    public function test_a_renamed_doc_and_a_renamed_shared_doc_show_their_new_name(): void
    {
        $this->setUpDocsFixtures();
        $this->seedSharedTeamForEveryone();
        $plan = $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->shareDoc($plan);
        $this->docComment($plan, 'EA', 'alice', 'please clarify');
        $this->docComment($plan, 'EB', 'bob', 'hey @alice please look');

        app(DriveService::class)->renameItem(['username' => 'bob', 'role' => 'user'], '/users/bob/docs', 'plan.md', 'roadmap.md');

        // Rows from before the rename stored the old path and name; the node (in `navigate`,
        // or the share in `tag`) followed the rename, the stored path did not.
        $old = ['path' => $plan, 'fileName' => 'plan.md'];
        $this->assertMigratesLikeNew('bob', $this->row('bob', 'docs', 'thread_activity'), ['nodeId', 'actorUsername'], legacy: $old, readFromSource: ['actorUsername']);
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'docs', 'shared'), ['nodeId', 'shareId', 'actorUsername'], legacy: $old, columns: ['navigate' => '/docs']);
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'docs', 'mentioned'), ['nodeId', 'messageId', 'actorUsername'], legacy: ['path' => $plan, 'summary' => 'plan.md'], readFromSource: ['actorUsername']);
        $this->assertSame('Bob shared roadmap.md with you', $this->inboxItem('alice', $this->row('alice', 'docs', 'shared'))['title']);
    }

    public function test_task_rows_recover_their_actor_and_the_mentioning_comment(): void
    {
        $this->setUpTaskThreads();
        $listId = $this->groceries();
        $taskId = $this->createTask('bob', $listId, 'Milk');
        $this->patchTask('bob', $taskId, ['participants' => ['u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']]]]);
        $this->patchTask('alice', $taskId, ['workflowStatus' => 'completed', 'progress' => 100]);
        $this->comment('alice', $taskId, 'carol, oat?', ['mentions' => [['id' => 'carol']]])->assertCreated();
        $entryId = (string) $this->comment('alice', $taskId, 'carol, still oat?', ['mentions' => [['id' => 'carol']]])->assertCreated()->json('id');
        $this->comment('bob', $taskId, 'no mention here')->assertCreated();

        $this->assertMigratesLikeNew('alice', $this->row('alice', 'tasks', 'assigned'), ['actorUsername']);
        $this->assertMigratesLikeNew('bob', $this->row('bob', 'tasks', 'status_changed'), ['actorUsername']);
        $mention = $this->row('carol', 'tasks', 'mentioned');
        $this->assertMigratesLikeNew('carol', $mention, ['entryId', 'actorUsername']);
        $this->assertSame($entryId, $this->fresh($mention)->data['entryId'] ?? null);
        $this->assertSame('alice', $this->fresh($mention)->data['actorUsername'] ?? null);
    }

    public function test_reminders_recover_a_uid_with_colons(): void
    {
        $this->setUpCalendarsFixtures();
        $this->seedInboxTaskListFor('bob');
        $this->remind();

        $this->assertMigratesLikeNew('bob', $this->row('bob', 'calendar', 'alert_due'), ['uid']);
        $this->assertSame(self::EVENT_UID, $this->fresh($this->row('bob', 'calendar', 'alert_due'))->data['uid'] ?? null);
        // Without a tag, the dedupe key (behind its principal) holds the same.
        $this->assertMigratesLikeNew('bob', $this->row('bob', 'tasks', 'alert_due'), ['uid'], columns: ['tag' => null]);
        $this->assertSame(self::TASK_UID, $this->fresh($this->row('bob', 'tasks', 'alert_due'))->data['uid'] ?? null);
    }

    public function test_invites_and_rsvps_recover_the_event_and_its_people(): void
    {
        $this->setUpCalendarsFixtures();
        Mail::fake();
        $this->seedDefaultCalendarFor('alice');
        $this->seedSharedTeamForEveryone();
        $eventId = $this->invite('bob', 'Standup', ['carol'], 'Room 4');
        $uid = $this->uidOf('bob', $eventId);
        // carol replies without a CN: the row still names her by her account.
        $this->reply('carol', $uid, 'accepted');

        $this->assertMigratesLikeNew('carol', $this->row('carol', 'calendar', 'invite'), ['uid', 'organizerUsername']);
        $this->assertSame('bob', $this->fresh($this->row('carol', 'calendar', 'invite'))->data['organizerUsername'] ?? null);
        $rsvp = $this->row('bob', 'calendar', 'rsvp');
        $this->assertMigratesLikeNew('bob', $rsvp, ['attendee']);
        $this->assertSame('carol', $this->fresh($rsvp)->data['attendee'] ?? null);
        $this->assertSame('Carol accepted Standup', $this->inboxItem('bob', $rsvp)['title']);
    }

    public function test_an_rsvp_without_the_producer_tag_finds_the_attendee_on_the_organizers_event(): void
    {
        $this->setUpCalendarsFixtures();
        Mail::fake();
        $this->seedDefaultCalendarFor('alice');
        $this->seedSharedTeamForEveryone();
        $eventId = $this->invite('bob', 'Standup', ['carol'], 'Room 4');
        $this->reply('carol', $this->uidOf('bob', $eventId), 'accepted');

        $rsvp = $this->row('bob', 'calendar', 'rsvp');
        $this->assertMigratesLikeNew('bob', $rsvp, ['attendee'], columns: ['tag' => null]);
        $this->assertSame('carol', $this->fresh($rsvp)->data['attendee'] ?? null);
        $this->assertSame('Carol accepted Standup', $this->inboxItem('bob', $rsvp)['title']);
    }

    public function test_collection_shares_recover_the_calendar_they_are_about(): void
    {
        $this->setUpCalendarsFixtures();
        $this->setAppSetting(WgwSettings::TASKS_ENABLED, true);
        $this->seedDefaultCalendarFor('alice');
        foreach (['bob', 'alice'] as $username) {
            app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/'.$username);
            $this->seedInboxTaskListFor($username);
        }
        $team = $this->seedWgwGroup('principals/groups/crew', 'Crew');
        $this->appointTeamAdmin('crew', 'bob');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        app(UserCalendarCollectionsProvisioner::class)->ensureForGroupPrincipal('principals/groups/crew', 'Crew');
        $this->seedSharedTeam('colleagues', 'alice', 'bob', 'carol');

        $grant = ['alice' => ['mayReadItems' => true]];
        // bob's own `default`, while alice has a `default` of her own.
        $this->calendarSet('bob', ['update' => ['default' => ['shareWith' => $grant]]]);
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'calendar', 'shared'), ['internalCalendarId', 'actorUsername']);
        Notification::query()->delete();
        // A Team calendar: its owner instance sits on the group, its api id is not its uri.
        $this->calendarSet('bob', ['update' => [CalendarCollectionUris::groupCalendarApiId('crew') => ['shareWith' => $grant]]]);
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'calendar', 'shared'), ['internalCalendarId', 'actorUsername']);

        $notebook = (string) $this->asUser('bob')->postJson('/api/v1/notes/notebooks', ['name' => 'Ideas'])->assertCreated()->json('id');
        $this->asUser('bob')->patchJson('/api/v1/notes/notebooks/'.$notebook, ['shareWith' => $grant])->assertOk();
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'notes', 'shared'), ['internalCalendarId', 'actorUsername']);

        $list = (string) $this->asUser('bob')->postJson('/api/v1/tasks/tasklists', ['name' => 'Chores'])->assertCreated()->json('id');
        $this->asUser('bob')->patchJson('/api/v1/tasks/tasklists/'.$list, ['shareWith' => $grant])->assertOk();
        $this->assertMigratesLikeNew('alice', $this->row('alice', 'tasks', 'list_shared'), ['internalCalendarId', 'actorUsername']);
    }

    public function test_rows_without_a_recoverable_reference_keep_only_the_neutral_line(): void
    {
        $this->setUpCalendarsFixtures();
        $chat = $this->legacyRow('carol', 'chat', 'message_posted', [
            'actor' => 'Alice', 'channelName' => 'Gone', 'snippet' => 'old words', 'channelUri' => 'gone',
        ], 'Alice sent a message in #gone', 'old words', tag: 'chat.message_posted');
        $doc = $this->legacyRow('alice', 'docs', 'shared', [
            'actor' => 'Bob', 'path' => '/users/bob/docs/missing.md', 'fileName' => 'missing.md',
        ], 'Bob shared missing.md with you', '/users/bob/docs/missing.md', tag: 'docs.shared:no-such-share');

        $this->migrate();

        foreach ([$chat, $doc] as $row) {
            $fresh = $this->fresh($row);
            $this->assertNull($fresh->data);
            $this->assertSame(NotificationNeutralTitle::for($row->domain, $row->action), $fresh->title);
            $this->assertNull($fresh->body);
            $item = $this->inboxItem($row->principal, $row);
            $this->assertSame(NotificationNeutralTitle::for($row->domain, $row->action), $item['title']);
            $this->assertNull($item['body']);
            $this->assertNull($item['data']);
        }
    }

    public function test_a_lookup_that_fails_leaves_the_neutral_line_and_the_upgrade_goes_on(): void
    {
        $this->setUpCalendarsFixtures();
        $meet = $this->legacyRow('carol', 'meet', 'started', [
            'actor' => 'Bob', 'room' => self::ROOM, 'summary' => 'Standup',
        ], 'Bob started Standup', null, tag: 'meet.started');
        // The Meet lookup reads this table: without it the lookup throws.
        DB::connection('wgw')->getSchemaBuilder()->drop('calendarobject_facts');
        $warnings = [];
        Event::listen(MessageLogged::class, static function (MessageLogged $logged) use (&$warnings): void {
            if ($logged->level === 'warning') {
                $warnings[] = [$logged->message, $logged->context['kind'] ?? null];
            }
        });

        $this->migrate();

        $fresh = $this->fresh($meet);
        $this->assertNull($fresh->data);
        $this->assertSame(NotificationNeutralTitle::for('meet', 'started'), $fresh->title);
        $this->assertNull($fresh->body);
        $this->assertContains(['notification_references_rewrite_failed', 'meet.started'], $warnings);
    }

    public function test_the_previous_releases_updater_process_can_run_it(): void
    {
        $this->setUpCalendarsFixtures();
        $this->seedSharedTeamForEveryone();
        $channelId = $this->chatChannel('General');
        $this->postChat($channelId, 'AA', 'hey @bob please look', ['bob']);

        // The old updater swaps the files and migrates in its own process, which
        // registered the old provider: the views and their sources are not bound.
        $this->assertMigratesLikeNew('bob', $this->row('bob', 'chat', 'mentioned'), ['channelScope'], lost: ['channelScope'], oldUpdaterProcess: true);
    }

    public function test_kinds_without_a_source_are_untouched(): void
    {
        $this->setUpCalendarsFixtures();
        $security = $this->legacyRow('alice', 'security', 'app_password_needed', null, 'App passwords are needed from 1 Feb', 'Create one before then.', tag: 'security.app_password_needed');
        $other = $this->legacyRow('alice', 'drive', 'something_else', ['actor' => 'Bob', 'summary' => 'kept'], 'Bob did something', 'kept');
        $before = $this->snapshot();

        $this->migrate();

        $this->assertSame($before, $this->snapshot());
        $this->assertSame('App passwords are needed from 1 Feb', $this->fresh($security)->title);
        $this->assertSame(['actor' => 'Bob', 'summary' => 'kept'], $this->fresh($other)->data);
    }

    public function test_running_it_again_changes_nothing(): void
    {
        $this->setUpCalendarsFixtures();
        $this->seedSharedTeamForEveryone();
        $channelId = $this->chatChannel('General');
        $this->postChat($channelId, 'AC', 'hello team');
        // One row as written today, one as written before #3034, one that cannot be recovered.
        $legacy = $this->legacyRow('bob', 'chat', 'message_posted', [
            ...$this->inboxItem('carol', $this->row('carol', 'chat', 'message_posted'))['data'],
        ], 'Alice sent a message in #general', 'hello team', tag: 'chat.message:'.self::ID_PREFIX.'AC');
        $this->legacyRow('bob', 'docs', 'shared', ['actor' => 'Bob', 'path' => '/nowhere.md'], 'Bob shared nowhere.md with you', null);

        $this->migrate();
        $once = $this->snapshot();
        $this->assertNotNull($this->fresh($legacy)->data);

        $this->assertSame(0, app(NotificationReferencesRewrite::class)->run());
        $this->migrate();
        $this->assertSame($once, $this->snapshot());
    }

    public function test_down_is_one_way_and_keeps_the_rows(): void
    {
        $this->setUpCalendarsFixtures();
        $row = $this->legacyRow('alice', 'drive', 'something_else', ['actor' => 'Bob'], 'Bob did something', null);
        $before = $this->snapshot();

        $migration = require database_path(self::MIGRATION);
        $migration->down();

        $this->assertSame($before, $this->snapshot());
        $this->assertSame($row->id, $this->fresh($row)->id);
    }

    /**
     * Turns a row a producer wrote today back into the shape rows had before
     * #3034, migrates, and checks the row then holds only references and
     * reads as it did.
     *
     * @param  list<string>  $newKeys  keys rows did not store before #3034
     * @param  array<string, mixed>  $legacy  text facts that differ from what the row reads today
     * @param  array<string, mixed>  $columns  columns that differed before #3034
     * @param  list<string>  $lost  facts the migration cannot recover
     * @param  list<string>  $readFromSource  references a rewritten row leaves to the source (the author of a comment)
     * @param  bool  $oldUpdaterProcess  migrate without the views bound, as the previous release's updater does
     */
    private function assertMigratesLikeNew(string $reader, Notification $row, array $newKeys, array $legacy = [], array $columns = [], array $lost = [], array $readFromSource = [], bool $oldUpdaterProcess = false): void
    {
        $kind = $row->domain.'.'.$row->action;
        $before = $this->inboxItem($reader, $row);
        $this->assertIsArray($before['data'], $kind.' resolves before the test turns it back');
        $references = $this->fresh($row)->data;
        $this->assertIsArray($references);

        $legacyData = [...array_diff_key($before['data'], array_flip($newKeys)), ...$legacy];
        Notification::query()->whereKey($row->id)->update([
            'data' => json_encode($legacyData, JSON_THROW_ON_ERROR),
            'title' => 'Title back then',
            'body' => 'Body back then',
            ...$columns,
        ]);
        $served = $this->inboxItem($reader, $row)['data'];
        $this->assertIsArray($served);
        ksort($served);
        ksort($legacyData);
        $this->assertSame($legacyData, $served, $kind.' is served from its stored text before the migration');

        if ($oldUpdaterProcess) {
            unset($this->app[NotificationViews::class], $this->app[ExternalNotifications::class]);
            $this->assertFalse($this->app->bound(NotificationViews::class));
        }
        $this->migrate();

        $after = $this->fresh($row);
        $this->assertSame(NotificationNeutralTitle::for($row->domain, $row->action), $after->title, $kind);
        $this->assertNull($after->body, $kind);
        $this->assertIsArray($after->data, $kind);
        foreach (self::TEXT_KEYS as $key) {
            $this->assertArrayNotHasKey($key, $after->data, $kind.' keeps no '.$key);
        }
        $this->assertEqualsCanonicalizing(
            array_keys(array_filter(array_diff_key($references, array_flip([...$lost, ...$readFromSource])), static fn (mixed $value): bool => $value !== null)),
            array_keys(array_filter($after->data, static fn (mixed $value): bool => $value !== null)),
            $kind.' keeps the keys a new row keeps',
        );
        $item = $this->inboxItem($reader, $row);
        $this->assertSame($before['title'], $item['title'], $kind);
        $this->assertSame($before['body'], $item['body'], $kind);
        $expected = array_diff_key($before['data'], array_flip($lost));
        ksort($expected);
        $actual = $item['data'];
        $this->assertIsArray($actual, $kind);
        ksort($actual);
        $this->assertSame($expected, $actual, $kind.' reads as a new row does');
    }

    private function migrate(): void
    {
        $migration = require database_path(self::MIGRATION);
        $migration->up();
        $this->app->forgetScopedInstances();
    }

    /**
     * @param  array<string, mixed>|null  $data
     */
    private function legacyRow(string $principal, string $domain, string $action, ?array $data, string $title, ?string $body, ?string $tag = null): Notification
    {
        return Notification::query()->create([
            'id' => (string) Str::ulid(),
            'principal' => $principal,
            'event_id' => (string) Str::ulid(),
            'domain' => $domain,
            'action' => $action,
            'data' => $data,
            'title' => $title,
            'body' => $body,
            'navigate' => '/',
            'tag' => $tag,
            'dedupe_key' => $principal.':'.Str::ulid(),
            'created_at' => Carbon::now(),
        ]);
    }

    /**
     * @return list<array<mixed>>
     */
    private function snapshot(): array
    {
        return array_values(DB::connection('wgw')->table('notifications')->orderBy('id')->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all());
    }

    private function fresh(Notification $row): Notification
    {
        $fresh = Notification::query()->find($row->id);
        $this->assertNotNull($fresh);

        return $fresh;
    }

    private function row(string $principal, string $domain, string $action): Notification
    {
        $rows = $this->rows($principal, $domain, $action);
        $this->assertNotSame([], $rows, "no {$domain}.{$action} row for {$principal}");

        return $rows[0];
    }

    /**
     * @return list<Notification>
     */
    private function rows(string $principal, string $domain, string $action): array
    {
        return array_values(Notification::query()->where('principal', $principal)->where('domain', $domain)
            ->where('action', $action)->orderByDesc('id')->get()->all());
    }

    /**
     * @return array<string, mixed>
     */
    private function inboxItem(string $username, Notification $row): array
    {
        $this->app->forgetScopedInstances();
        foreach ((array) $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list') as $item) {
            if (is_array($item) && ($item['id'] ?? null) === $row->id) {
                return $item;
            }
        }
        $this->fail("row {$row->id} is not in the inbox of {$username}");
    }

    private function chatChannel(string $name): string
    {
        $channelId = (string) $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => $name, 'kind' => 'channel',
        ])->assertCreated()->json('id');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$channelId, [
            'shareWith' => ['bob' => ['mayWriteAll' => true], 'carol' => ['mayWriteAll' => true]],
        ])->assertOk();

        return $channelId;
    }

    /**
     * @param  list<string>  $mentions
     */
    private function postChat(string $channelId, string $suffix, string $body, array $mentions = []): void
    {
        $this->asUser('alice')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', [
            'id' => self::ID_PREFIX.$suffix,
            'body' => $body,
            'mentions' => array_map(static fn (string $id): array => ['id' => $id, 'displayName' => ucfirst($id)], $mentions),
        ])->assertCreated();
    }

    /** Bob's event linking the room, carol invited; returns its uid. */
    private function calendarMeeting(): string
    {
        $this->jmapAs('bob', [['CalendarEvent/set', ['accountId' => 'bob', 'create' => ['m' => [
            'calendarIds' => ['default' => true],
            'title' => 'Meet link call',
            'start' => '2030-03-01T10:00:00Z',
            'end' => '2030-03-01T10:30:00Z',
            'links' => ['conf' => ['@type' => 'Link', 'href' => self::ORIGIN.'/meet/meetings/'.self::ROOM, 'rel' => 'describedby']],
            'participants' => [
                'org' => ['@type' => 'Participant', 'email' => 'bob@example.test', 'roles' => ['owner']],
                'att1' => ['@type' => 'Participant', 'email' => 'carol@example.test', 'roles' => ['attendee'], 'participationStatus' => 'accepted'],
            ],
        ]]], 'c0']])->assertOk();
        $uid = CalendarObject::query()
            ->whereIn('calendarid', CalendarInstance::query()->where('principaluri', 'principals/bob')->pluck('calendarid'))
            ->where('componenttype', 'VEVENT')->orderByDesc('id')->value('uid');
        $this->assertIsString($uid);

        return $uid;
    }

    private function startMeeting(string $username, string $room): void
    {
        $this->asUser($username)->postJson('/api/v1/meetings/rooms', ['room' => $room, 'ownerPrincipal' => 'u:'.$username])->assertCreated();
        Notification::query()->delete();
        $this->asUser($username)->postJson('/api/v1/rooms/'.$room.'/participants', ['peerId' => $username.'-peer', 'name' => ucfirst($username)])->assertOk();
    }

    private function shareDoc(string $path): void
    {
        $this->asUser('bob')->postJson('/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated();
    }

    private function docComment(string $path, string $suffix, string $as, string $body): void
    {
        $this->asUser($as)->postJson('/api/v1/files/threads?path='.urlencode($path), [
            'id' => self::ID_PREFIX.$suffix,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ])->assertCreated();
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patchTask(string $username, string $taskId, array $patch): void
    {
        $url = '/api/v1/tasks/items/'.$taskId;
        $etag = (string) $this->asUser($username)->getJson($url)->assertOk()->json('etag');
        $this->asUser($username)->patchJson($url, $patch, $this->withIfMatch($etag))->assertOk();
    }

    private function remind(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'reminded-event.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID
            ."\r\nSUMMARY:Standup\r\nDTSTART:20260912T121500Z\r\nDTEND:20260912T131500Z\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\n"
            ."TRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
        $this->seedTaskViaPdo('bob', 'reminded-task.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:".self::TASK_UID
            ."\r\nSUMMARY:Pay rent\r\nDUE:20260912T121000Z\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\n"
            ."DESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n");
        app(AlertDueScheduler::class)->scan($now);
    }

    /**
     * @param  list<string>  $attendees
     */
    private function invite(string $organizer, string $title, array $attendees, string $location): string
    {
        $participants = ['org' => ['@type' => 'Participant', 'email' => $organizer.'@example.test', 'roles' => ['owner']]];
        foreach ($attendees as $attendee) {
            $participants['a'.count($participants)] = [
                '@type' => 'Participant', 'email' => $attendee.'@example.test', 'roles' => ['attendee'],
                'expectReply' => true, 'participationStatus' => 'needs-action',
            ];
        }
        $id = (string) $this->jmapAs($organizer, [['CalendarEvent/set', ['accountId' => $organizer, 'create' => ['e' => [
            'calendarIds' => ['default' => true],
            'title' => $title,
            'start' => '2030-01-15T10:00:00Z',
            'end' => '2030-01-15T10:30:00Z',
            'participants' => $participants,
            'locations' => ['l' => ['@type' => 'Location', 'name' => $location]],
        ]]], 'c0']])->assertOk()->json('methodResponses.0.1.created.e.id');
        $this->assertNotSame('', $id);

        return $id;
    }

    private function reply(string $attendee, string $uid, string $status): void
    {
        $calendars = CalendarInstance::query()->where('principaluri', 'principals/'.$attendee)->pluck('calendarid');
        $copy = CalendarObject::query()->where('uid', $uid)->whereIn('calendarid', $calendars)->first();
        $this->assertNotNull($copy);
        $this->jmapAs($attendee, [['CalendarEvent/set', ['accountId' => $attendee, 'update' => [
            pathinfo((string) $copy->uri, PATHINFO_FILENAME) => ['participants' => [
                'org' => ['@type' => 'Participant', 'email' => 'bob@example.test', 'roles' => ['owner']],
                'att' => ['@type' => 'Participant', 'email' => $attendee.'@example.test', 'roles' => ['attendee'], 'participationStatus' => $status],
            ]],
        ]], 'c0']])->assertOk();
    }

    private function uidOf(string $username, string $eventId): string
    {
        $uid = (string) $this->jmapAs($username, [['CalendarEvent/get', ['accountId' => $username, 'ids' => [$eventId]], 'c0']])
            ->assertOk()->json('methodResponses.0.1.list.0.uid');
        $this->assertNotSame('', $uid);

        return $uid;
    }

    /**
     * @param  array<string, mixed>  $arguments
     */
    private function calendarSet(string $username, array $arguments): void
    {
        $response = $this->jmapAs($username, [['Calendar/set', ['accountId' => $username, ...$arguments], 'c0']])->assertOk();
        $this->assertEmpty($response->json('methodResponses.0.1.notUpdated'));
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     * @return TestResponse<Response>
     */
    private function jmapAs(string $username, array $methodCalls): TestResponse
    {
        return $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => $methodCalls,
        ]);
    }
}
