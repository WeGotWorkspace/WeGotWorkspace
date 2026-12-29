<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Models\ProjectResource;
use App\Services\Auth\AuthTokenService;
use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapCapabilities;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Notify\ChatMentionedNotify;
use App\Services\Notify\NotificationInboxService;
use App\Services\Projects\ProjectKind;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\Calendars\CalendarExtrasJmapClient;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\CollectionMetadataStateAssertions;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\Tasks\TasksJmapClient;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk C: who a Project collaborator sees, and who sees them. Inside the Project's
 * items both sides pick from the Project audience (the Team's members plus the Project's
 * collaborators). Team-wide surfaces never show a collaborator. One test per surface.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1, carol in t2.
 *
 * @internal
 */
final class ProjectCollaboratorAudienceTest extends WgwDatabaseTestCase
{
    use CalendarExtrasOverJmap;
    use CollectionMetadataStateAssertions;
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;
    use TasksOverJmap;

    private const ULID = '01JZ0000000000000000000002';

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

    // Pickers inside the Project, both sides.

    public function test_the_project_people_list_is_the_team_plus_the_collaborators_for_both_sides(): void
    {
        foreach (['dave', $this->guest] as $viewer) {
            $list = $this->as($viewer)->getJson('/api/v1/projects/'.$this->project['id'].'/people')->assertOk()->json('list');
            $this->assertSame(['bob', 'dave', $this->guest], $this->usernames($list), $viewer);
            $this->assertSame(['bob' => 'local', 'dave' => 'local', $this->guest => 'guest'], array_column($list, 'origin', 'username'));
            $this->assertNull(array_column($list, 'email', 'username')[$this->guest], 'a guest has no calendar address');
        }
        $this->as('carol')->getJson('/api/v1/projects/'.$this->project['id'].'/people')->assertNotFound();
    }

    public function test_the_task_assignee_picker_shows_the_project_audience_to_both_sides(): void
    {
        $listId = $this->resources()['taskListId'];

        $this->assertSame(['bob', 'dave', $this->guest], $this->sorted($this->members('dave', $listId)));
        $this->assertSame(['bob', 'dave', $this->guest], $this->sorted($this->members($this->guest, $listId)));
    }

    public function test_a_member_assigns_a_collaborator_and_a_collaborator_assigns_a_member(): void
    {
        $listId = $this->resources()['taskListId'];

        $this->tasksAs('dave')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Outside help',
            'participants' => ['u:'.$this->guest => ['@type' => 'Participant', 'roles' => ['attendee']]],
        ])->assertJsonPath('participants.u:'.$this->guest.'.username', $this->guest);
        $this->collaboratorTasks($this->guest)->create([
            'taskListIds' => [$listId => true],
            'title' => 'Inside help',
            'participants' => ['u:dave' => ['@type' => 'Participant', 'roles' => ['attendee']]],
        ])->assertJsonPath('participants.u:dave.username', 'dave');
    }

    public function test_the_channel_roster_and_mentions_include_the_collaborator(): void
    {
        $channelId = $this->resources()['channelId'];

        $members = $this->as('dave')->getJson('/api/v1/chat/channels/'.$channelId)->assertOk()->json('members');
        $this->assertContains($this->guest, $members);

        $this->as('dave')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', [
            'id' => self::ULID,
            'body' => '@Guest have a look',
            'mentions' => [['id' => $this->guest, 'displayName' => 'Guest']],
        ])->assertCreated();
        $this->assertSame(1, Notification::query()->where('principal', $this->guest)->where('action', ChatMentionedNotify::ACTION)->count());
    }

    // Team-wide surfaces never show a collaborator.

    public function test_the_team_member_list_leaves_the_collaborator_out(): void
    {
        $this->assertNotContains($this->guest, $this->usernames($this->jmapAvailability('dave', 'TeamMember/get', ['ids' => null])['list'] ?? []));
        // Externals do not get the Team capability at all.
        $this->as($this->guest)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::AVAILABILITY],
            'methodCalls' => [['TeamMember/get', ['accountId' => $this->guest, 'ids' => null], 'c0']],
        ])->assertStatus(Response::HTTP_BAD_REQUEST)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_the_dm_rail_and_invitee_list_leave_the_collaborator_out(): void
    {
        $this->assertNotContains($this->guest, $this->usernames($this->inboxAs('dave')->invitees()->assertSucceeded()->json('list')));
        $this->as('dave')->postJson('/api/v1/chat/channels', ['kind' => 'dm', 'shareWith' => [$this->guest => ['mayRead' => true, 'mayWrite' => true]]])
            ->assertStatus(Response::HTTP_BAD_REQUEST);
    }

    public function test_availability_leaves_the_collaborator_out(): void
    {
        $result = $this->jmapAvailability('dave', 'TeamMember/getAvailability', [
            'ids' => [$this->guest],
            'utcStart' => '2030-03-04T00:00:00Z',
            'utcEnd' => '2030-03-11T00:00:00Z',
        ]);
        $this->assertSame([$this->guest], $result['notFound'] ?? []);
    }

    public function test_an_invite_and_its_rsvp_between_a_member_and_a_collaborator_stay_local_on_the_project_calendar_only(): void
    {
        Mail::fake();
        $this->seedDefaultCalendars();
        $projectCalendar = $this->resources()['calendarId'];

        // Outside the Project the pair is not colleagues: the invite goes out by mail, not to the inbox.
        $this->inviteGuest('dave', 'default', 'Outside');
        $this->assertSame([], $this->inboxRows($this->guest));

        // On the Project calendar the invite lands in the collaborator's scheduling inbox.
        $eventId = $this->inviteGuest('dave', $projectCalendar, 'Inside');
        $inbox = $this->inboxRows($this->guest);
        $this->assertCount(1, $inbox);
        $this->assertStringContainsString('METHOD:REQUEST', $inbox[0]);
        $this->assertSame([], $this->imipMethods('REQUEST', 'Inside'));

        // The collaborator accepts on their own copy: the reply travels back locally.
        $notificationId = (string) $this->inboxAs($this->guest)->schedulingNotifications()->assertSucceeded()->json('list.0.id');
        $this->inboxAs($this->guest)->respond($notificationId, ['participationStatus' => 'accepted'])->assertSucceeded();

        $this->assertSame(['accepted'], $this->partstatsOf('dave', $eventId));
        $this->assertSame([], $this->imipMethods('REPLY', 'Inside'));
    }

    public function test_a_collaborator_organizing_on_the_project_calendar_gets_the_members_reply_locally(): void
    {
        Mail::fake();
        $this->seedDefaultCalendars();
        $projectCalendar = $this->resources()['calendarId'];

        // On the collaborator's own calendar the invite goes out by mail, not to dave's inbox.
        $this->invite($this->guest, 'dave', 'default', 'Outside');
        $this->assertSame([], $this->inboxRows('dave'));

        $eventId = $this->invite($this->guest, 'dave', $projectCalendar, 'Inside');
        // The collaborator has no Team, yet the event they organized is found on the Project calendar,
        // so an answer to it is judged there (and updates it) instead of going out by mail.
        $locator = (int) ProjectResource::query()->where('project_id', $this->project['id'])->where('kind', ProjectKind::Calendar->value)->value('locator');
        $uid = (string) CalendarObject::query()->where('calendarid', $locator)->value('uid');
        $found = $this->app->make(CalendarSchedulingObjects::class)->organizerEvent($this->guest, $uid);
        $this->assertNotNull($found);
        $this->assertSame($locator, (int) $found['instance']->calendarid);
        $inbox = $this->inboxRows('dave');
        $this->assertCount(1, $inbox);
        $this->assertStringContainsString('METHOD:REQUEST', $inbox[0]);

        // Dave accepts on his invite copy: the reply updates the collaborator's event, no mail.
        $copy = $this->inviteCopyOf('dave', 'Inside');
        $key = $this->participantKeyOf('dave', $copy, 'dave@example.org');
        $this->jmap('dave', JmapCapabilities::CALENDARS, [['CalendarEvent/set', ['accountId' => 'dave', 'update' => [
            $copy => ['participants/'.$key.'/participationStatus' => 'accepted'],
        ]], 'c']]);

        $this->assertSame(['accepted'], $this->partstatsOf($this->guest, $eventId));
        $this->assertCount(0, Mail::sent(OutboundMessageMail::class, static fn (OutboundMessageMail $mail): bool => $mail->outbound->calendarMethod === 'REPLY'));
    }

    public function test_the_collaborators_project_events_are_skipped_as_invite_copies_in_a_fixed_number_of_queries(): void
    {
        Mail::fake();
        $this->seedDefaultCalendars();
        $projectCalendar = $this->resources()['calendarId'];
        $titles = ['Alpha', 'Beta', 'Gamma', 'Delta'];
        foreach ($titles as $title) {
            $this->invite($this->guest, 'dave', $projectCalendar, $title);
        }
        $locator = (int) ProjectResource::query()->where('project_id', $this->project['id'])->where('kind', ProjectKind::Calendar->value)->value('locator');
        // Dave keeps no personal copy: only the collaborator's own events on the Project calendar remain.
        $daves = CalendarInstance::query()->where('principaluri', 'principals/dave')->pluck('calendarid')->all();
        $uids = CalendarObject::query()->where('calendarid', $locator)->pluck('uid')->map(static fn (mixed $uid): string => (string) $uid)->all();
        $this->assertCount(4, $uids);
        CalendarObject::query()->whereIn('calendarid', $daves)->whereIn('uid', $uids)->delete();

        $scheduling = $this->app->make(CalendarSchedulingObjects::class);
        $queries = function (array $forUids) use ($scheduling): int {
            DB::connection('wgw')->flushQueryLog();
            DB::connection('wgw')->enableQueryLog();
            $copies = $scheduling->attendeeCopies('dave', $forUids);
            $count = count(DB::connection('wgw')->getQueryLog());
            DB::connection('wgw')->disableQueryLog();
            $this->assertSame([], $copies, 'the collaborator\'s own event is not a copy for dave');

            return $count;
        };

        // The Team-membership lookup is memoised per request: warm it so both calls measure the same work.
        $queries([$uids[0]]);

        $this->assertSame($queries([$uids[0]]), $queries($uids));
    }

    /**
     * #3034: once dave's own copies are gone, the collaborator's events on the
     * Project calendar are their own, not dave's copy, so the bell shows the
     * neutral line; and finding that out costs the same for one row as for four.
     */
    public function test_invites_left_only_on_the_project_calendar_read_neutral_through_the_bell(): void
    {
        Mail::fake();
        $this->seedDefaultCalendars();
        $projectCalendar = $this->resources()['calendarId'];

        $this->invite($this->guest, 'dave', $projectCalendar, 'Inside 0');
        $one = $this->bellQueriesWithoutOwnCopies('dave', 1);
        for ($n = 1; $n < 4; $n++) {
            $this->invite($this->guest, 'dave', $projectCalendar, 'Inside '.$n);
        }
        $four = $this->bellQueriesWithoutOwnCopies('dave', 4);

        $this->assertSame($one, $four);
    }

    public function test_a_dav_put_with_the_collaborator_as_attendee_is_mailed_on_every_path(): void
    {
        // A guest has no principal row, so DAV never resolves them to a local recipient: the Team's
        // `team~` path for the Project calendar and the member's own calendar both go out by iMIP.
        Mail::fake();
        $this->setUpDavServer();
        $this->seedDefaultCalendars();
        $locator = ProjectResource::query()->where('project_id', $this->project['id'])->where('kind', ProjectKind::Calendar->value)->value('locator');
        $uri = (string) CalendarInstance::query()->where('calendarid', (int) $locator)->where('principaluri', 'principals/groups/t1')->value('uri');
        $this->assertNotSame('', $uri);

        $ics = fn (string $uid): string => "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Test//EN\r\n"
            ."BEGIN:VEVENT\r\nUID:{$uid}\r\nDTSTAMP:20300101T000000Z\r\nSEQUENCE:0\r\nSUMMARY:Planning\r\n"
            ."DTSTART:20300304T100000Z\r\nDTEND:20300304T110000Z\r\n"
            ."ORGANIZER:mailto:dave@example.org\r\nATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:gina@outside.example\r\n"
            ."END:VEVENT\r\nEND:VCALENDAR\r\n";

        foreach (['/calendars/dave/default/own.ics' => 'dav-own', '/calendars/dave/team~t1~'.$uri.'/project.ics' => 'dav-project'] as $path => $uid) {
            $response = $this->davRequest('dave', 'PUT', $path, $ics($uid), ['Content-Type' => 'text/calendar']);
            $this->assertContains($response['status'], [201, 204], $response['body']);
        }
        $this->assertSame([], $this->inboxRows($this->guest));
        $this->assertCount(2, Mail::sent(OutboundMessageMail::class, static fn (OutboundMessageMail $mail): bool => $mail->outbound->calendarMethod === 'REQUEST'));
    }

    /** Deletes the user's own event copies, reads their bell and returns its query count. */
    private function bellQueriesWithoutOwnCopies(string $username, int $invites): int
    {
        $own = CalendarInstance::query()->where('principaluri', 'principals/'.$username)->pluck('calendarid');
        CalendarObject::query()->whereIn('calendarid', $own)->where('componenttype', 'VEVENT')->delete();
        $this->app->forgetScopedInstances();

        DB::connection('wgw')->enableQueryLog();
        DB::connection('wgw')->flushQueryLog();
        $list = app(NotificationInboxService::class)->list($username)['list'];
        $queries = count(DB::connection('wgw')->getQueryLog());
        DB::connection('wgw')->disableQueryLog();

        $titles = array_column(array_filter($list, static fn (array $item): bool => $item['action'] === 'invite'), 'title');
        $this->assertSame(array_fill(0, $invites, 'Calendar invitation'), $titles);

        return $queries;
    }

    private function seedDefaultCalendars(): void
    {
        foreach (['dave', $this->guest] as $username) {
            $this->app->make(WgwCalendarBackendFactory::class)->make()->createCollection(
                CollectionKind::EventCalendar,
                'principals/'.$username,
                'default',
                ['{DAV:}displayname' => 'Calendar', '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VEVENT'])],
            );
        }
    }

    /** The invite copy of an event title in the user's calendars. */
    private function inviteCopyOf(string $username, string $title): string
    {
        $ids = (array) $this->jmap($username, JmapCapabilities::CALENDARS, [['CalendarEvent/query', ['accountId' => $username], 'q']])
            ->json('methodResponses.0.1.ids');
        $list = (array) $this->jmap($username, JmapCapabilities::CALENDARS, [['CalendarEvent/get', ['accountId' => $username, 'ids' => $ids], 'g']])
            ->json('methodResponses.0.1.list');
        foreach ($list as $event) {
            if (($event['title'] ?? null) === $title) {
                return (string) $event['id'];
            }
        }
        $this->fail('No copy of "'.$title.'" for '.$username);
    }

    private function participantKeyOf(string $username, string $eventId, string $email): string
    {
        $event = $this->jmap($username, JmapCapabilities::CALENDARS, [['CalendarEvent/get', ['accountId' => $username, 'ids' => [$eventId]], 'c']])
            ->json('methodResponses.0.1.list.0');
        foreach ((array) ($event['participants'] ?? []) as $key => $participant) {
            if (strcasecmp((string) ($participant['email'] ?? ''), $email) === 0) {
                return (string) $key;
            }
        }
        $this->fail('No participant '.$email);
    }

    public function test_the_team_presence_room_refuses_the_collaborator(): void
    {
        $this->as($this->guest)->postJson('/api/v1/rooms/p_groups.t1/participants', ['name' => 'Guest'])->assertForbidden();
    }

    /** Dave invites the collaborator, by username, to a new event on the given calendar. */
    private function inviteGuest(string $organizer, string $calendarId, string $title): string
    {
        return $this->invite($organizer, $this->guest, $calendarId, $title);
    }

    /** $organizer invites $attendee (a username) to a new event on the given calendar. */
    private function invite(string $organizer, string $attendee, string $calendarId, string $title): string
    {
        $attendeeEmail = $attendee === $this->guest ? $attendee : $attendee.'@example.org';
        $created = $this->jmap($organizer, JmapCapabilities::CALENDARS, [['CalendarEvent/set', ['accountId' => $organizer, 'create' => ['e' => [
            'calendarIds' => [$calendarId => true],
            'title' => $title,
            'start' => '2030-03-04T10:00:00Z',
            'end' => '2030-03-04T11:00:00Z',
            'participants' => [
                'org' => ['@type' => 'Participant', 'email' => $organizer === $this->guest ? $organizer : $organizer.'@example.org', 'roles' => ['owner' => true]],
                'att' => ['@type' => 'Participant', 'email' => $attendeeEmail, 'roles' => ['attendee' => true], 'expectReply' => true, 'participationStatus' => 'needs-action'],
            ],
        ]]], 'c']]);
        $id = $created->json('methodResponses.0.1.created.e.id');
        $this->assertIsString($id, (string) $created->getContent());

        return $id;
    }

    /** @return list<string> */
    private function inboxRows(string $username): array
    {
        return array_values(DB::connection('wgw')->table('schedulingobjects')
            ->where('principaluri', 'principals/'.$username)
            ->pluck('calendardata')
            ->map(static fn (mixed $data): string => (string) $data)
            ->all());
    }

    /** @return list<string> subjects of the iMIP mails of a method that mention the event title */
    private function imipMethods(string $method, string $title): array
    {
        $out = [];
        foreach (Mail::sent(OutboundMessageMail::class) as $mail) {
            if ($mail->outbound->calendarMethod === $method && str_contains(json_encode($mail->outbound->to) ?: '', $this->guest)) {
                $out[] = $title;
            }
        }

        return $out;
    }

    /** @return list<string> */
    private function partstatsOf(string $username, string $eventId): array
    {
        $event = $this->jmap($username, JmapCapabilities::CALENDARS, [['CalendarEvent/get', ['accountId' => $username, 'ids' => [$eventId]], 'c']])
            ->json('methodResponses.0.1.list.0');
        $partstats = [];
        foreach ((array) ($event['participants'] ?? []) as $participant) {
            if (in_array('attendee', (array) ($participant['roles'] ?? []), true)) {
                $partstats[] = strtolower((string) ($participant['participationStatus'] ?? ''));
            }
        }

        return $partstats;
    }

    /** @return array<string, string> */
    private function resources(): array
    {
        /** @var array<string, string> */
        return $this->project['resources'];
    }

    /** @return list<string> */
    private function members(string $viewer, string $listId): array
    {
        return $this->usernames($this->as($viewer)->getJson('/api/v1/tasks/tasklists/'.$listId.'/members')->assertOk()->json('list'));
    }

    /**
     * @param  list<array<string, mixed>>|null  $list
     * @return list<string>
     */
    private function usernames(?array $list): array
    {
        return array_values(array_map(static fn (array $row): string => (string) ($row['username'] ?? $row['id'] ?? ''), $list ?? []));
    }

    /**
     * @param  list<string>  $usernames
     * @return list<string>
     */
    private function sorted(array $usernames): array
    {
        sort($usernames);

        return $usernames;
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

    /** Calendar inbox and invitees over JMAP (#3228), with a token issued like {@see self::as()}. */
    private function inboxAs(string $username): CalendarExtrasJmapClient
    {
        return $this->calendarExtrasAs($username, (string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }

    /**
     * @param  list<array<int|string, mixed>>  $calls
     */
    private function jmap(string $username, string $capability, array $calls): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $calls,
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmapAvailability(string $username, string $method, array $args): array
    {
        /** @var TestResponse<Response> $response */
        $response = $this->as($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::AVAILABILITY],
            'methodCalls' => [[$method, ['accountId' => $username, ...$args], 'c0']],
        ]);
        $this->assertSame(200, $response->status(), (string) $response->getContent());
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) $response->getContent());

        return (array) $response->json('methodResponses.0.1');
    }
}
