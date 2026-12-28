<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarInstance;
use App\Models\CalendarShareDismissal;
use App\Models\GroupMember;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\VapidPushService;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\DataProvider;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Collection shares keep references, not text (#3034, chunk B4): a row
 * stores the sharer's username, today's collection id, the internal
 * calendar id and the access; the bell and Web Push name the collection as
 * the reader's own copy names it now, while the share lasts.
 */
final class CollectionSharedReferencesTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use TasksOverJmap;

    private const SENTINEL = 'Sentinel-e07d';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->setAppSetting(WgwSettings::TASKS_ENABLED, true);
        $this->seedDefaultCalendarFor('alice');
        foreach (['bob', 'alice'] as $username) {
            app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/'.$username);
            app(InboxTaskListProvisioner::class)->ensureForPrincipal('principals/'.$username);
        }
        $this->seedSharedTeamForEveryone();
    }

    /**
     * @return array<string, array{0: string, 1: string, 2: string, 3: string}>
     */
    public static function kinds(): array
    {
        return [
            'calendar' => ['calendar', 'shared', 'calendarId', 'A calendar was shared with you'],
            'notes' => ['notes', 'shared', 'notebookId', 'A notebook was shared with you'],
            'tasks' => ['tasks', 'list_shared', 'taskListId', 'A task list was shared with you'],
        ];
    }

    /**
     * The collection's name is checked by key, not by the sentinel: a
     * notebook's or task list's id is a slug of its first name, and that id
     * is the reference.
     */
    #[DataProvider('kinds')]
    public function test_a_share_row_holds_no_collection_name_or_sharer_name(string $domain, string $action, string $idKey, string $neutral): void
    {
        Principal::query()->where('uri', 'principals/bob')->update(['displayname' => 'Bob '.self::SENTINEL]);
        $this->share($domain, 'Plans');

        $row = $this->row($domain, $action);
        $this->assertStringNotContainsString(
            strtolower(self::SENTINEL),
            strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
        );
        $this->assertSame($neutral, $row->title);
        $this->assertNull($row->body);
        $this->assertIsArray($row->data);
        foreach (['actor', 'collectionName', 'calendarName', 'notebookName', 'listName'] as $key) {
            $this->assertArrayNotHasKey($key, $row->data);
        }
        $this->assertSame('bob', $row->data['actorUsername'] ?? null);
        $this->assertIsString($row->data[$idKey] ?? null);
        $this->assertIsInt($row->data['internalCalendarId'] ?? null);
        $this->assertSame('read', $row->data['access'] ?? null);
    }

    #[DataProvider('kinds')]
    public function test_the_bell_and_push_show_the_same_text_as_before(string $domain, string $action): void
    {
        $this->share($domain, 'Plans');
        $noun = ['calendar' => 'calendar', 'notes' => 'notebook', 'tasks' => 'task list'][$domain];

        $item = $this->inbox()[0];
        $this->assertSame('Bob shared Plans with you', $item['title']);
        $this->assertSame($noun.' access: read', $item['body']);
        $this->assertSame('Bob', $item['data']['actor']);

        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row($domain, $action));
        $this->assertSame('Bob shared Plans with you', $push['title']);
        $this->assertSame($noun.' access: read', $push['body']);
        $this->assertSame('Bob', $push['data']['actor']);
        $this->assertSame('bob', $push['data']['actorUsername']);
    }

    #[DataProvider('kinds')]
    public function test_the_collection_is_named_as_the_readers_copy_names_it_now(string $domain, string $action): void
    {
        $this->share($domain, 'Plans');
        $calendarId = (int) $this->row($domain, $action)->data['internalCalendarId'];
        CalendarInstance::query()->where('principaluri', 'principals/alice')->where('calendarid', $calendarId)
            ->update(['displayname' => 'Bob plans']);

        $this->assertSame('Bob shared Bob plans with you', $this->inbox()[0]['title']);
    }

    #[DataProvider('kinds')]
    public function test_an_ended_share_shows_the_neutral_line(string $domain, string $action, string $idKey, string $neutral): void
    {
        $this->share($domain, 'Plans');
        $calendarId = (int) $this->row($domain, $action)->data['internalCalendarId'];
        CalendarInstance::query()->where('principaluri', 'principals/alice')->where('calendarid', $calendarId)
            ->where('access', '!=', SharingPlugin::ACCESS_SHAREDOWNER)->delete();

        $item = $this->inbox()[0];
        $this->assertSame($neutral, $item['title']);
        $this->assertNull($item['data']);
    }

    #[DataProvider('kinds')]
    public function test_a_dismissed_share_shows_the_neutral_line(string $domain, string $action, string $idKey, string $neutral): void
    {
        $this->share($domain, 'Plans');
        $calendarId = (int) $this->row($domain, $action)->data['internalCalendarId'];
        CalendarShareDismissal::query()->create(['username' => 'alice', 'calendarid' => $calendarId, 'dismissed_at' => now()]);

        $item = $this->inbox()[0];
        $this->assertSame($neutral, $item['title']);
        $this->assertNull($item['data']);
    }

    #[DataProvider('kinds')]
    public function test_a_hidden_grant_shows_the_neutral_line(string $domain, string $action, string $idKey, string $neutral): void
    {
        $this->share($domain, 'Plans');
        $team = Principal::query()->where('uri', 'principals/groups/colleagues')->firstOrFail();
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        GroupMember::query()->where('principal_id', $team->id)->where('member_id', $alice->id)->delete();

        $item = $this->inbox()[0];
        $this->assertSame($neutral, $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $this->share('notes', 'Plans');
        Notification::query()->where('principal', 'alice')->update(['data' => json_encode([
            'actor' => 'Bob', 'access' => 'read', 'notebookName' => 'Name back then', 'notebookId' => 'x',
            'collectionName' => 'Name back then', 'collectionId' => 'x',
        ], JSON_THROW_ON_ERROR)]);

        $this->assertSame('Bob shared Name back then with you', $this->inbox()[0]['title']);
    }

    private function share(string $domain, string $name): void
    {
        $grant = ['alice' => ['mayReadItems' => true]];
        match ($domain) {
            'notes' => $this->asBob()->patchJson('/api/v1/notes/notebooks/'.$this->created('/api/v1/notes/notebooks', $name), [
                'shareWith' => $grant,
            ])->assertOk(),
            'tasks' => $this->tasksAs('bob')->updateTaskList((string) $this->tasksAs('bob')->createTaskList(['name' => $name])->assertSucceeded()->json('id'), [
                'shareWith' => $grant,
            ])->assertSucceeded(),
            default => $this->asBob()->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
                'methodCalls' => [['Calendar/set', ['accountId' => 'bob', 'create' => ['c' => [
                    'id' => 'plans', 'name' => $name, 'shareWith' => $grant,
                ]]], 'c0']],
            ])->assertOk()->assertJsonPath('methodResponses.0.1.created.c.id', 'plans'),
        };
    }

    private function created(string $url, string $name): string
    {
        return (string) $this->asBob()->postJson($url, ['name' => $name])->assertCreated()->json('id');
    }

    private function row(string $domain, string $action): Notification
    {
        $row = Notification::query()->where('principal', 'alice')->where('domain', $domain)->where('action', $action)->first();
        $this->assertNotNull($row);

        return $row;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(): array
    {
        $this->app->forgetScopedInstances();

        return $this->withBearer($this->issueBearerTokenFor('alice'))->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    private function asBob()
    {
        return $this->withBearer($this->userBearerToken());
    }
}
