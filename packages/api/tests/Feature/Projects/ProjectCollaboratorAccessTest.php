<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Models\CalendarInstance;
use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\GroupMember;
use App\Models\MeetReservation;
use App\Models\ProjectResource;
use App\Services\Auth\AuthTokenService;
use App\Services\Drive\DriveService;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeRootMarkers;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Projects\ProjectKind;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\Tasks\TasksJmapClient;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk B: a collaborator reaches the Project's calendar, task list, notebook,
 * channel and Drive folder through the web API, with a member's item rights and no management.
 * Loose Team items and other Projects stay out. The grant is computed on read, so a removal or a
 * new resource counts at once.
 *
 * World: {@see ProjectsWorld}. bob is team admin of T1, dave a member of T1; carol runs T2.
 */
final class ProjectCollaboratorAccessTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;
    use TasksOverJmap;

    private const ULID = '01JZ0000000000000000000001';

    private string $guest;

    /** @var array<string, mixed> */
    private array $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->guest = $this->seedGuest()->username;
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_the_collaborator_lists_exactly_the_projects_collections(): void
    {
        $this->createProject('bob', 't1', 'Other');
        $ids = $this->resources();

        $this->assertSame([$ids['taskListId']], $this->teamOwned($this->collaboratorTasks($this->guest)->taskLists()->assertSucceeded()->json('list')));
        $this->assertSame([$ids['notebookId']], $this->teamOwned($this->as($this->guest)->getJson('/api/v1/notes/notebooks')->assertOk()->json('list')));
        $this->assertSame([$ids['channelId']], $this->teamOwned($this->as($this->guest)->getJson('/api/v1/chat/channels')->assertOk()->json('list')));
        $calendars = $this->jmap($this->guest, JmapCapabilities::CALENDARS, [['Calendar/get', ['accountId' => $this->guest], 'g']]);
        $this->assertSame([$ids['calendarId']], $this->teamOwned($calendars->json('methodResponses.0.1.list')));
    }

    public function test_the_collaborator_reads_and_writes_items_like_a_member(): void
    {
        $ids = $this->resources();

        $this->collaboratorTasks($this->guest)->create(['taskListIds' => [$ids['taskListId'] => true], 'title' => 'Book the venue'])
            ->assertSucceeded();
        $this->as($this->guest)->postJson('/api/v1/notes/items', ['notebookId' => $ids['notebookId'], 'title' => 'Venues', 'body' => 'Three halls.'])
            ->assertCreated();
        $this->as($this->guest)->postJson('/api/v1/chat/channels/'.$ids['channelId'].'/messages', ['id' => self::ULID, 'body' => 'hello from outside'])
            ->assertCreated();
        $created = $this->jmap($this->guest, JmapCapabilities::CALENDARS, [['CalendarEvent/set', ['accountId' => $this->guest, 'create' => ['e' => [
            'calendarIds' => [$ids['calendarId'] => true],
            'title' => 'Venue visit',
            'start' => '2030-03-01T10:00:00Z',
            'end' => '2030-03-01T11:00:00Z',
        ]]], 'c']])->json('methodResponses.0.1');
        $this->assertArrayHasKey('e', $created['created'] ?? [], json_encode($created) ?: '');

        // A member sees what the collaborator wrote.
        $this->assertSame(['Book the venue'], array_column($this->tasksAs('dave')->tasksIn($ids['taskListId'])->assertSucceeded()->json('list'), 'title'));
        $this->assertSame('hello from outside', $this->asUser('dave')->getJson('/api/v1/chat/channels/'.$ids['channelId'].'/messages')->assertOk()->json('list.0.body'));
    }

    public function test_the_collaborator_updates_and_deletes_items_by_id(): void
    {
        $ids = $this->resources();
        $task = (string) $this->tasksAs('dave')->create(['taskListIds' => [$ids['taskListId'] => true], 'title' => 'Draft'])->assertSucceeded()->json('id');
        $note = (string) $this->asUser('dave')->postJson('/api/v1/notes/items', ['notebookId' => $ids['notebookId'], 'title' => 'Draft', 'body' => 'x'])->assertCreated()->json('id');
        $this->as($this->guest)->postJson('/api/v1/chat/channels/'.$ids['channelId'].'/messages', ['id' => self::ULID, 'body' => 'typo'])->assertCreated();
        $event = $this->jmap('dave', JmapCapabilities::CALENDARS, [['CalendarEvent/set', ['accountId' => 'dave', 'create' => ['e' => [
            'calendarIds' => [$ids['calendarId'] => true], 'title' => 'Draft', 'start' => '2030-03-01T10:00:00Z', 'end' => '2030-03-01T11:00:00Z',
        ]]], 'c']])->json('methodResponses.0.1.created.e.id');

        $etag = (string) $this->collaboratorTasks($this->guest)->task($task)->assertSucceeded()->json('etag');
        $etag = (string) $this->collaboratorTasks($this->guest)->patch($task, ['title' => 'Final'], $etag)->assertSucceeded()->json('etag');
        $noteTag = (string) $this->as($this->guest)->getJson('/api/v1/notes/items/'.$note)->assertOk()->headers->get('ETag');
        $noteTag = (string) $this->as($this->guest)->patchJson('/api/v1/notes/items/'.$note, ['title' => 'Final'], ['If-Match' => $noteTag])->assertOk()->headers->get('ETag');
        $this->as($this->guest)->patchJson('/api/v1/chat/messages/'.self::ULID, ['body' => 'fixed'])->assertOk();
        $updated = $this->jmap($this->guest, JmapCapabilities::CALENDARS, [['CalendarEvent/set', ['accountId' => $this->guest, 'update' => [$event => ['title' => 'Final']]], 'u']]);
        $this->assertArrayHasKey((string) $event, $updated->json('methodResponses.0.1.updated') ?? [], (string) $updated->getContent());

        $this->collaboratorTasks($this->guest)->delete($task, $etag)->assertSucceeded();
        $this->as($this->guest)->deleteJson('/api/v1/notes/items/'.$note, [], ['If-Match' => $noteTag])->assertSuccessful();
        $this->as($this->guest)->deleteJson('/api/v1/chat/messages/'.self::ULID)->assertSuccessful();
    }

    public function test_the_collaborator_manages_nothing(): void
    {
        $ids = $this->resources();

        $this->collaboratorTasks($this->guest)->updateTaskList($ids['taskListId'], ['name' => 'Mine'])->assertSetError('forbidden');
        $this->collaboratorTasks($this->guest)->deleteTaskList($ids['taskListId'])->assertSetError('forbidden');
        $this->as($this->guest)->patchJson('/api/v1/notes/notebooks/'.$ids['notebookId'], ['color' => '#000000'])->assertForbidden();
        $this->as($this->guest)->deleteJson('/api/v1/chat/channels/'.$ids['channelId'])->assertForbidden();
        // Project writes: the guest gate refuses them, and outside the Team they answer like an unknown Project.
        $this->assertContains($this->as($this->guest)->patchJson('/api/v1/projects/'.$this->project['id'], ['name' => 'Mine'])->status(), [403, 404]);
        $calendar = $this->jmap($this->guest, JmapCapabilities::CALENDARS, [
            ['Calendar/set', ['accountId' => $this->guest, 'destroy' => [$ids['calendarId']], 'onDestroyRemoveEvents' => true], 'd'],
        ]);
        $this->assertSame('forbidden', $calendar->json('methodResponses.0.1.notDestroyed.'.$ids['calendarId'].'.type'));
    }

    public function test_the_collaborator_changes_no_sharing_and_publishes_no_feed(): void
    {
        $ids = $this->resources();

        // Revoke-all on each Project collection is refused.
        $this->collaboratorTasks($this->guest)->updateTaskList($ids['taskListId'], ['shareWith' => null])->assertSetError('forbidden');
        $this->as($this->guest)->patchJson('/api/v1/notes/notebooks/'.$ids['notebookId'], ['shareWith' => null])->assertForbidden();
        $this->as($this->guest)->patchJson('/api/v1/chat/channels/'.$ids['channelId'], ['shareWith' => null])->assertForbidden();
        $revoke = $this->jmap($this->guest, JmapCapabilities::CALENDARS, [
            ['Calendar/set', ['accountId' => $this->guest, 'update' => [$ids['calendarId'] => ['shareWith' => null]]], 'u'],
        ]);
        $this->assertSame('forbidden', $revoke->json('methodResponses.0.1.notUpdated.'.$ids['calendarId'].'.type'));

        // A federated collaborator in their own Team t2 cannot share the Project calendar with it.
        $federated = $this->federatedPerson($this->approvedPartner(), teams: ['t2'])->username;
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $federated])->assertCreated();
        $projectRows = fn (): int => CalendarInstance::query()->whereIn('calendarid', CalendarInstance::query()
            ->where('principaluri', 'principals/groups/t1')->pluck('calendarid'))->count();
        $before = $projectRows();
        $shared = $this->jmap($federated, JmapCapabilities::CALENDARS, [
            ['Calendar/set', ['accountId' => $federated, 'update' => [$ids['calendarId'] => ['shareWith' => ['groups/t2' => ['mayReadItems' => true]]]]], 's'],
        ]);
        $this->assertSame('forbidden', $shared->json('methodResponses.0.1.notUpdated.'.$ids['calendarId'].'.type'), (string) $shared->getContent());
        $this->collaboratorTasks($federated)->updateTaskList($ids['taskListId'], ['shareWith' => ['groups/t2' => ['mayReadItems' => true]]])->assertSetError('forbidden');
        // No sharee row was written on any of the Team's collections, so nothing reaches t2 over DAV.
        $this->assertSame($before, $projectRows());

        // Nor publish or remove the calendar's public feed.
        $this->as($federated)->postJson('/api/v1/calendars/'.$ids['calendarId'].'/feed')->assertForbidden();
        $this->as($federated)->deleteJson('/api/v1/calendars/'.$ids['calendarId'].'/feed')->assertForbidden();

        // The collection says so, and shows no sharee list.
        $list = $this->collaboratorTasks($this->guest)->taskList($ids['taskListId'])->assertSucceeded();
        $this->assertFalse($list->json('myRights.mayShare'));
        $this->assertNull($list->json('shareWith'));
        $calendar = $this->jmap($federated, JmapCapabilities::CALENDARS, [['Calendar/get', ['accountId' => $federated, 'ids' => [$ids['calendarId']]], 'g']]);
        $this->assertFalse($calendar->json('methodResponses.0.1.list.0.myRights.mayShare'), (string) $calendar->getContent());
        $this->assertNull($calendar->json('methodResponses.0.1.list.0.shareWith'));
    }

    public function test_loose_team_items_and_other_projects_are_refused(): void
    {
        $other = $this->createProject('bob', 't1', 'Other')['resources'];
        $team = $this->tasksAs('dave')->taskLists()->assertSucceeded()->json('list');
        $teamListIds = array_diff($this->ids($team), [$this->resources()['taskListId'], $other['taskListId']]);
        $this->assertNotSame([], $teamListIds);

        foreach ([...$teamListIds, $other['taskListId']] as $listId) {
            $this->collaboratorTasks($this->guest)->taskList($listId)->assertSetError('notFound');
            $refused = $this->collaboratorTasks($this->guest)->create(['taskListIds' => [$listId => true], 'title' => 'x'])->assertRefused();
            $this->assertContains($refused->error()['type'] ?? null, ['forbidden', 'notFound', 'invalidProperties'], $listId);
        }
        $this->as($this->guest)->getJson('/api/v1/chat/channels/'.$other['channelId'].'/messages')->assertNotFound();
        $this->as($this->guest)->getJson('/api/v1/notes/notebooks/'.$other['notebookId'])->assertNotFound();
    }

    public function test_the_collaborator_sees_only_their_project_in_the_project_list(): void
    {
        $this->createProject('bob', 't1', 'Other');

        $list = $this->as($this->guest)->getJson('/api/v1/projects')->assertOk()->json('list');

        $this->assertSame([$this->project['id']], array_column($list, 'id'));
        $this->assertFalse($list[0]['mayManage']);
        $this->as($this->guest)->getJson('/api/v1/projects/'.$this->project['id'])->assertOk()->assertJsonPath('name', 'Launch');
    }

    public function test_removal_ends_access_at_once(): void
    {
        $ids = $this->resources();
        $this->collaboratorTasks($this->guest)->taskList($ids['taskListId'])->assertSucceeded();

        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$this->guest)->assertNoContent();

        $this->collaboratorTasks($this->guest)->taskList($ids['taskListId'])->assertSetError('notFound');
        $this->as($this->guest)->getJson('/api/v1/chat/channels/'.$ids['channelId'].'/messages')->assertNotFound();
        $this->as($this->guest)->getJson('/api/v1/projects/'.$this->project['id'])->assertNotFound();
        $this->assertSame([], $this->as($this->guest)->getJson('/api/v1/projects')->assertOk()->json('list'));
    }

    public function test_a_resource_follows_the_registry_at_once(): void
    {
        $ids = $this->resources();
        ProjectResource::query()->where('project_id', $this->project['id'])->where('kind', ProjectKind::TaskList->value)->delete();

        $this->collaboratorTasks($this->guest)->taskList($ids['taskListId'])->assertSetError('notFound');

        // A team admin's read repairs the Project with a new task list: reachable at once.
        $repaired = $this->asUser('bob')->getJson('/api/v1/projects/'.$this->project['id'])->assertOk()->json('resources.taskListId');
        $this->assertNotSame($ids['taskListId'], $repaired);
        $this->collaboratorTasks($this->guest)->taskList($repaired)->assertSucceeded();
    }

    public function test_the_drive_folder_subtree_is_editable_but_not_its_root_or_the_team_drive(): void
    {
        $folder = (string) $this->asUser('bob')->getJson('/api/v1/projects/'.$this->project['id'])->json('resources.driveFolderPath');
        $this->assertNotSame('', $folder);
        $principal = ['username' => $this->guest, 'role' => 'user'];
        $authorizer = $this->app->make(DriveShareAuthorizer::class);

        $inside = $authorizer->effectiveRights($folder.'/brief.md', $principal);
        $this->assertTrue($inside['mayView']);
        $this->assertTrue($inside['mayEditContent']);
        $this->assertTrue($inside['mayManageStructure']);
        $this->assertFalse($inside['mayShare']);
        $this->assertFalse($authorizer->effectiveRights($folder, $principal)['mayShare']);
        $this->assertSame($folder, $authorizer->scopeRootFor($folder.'/brief.md', $principal));
        $this->assertFalse($authorizer->mayView('/groups/t1', $principal));
        $this->assertFalse($authorizer->mayView('/groups/t1/elsewhere.md', $principal));

        $roots = $this->app->make(FileNodeAccountSupport::class)->rootsFor($this->guest);
        $this->assertContains(ltrim($folder, '/'), $roots);
        $this->assertNotContains('groups/t1', $roots);
    }

    public function test_a_write_in_the_drive_folder_moves_the_collaborators_file_node_marker(): void
    {
        // #2983: the collaborator's FileNode state hashes the marker of the Project folder root,
        // so a write inside the folder must bump that marker, not only the Team root.
        $folder = ltrim((string) $this->asUser('bob')->getJson('/api/v1/projects/'.$this->project['id'])->json('resources.driveFolderPath'), '/');
        $markers = $this->app->make(FileNodeRootMarkers::class);
        $this->assertContains($folder, $markers->rootsForKey($folder.'/notes/brief.md'));
        $this->assertNotContains($folder, $markers->rootsForKey('groups/t1/Elsewhere/x.md'));
        $before = $markers->markersFor([$folder])[$folder];

        $drive = $this->app->make(DriveService::class);
        $drive->createItem(['username' => 'bob', 'role' => 'user'], 'brief.md', 'file', '/'.$folder);
        $this->assertGreaterThan($before, $markers->markersFor([$folder])[$folder]);

        // A write elsewhere in the Team Drive leaves the collaborator's root alone.
        $after = $markers->markersFor([$folder])[$folder];
        $drive->createItem(['username' => 'bob', 'role' => 'user'], 'agenda.md', 'file', '/groups/t1');
        $this->assertSame($after, $markers->markersFor([$folder])[$folder]);
    }

    public function test_an_earlier_view_share_does_not_cap_the_collaborator(): void
    {
        $folder = (string) $this->asUser('bob')->getJson('/api/v1/projects/'.$this->project['id'])->json('resources.driveFolderPath');
        $share = DriveShare::query()->create(['id' => (string) Str::uuid(), 'path' => $folder.'/brief.md', 'owner_username' => 'bob', 'kind' => 'member', 'default_access' => 'view']);
        DriveShareGrant::query()->create(['id' => (string) Str::uuid(), 'share_id' => $share->id, 'grantee_type' => 'user', 'grantee_user' => $this->guest, 'access' => 'view', 'status' => 'active']);

        $rights = $this->app->make(DriveShareAuthorizer::class)->effectiveRights($folder.'/brief.md', ['username' => $this->guest, 'role' => 'user']);
        $this->assertTrue($rights['mayEditContent']);
        $this->assertFalse($rights['mayShare']);
    }

    public function test_a_federated_collaborator_gets_the_same_access(): void
    {
        $federated = $this->federatedPerson($this->approvedPartner())->username;
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $federated])->assertCreated();

        $this->assertSame([$this->resources()['taskListId']], $this->teamOwned($this->collaboratorTasks($federated)->taskLists()->assertSucceeded()->json('list')));
    }

    public function test_the_collaborator_reserves_a_meet_room_for_the_projects_team_only(): void
    {
        $members = GroupMember::query()->count();
        $instances = CalendarInstance::query()->count();
        $this->as($this->guest)->postJson('/api/v1/meetings/rooms', ['room' => 'abcd-efgh-jklm', 'ownerPrincipal' => 'groups/t1'])
            ->assertCreated();
        $row = MeetReservation::query()->find('abcd-efgh-jklm');
        $this->assertNotNull($row);
        $this->assertSame('groups/t1', $row->owner_principal);
        $this->assertSame($members, GroupMember::query()->count());
        $this->assertSame($instances, CalendarInstance::query()->count());

        // Another Team, and the Team after removal, are refused.
        $this->as($this->guest)->postJson('/api/v1/meetings/rooms', ['room' => 'abcd-efgh-jkln', 'ownerPrincipal' => 'groups/t2'])
            ->assertForbidden();
        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$this->guest)->assertSuccessful();
        $this->as($this->guest)->postJson('/api/v1/meetings/rooms', ['room' => 'abcd-efgh-jkmn', 'ownerPrincipal' => 'groups/t1'])
            ->assertForbidden();
    }

    /** @return array<string, string> */
    private function resources(): array
    {
        /** @var array<string, string> */
        return $this->project['resources'];
    }

    /**
     * @param  list<array<string, mixed>>|null  $list
     * @return list<string>
     */
    private function ids(?array $list): array
    {
        return array_values(array_map(static fn (array $item): string => (string) $item['id'], $list ?? []));
    }

    /**
     * The ids in a collection list that a Team owns: everything but the user's own collections
     * (a personal inbox, for example).
     *
     * @param  list<array<string, mixed>>|null  $list
     * @return list<string>
     */
    private function teamOwned(?array $list): array
    {
        $ids = $this->ids($list);
        $teamIds = array_map(static fn (mixed $id): string => (string) $id, $this->project['resources']);

        return array_values(array_filter($ids, fn (string $id): bool => in_array($id, $teamIds, true) || $this->isTeamCollectionId($id)));
    }

    private function isTeamCollectionId(string $id): bool
    {
        return CalendarInstance::query()->where('uri', $id)->where('principaluri', 'like', 'principals/groups/%')->exists()
            || str_starts_with($id, 'group-');
    }

    /** Guests have no password, so the token comes from the service, as in as(). */
    private function collaboratorTasks(string $username): TasksJmapClient
    {
        return $this->tasksAs($username, (string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(string $username, string $capability, array $calls): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $calls,
        ])->assertOk();
    }
}
