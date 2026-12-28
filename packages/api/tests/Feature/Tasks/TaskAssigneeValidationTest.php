<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarObject;
use App\Models\Principal;
use App\Services\Tasks\InboxTaskListProvisioner;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Assignee ids and validation on Task/set writes (#2172; over JMAP since #3170).
 *
 * bob owns "Groceries", shared with alice (write) and carol (read). dave is in
 * no Team and cannot see the list. All four share Team "crew" except dave.
 */
final class TaskAssigneeValidationTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    private string $listId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->seedInboxTaskListFor('alice');
        $this->seedInboxTaskListFor('dave');
        $this->seedSharedTeam('crew', 'bob', 'alice', 'carol');

        $this->listId = (string) $this->tasksAs('bob')->createTaskList(['name' => 'Groceries'])
            ->assertSucceeded()
            ->json('id');
        $this->tasksAs('bob')->updateTaskList($this->listId, ['shareWith' => [
            'alice' => ['mayWriteAll' => true],
            'carol' => ['mayWriteAll' => false],
        ]])->assertSucceeded();
    }

    public function test_assigning_a_writer_stores_their_account_on_the_attendee(): void
    {
        $taskId = $this->createTask();

        $response = $this->patchTask($taskId, ['participants' => [
            // The server writes alice's own address and name, whatever the payload says.
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee'], 'email' => 'someone@else.test', 'name' => 'Mallory'],
        ]]);

        $response->assertJsonPath('participants.u:alice.username', 'alice')
            ->assertJsonPath('participants.u:alice.email', 'alice@example.test')
            ->assertJsonPath('participants.u:alice.name', 'Alice')
            ->assertJsonPath('participants.u:alice.roles', ['attendee']);
        $ics = $this->storedIcs($taskId);
        $this->assertStringContainsString('X-WGW-USERNAME=alice', $ics);
        $this->assertStringContainsString('mailto:alice@example.test', $ics);
        // The first assignee makes the actor the organizer (#2172, 2026-11-18).
        $this->assertMatchesRegularExpression('/^ORGANIZER;CN=Bob:mailto:bob@example\.test/m', $ics);
    }

    public function test_the_organizer_stays_when_someone_else_assigns_later(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => ['u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']]]])

            ->assertJsonPath('participants.org.email', 'bob@example.test');

        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');
        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:alice' => null,
        ]], $etag)
            ->assertJsonPath('participants.org.email', 'bob@example.test')
            ->assertJsonPath('participants.org.roles', ['owner']);
    }

    public function test_a_task_without_assignees_gets_no_organizer(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['title' => 'Renamed'])->assertJsonMissingPath('participants');

        $this->assertStringNotContainsString('ORGANIZER', $this->storedIcs($taskId));
    }

    public function test_a_move_out_of_the_organizers_reach_makes_the_mover_the_organizer(): void
    {
        // alice assigns herself in Groceries, so she is the organizer.
        $taskId = $this->createTask();
        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');
        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]], $etag)->assertJsonPath('participants.org.email', 'alice@example.test');

        // bob moves it to his inbox, which alice cannot see.
        $task = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();
        $moved = $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => (string) $task['title'],
            'participants' => $task['participants'],
        ], (string) $task['etag'])->assertSucceeded()->json('participants');

        $this->assertSame(['org', 'u:bob'], array_keys($moved));
        $this->assertSame('bob@example.test', $moved['org']['email']);
        $this->assertStringNotContainsString('alice', $this->storedIcs($taskId));
    }

    public function test_an_actor_without_an_email_becomes_the_organizer_by_username(): void
    {
        Principal::query()->where('uri', 'principals/alice')->update(['email' => null]);
        $taskId = $this->createTask();
        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');

        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]], $etag)->assertJsonPath('participants.org.email', 'alice');

        $this->assertMatchesRegularExpression('/^ORGANIZER[^\n]*:mailto:alice\r?$/m', $this->storedIcs($taskId));
    }

    public function test_a_move_by_an_actor_without_an_email_makes_them_the_organizer_by_username(): void
    {
        $taskId = $this->createTask();
        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');
        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]], $etag)->assertJsonPath('participants.org.email', 'alice@example.test');
        Principal::query()->where('uri', 'principals/bob')->update(['email' => null]);

        $task = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();
        $moved = $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => (string) $task['title'],
            'participants' => $task['participants'],
        ], (string) $task['etag'])->assertSucceeded()->json('participants');

        $this->assertSame('bob', $moved['org']['email']);
        $ics = $this->storedIcs($taskId);
        $this->assertMatchesRegularExpression('/^ORGANIZER[^\n]*:mailto:bob\r?$/m', $ics);
        $this->assertStringNotContainsString('alice', $ics);
    }

    public function test_a_put_without_participants_keeps_the_organizer_and_drops_the_assignees(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => ['u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']]]])->assertSucceeded();

        $task = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();
        // JMAP has no full replace: the REST PUT that left participants out is a null.
        $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [$this->listId => true],
            'title' => (string) $task['title'],
            'participants' => null,
        ], (string) $task['etag'])
            ->assertJsonPath('participants.org.email', 'bob@example.test');

        $ics = $this->storedIcs($taskId);
        $this->assertMatchesRegularExpression('/^ORGANIZER[^\n]*:mailto:bob@example\.test\r?$/m', $ics);
        $this->assertStringNotContainsString('ATTENDEE', $ics);
    }

    public function test_an_edit_that_assigns_nobody_names_no_organizer(): void
    {
        // A CalDAV client wrote the attendee without an organizer.
        $taskId = $this->seedTaskViaPdo('bob', 'no-org.ics', $this->vtodoWith(
            "ATTENDEE;CN=Alice:mailto:alice@example.test\r\n"
        ), $this->listId);

        $this->patchTask($taskId, ['title' => 'Renamed'])->assertSucceeded();

        $this->assertStringNotContainsString('ORGANIZER', $this->storedIcs($taskId));
    }

    public function test_a_move_keeps_an_address_of_someone_in_the_new_audience(): void
    {
        // dave is not in Groceries, so his address is an e: there; he can edit Shed.
        $this->seedSharedTeam('side', 'bob', 'dave');
        $shed = (string) $this->tasksAs('bob')->createTaskList(['name' => 'Shed'])->assertSucceeded()->json('id');
        $this->tasksAs('bob')->updateTaskList($shed, ['shareWith' => [
            'dave' => ['mayWriteAll' => true],
        ]])->assertSucceeded();
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'e:dave@example.test' => ['@type' => 'Participant', 'email' => 'dave@example.test', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $task = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();
        $moved = $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [$shed => true],
            'title' => (string) $task['title'],
            'participants' => $task['participants'],
        ], (string) $task['etag'])->assertSucceeded()->json('participants');

        $this->assertSame(['org', 'u:dave'], array_keys($moved));
    }

    public function test_a_move_drops_an_address_of_a_reader_of_the_new_list(): void
    {
        // bob may only share with a Team colleague.
        $this->seedSharedTeam('side', 'bob', 'dave');
        $shed = (string) $this->tasksAs('bob')->createTaskList(['name' => 'Shed'])->assertSucceeded()->json('id');
        $this->tasksAs('bob')->updateTaskList($shed, ['shareWith' => [
            'dave' => ['mayWriteAll' => false],
        ]])->assertSucceeded();

        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'e:dave@example.test' => ['@type' => 'Participant', 'email' => 'dave@example.test', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $this->moveTask('bob', $taskId, $shed);

        $this->assertNoDave('bob', $taskId);
    }

    public function test_a_move_drops_an_address_the_actor_could_not_assign_on_the_new_list(): void
    {
        // alice and dave share no Team and dave does not own Shed; bob may only share with a Team colleague.
        $this->seedSharedTeam('side', 'bob', 'dave');
        $shed = (string) $this->tasksAs('bob')->createTaskList(['name' => 'Shed'])->assertSucceeded()->json('id');
        $this->tasksAs('bob')->updateTaskList($shed, ['shareWith' => [
            'alice' => ['mayWriteAll' => true],
            'dave' => ['mayWriteAll' => true],
        ]])->assertSucceeded();

        $taskId = $this->createTask();
        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');
        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'e:dave@example.test' => ['@type' => 'Participant', 'email' => 'dave@example.test', 'roles' => ['attendee']],
        ]], $etag)->assertSucceeded();

        // alice sees the shared list under her own id.
        $aliceShed = collect($this->tasksAs('alice')->taskLists()->assertSucceeded()->json('list'))
            ->firstWhere('name', 'Shed')['id'] ?? null;
        $this->assertIsString($aliceShed);
        $this->moveTask('alice', $taskId, $aliceShed);

        $this->assertNoDave('alice', $taskId);
    }

    public function test_a_move_drops_a_stored_assignee_who_can_only_read_the_new_list(): void
    {
        $shed = (string) $this->tasksAs('bob')->createTaskList(['name' => 'Shed'])->assertSucceeded()->json('id');
        $this->tasksAs('bob')->updateTaskList($shed, ['shareWith' => [
            'alice' => ['mayWriteAll' => false],
        ]])->assertSucceeded();

        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $this->moveTask('bob', $taskId, $shed);

        $participants = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('participants') ?? [];
        $this->assertArrayNotHasKey('u:alice', $participants);
        $this->assertStringNotContainsString('alice@example.test', $this->storedIcs($taskId));
    }

    private function moveTask(string $user, string $taskId, string $listId): void
    {
        $task = $this->tasksAs($user)->task($taskId)->assertSucceeded()->json();
        $this->tasksAs($user)->replace($taskId, [
            'taskListIds' => [$listId => true],
            'title' => (string) $task['title'],
            'participants' => $task['participants'],
        ], (string) $task['etag'])->assertSucceeded();
    }

    private function assertNoDave(string $user, string $taskId): void
    {
        $participants = $this->tasksAs($user)->task($taskId)->assertSucceeded()->json('participants') ?? [];
        $this->assertArrayNotHasKey('u:dave', $participants);
        $this->assertArrayNotHasKey('e:dave@example.test', $participants);
        $this->assertStringNotContainsString('dave@example.test', $this->storedIcs($taskId));
    }

    public function test_an_address_of_a_reader_or_an_unassignable_member_is_refused(): void
    {
        // carol can only view the list; erin shares no Team with writer alice.
        $this->shareWithErin();
        foreach (['carol@example.test', 'alice@example.test'] as $address) {
            $taskId = $this->createTask();
            $etag = (string) $this->tasksAs('erin')->task($taskId)->assertSucceeded()->json('etag');
            $this->tasksAs('erin')->patch($taskId, ['participants' => [
                'e:'.$address => ['@type' => 'Participant', 'email' => $address, 'roles' => ['attendee']],
            ]], $etag)
                ->assertSetError('invalidParticipant');

            $this->assertStringNotContainsString($address, $this->storedIcs($taskId));
        }
    }

    public function test_a_reader_sees_only_the_members_they_may_see(): void
    {
        $this->shareWithErin();
        $taskId = $this->seedTaskViaPdo('bob', 'hidden.ics', $this->vtodoWith(
            "ATTENDEE;CN=Al:mailto:alice@example.test\r\n"
            ."ATTENDEE;X-WGW-USERNAME=carol;CN=Caz:mailto:carol@example.test\r\n"
        ), $this->listId);

        // erin: alice's address stays a guest with the line's name; a stored u: reads as stored.
        $erin = $this->tasksAs('erin')->task($taskId)->assertSucceeded()->json('participants');
        $this->assertSame(['e:alice@example.test', 'u:carol'], array_keys($erin));
        $this->assertNull($erin['e:alice@example.test']['username']);
        $this->assertSame('Al', $erin['e:alice@example.test']['name']);
        $this->assertSame('Caz', $erin['u:carol']['name']);

        // bob shares Team "crew" with both, so he sees their profiles.
        $bob = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('participants');
        $this->assertSame(['u:alice', 'u:carol'], array_keys($bob));
        $this->assertSame('Alice', $bob['u:alice']['name']);
        $this->assertSame('Carol', $bob['u:carol']['name']);
    }

    public function test_an_imported_address_of_a_hidden_member_reads_as_a_guest(): void
    {
        $this->shareWithErin();
        $erinList = collect($this->tasksAs('erin')->taskLists()->assertSucceeded()->json('list'))
            ->firstWhere('name', 'Groceries')['id'] ?? null;
        $this->assertIsString($erinList);
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:hidden-import\r\n"
            ."SUMMARY:Imported\r\nATTENDEE;CN=Al:mailto:alice@example.test\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $participants = $this->call('POST', '/api/v1/tasks/items/import?taskListId='.rawurlencode($erinList), [], [], [], [
            'HTTP_AUTHORIZATION' => 'Bearer '.$this->issueBearerTokenFor('erin'),
            'CONTENT_TYPE' => 'text/calendar',
            'HTTP_ACCEPT' => 'application/json',
        ], $ics)->assertCreated()->json('list.0.participants');

        $this->assertSame(['e:alice@example.test'], array_keys($participants));
        $this->assertNull($participants['e:alice@example.test']['username']);
        $this->assertSame('Al', $participants['e:alice@example.test']['name']);
    }

    public function test_adding_a_reader_or_outsider_is_422(): void
    {
        $taskId = $this->createTask();

        foreach (['u:carol', 'u:dave', 'u:nobody'] as $id) {
            $this->patchTask($taskId, ['participants' => [$id => ['@type' => 'Participant', 'roles' => ['attendee']]]])
                ->assertSetError('invalidParticipant');
        }
        $this->tasksAs('bob')->task($taskId)->assertJsonMissingPath('participants');
    }

    public function test_an_email_id_of_an_audience_member_is_checked_as_that_member(): void
    {
        // carol can only view the list.
        $this->tasksAs('bob')->create([
            ...$this->sampleTaskCreatePayload($this->listId),
            'participants' => ['e:carol@example.test' => ['@type' => 'Participant', 'email' => 'carol@example.test', 'roles' => ['attendee']]],
        ])->assertSetError('invalidParticipant', 'Only people who can edit this task list can be assigned.');
    }

    public function test_create_does_not_tell_whether_an_address_outside_the_audience_has_an_account(): void
    {
        // dave has an account but cannot see the list; nobody@ has none. Both read the same.
        foreach (['dave@example.test', 'nobody@example.test'] as $email) {
            $participants = $this->tasksAs('bob')->create([
                ...$this->sampleTaskCreatePayload($this->listId),
                'participants' => ['p1' => ['@type' => 'Participant', 'email' => $email, 'name' => 'Guest', 'roles' => ['attendee']]],
            ])->assertSucceeded()->json('participants');

            $this->assertSame(['org', 'e:'.$email], array_keys($participants));
            $this->assertNull($participants['e:'.$email]['username']);
            $this->assertSame('Guest', $participants['e:'.$email]['name']);
        }
    }

    public function test_a_refused_assignee_is_not_named_in_the_error(): void
    {
        $taskId = $this->createTask();

        foreach (['u:dave', 'u:nobody', 'u:carol'] as $id) {
            $message = (string) ($this->patchTask($taskId, ['participants' => [$id => ['@type' => 'Participant', 'roles' => ['attendee']]]])
                ->assertSetError('invalidParticipant')
                ->error()['description'] ?? '');
            $this->assertSame('Only people who can edit this task list can be assigned.', $message);
        }
    }

    public function test_a_read_maps_no_address_outside_the_audience_to_an_account(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'thunderbird.ics', $this->vtodoWith(
            "ATTENDEE;CN=Someone:mailto:dave@example.test\r\n"
            ."ATTENDEE;CN=Al:mailto:ALICE@example.test\r\n"
        ), $this->listId);

        $participants = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('participants');

        $this->assertSame(['e:dave@example.test', 'u:alice'], array_keys($participants));
        $this->assertNull($participants['e:dave@example.test']['username']);
        $this->assertSame('Someone', $participants['e:dave@example.test']['name']);
        // alice is in the audience: her own profile, not the line's name.
        $this->assertSame('Alice', $participants['u:alice']['name']);
        $this->assertSame('alice@example.test', $participants['u:alice']['email']);
    }

    public function test_a_caldav_username_claim_reads_with_that_persons_own_profile(): void
    {
        // alice writes a line that names her account but shows bob's name and address.
        $taskId = $this->seedTaskViaPdo('bob', 'spoof.ics', $this->vtodoWith(
            "ATTENDEE;X-WGW-USERNAME=alice;CN=Bob Boss:mailto:bob@example.test\r\n"
        ), $this->listId);

        $participants = $this->tasksAs('carol')->task($taskId)
            ->assertSucceeded()
            ->json('participants');

        $this->assertSame(['u:alice'], array_keys($participants));
        $this->assertSame('Alice', $participants['u:alice']['name']);
        $this->assertSame('alice@example.test', $participants['u:alice']['email']);
        $this->assertSame('alice', $participants['u:alice']['username']);
    }

    public function test_a_caldav_username_claim_on_a_member_without_email_does_not_keep_the_line_address(): void
    {
        Principal::query()->where('uri', 'principals/alice')->update(['email' => null]);
        $taskId = $this->seedTaskViaPdo('bob', 'noemail.ics', $this->vtodoWith(
            "ATTENDEE;X-WGW-USERNAME=alice;CN=Other:mailto:mallory@evil.test\r\n"
        ), $this->listId);

        $participant = $this->tasksAs('bob')->task($taskId)
            ->assertSucceeded()
            ->json('participants.u:alice');

        $this->assertSame('Alice', $participant['name']);
        $this->assertNotSame('mallory@evil.test', $participant['email']);
    }

    public function test_a_caldav_username_claim_outside_the_audience_reveals_no_profile(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'claim.ics', $this->vtodoWith(
            "ATTENDEE;X-WGW-USERNAME=dave;CN=Guess:mailto:guess@outside.test\r\n"
        ), $this->listId);

        $participant = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('participants.u:dave');

        $this->assertSame('Guess', $participant['name']);
        $this->assertSame('guess@outside.test', $participant['email']);
    }

    public function test_payload_cannot_add_or_replace_the_organizer(): void
    {
        $owner = ['@type' => 'Participant', 'email' => 'dave@example.test', 'name' => 'Dave', 'roles' => ['owner']];

        $this->tasksAs('bob')->create([
            ...$this->sampleTaskCreatePayload($this->listId),
            'participants' => ['org' => $owner],
        ])->assertSetError('invalidParticipant');

        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => ['x' => $owner]])
            ->assertSetError('invalidParticipant');

        $stored = $this->seedTaskViaPdo('bob', 'organized.ics', $this->vtodoWith(
            "ORGANIZER;CN=Bob:mailto:bob@example.test\r\n"
        ), $this->listId);
        $this->patchTask($stored, ['participants' => ['org' => $owner]])

            ->assertJsonPath('participants.org.email', 'bob@example.test');
        $ics = $this->storedIcs($stored);
        $this->assertMatchesRegularExpression('/^ORGANIZER[^\r\n]*:mailto:bob@example\.test/m', $ics);
        $this->assertStringNotContainsString('dave@example.test', $ics);
    }

    public function test_create_with_external_attendee_succeeds(): void
    {
        $participants = $this->tasksAs('bob')->create([
            ...$this->sampleTaskCreatePayload($this->listId),
            'participants' => ['p1' => ['@type' => 'Participant', 'email' => 'Guest@Outside.test', 'roles' => ['attendee']]],
        ])->assertSucceeded()->json('participants');

        $this->assertSame(['org', 'e:guest@outside.test'], array_keys($participants));
        $this->assertSame('Guest@Outside.test', $participants['e:guest@outside.test']['email']);
        $this->assertNull($participants['e:guest@outside.test']['username']);
    }

    public function test_put_resending_an_existing_external_attendee_succeeds(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'thunderbird.ics', $this->vtodoWith(
            "ATTENDEE;CN=Guest;RSVP=TRUE:mailto:guest@outside.test\r\n"
            ."ATTENDEE;CN=Dave;RSVP=TRUE:mailto:dave@example.test\r\n"
        ), $this->listId);
        $task = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();
        // dave cannot see the list, so his address reads as an address.
        $this->assertSame(['e:guest@outside.test', 'e:dave@example.test'], array_keys($task['participants']));

        $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [$this->listId => true],
            'title' => 'Renamed',
            'participants' => $task['participants'],
        ], (string) $task['etag'])->assertSucceeded();

        $ics = $this->storedIcs($taskId);
        $this->assertSame(2, substr_count($ics, 'RSVP=TRUE'));
    }

    public function test_repointing_a_stored_external_attendee_at_a_user_keeps_the_stored_address(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'thunderbird.ics', $this->vtodoWith(
            "ATTENDEE;CN=Guest:mailto:guest@outside.test\r\n"
        ), $this->listId);

        foreach (['dave@example.test', 'carol@example.test'] as $email) {
            $this->patchTask($taskId, ['participants' => [
                'e:guest@outside.test' => ['@type' => 'Participant', 'email' => $email, 'roles' => ['attendee']],
            ]])->assertSucceeded();
            $ics = $this->storedIcs($taskId);
            $this->assertStringContainsString('mailto:guest@outside.test', $ics);
            $this->assertStringNotContainsString($email, $ics);
        }
    }

    public function test_resending_a_stored_user_with_another_email_keeps_the_profile_address(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $this->patchTask($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee'], 'email' => 'mallory@x.test'],
        ]])->assertSucceeded();

        $ics = $this->storedIcs($taskId);
        $this->assertStringContainsString('mailto:alice@example.test', $ics);
        $this->assertStringNotContainsString('mallory@x.test', $ics);
    }

    public function test_an_external_id_with_a_members_email_is_checked_as_that_member(): void
    {
        $taskId = $this->createTask();

        $this->patchTask($taskId, ['participants' => [
            'e:nobody@outside.test' => ['@type' => 'Participant', 'email' => 'carol@example.test', 'roles' => ['attendee']],
        ]])->assertSetError('invalidParticipant');
    }

    public function test_recurrence_override_participants_add_no_attendee(): void
    {
        $taskId = $this->createTask();

        $this->patchTask($taskId, [
            'recurrenceRules' => [['frequency' => 'weekly']],
            'recurrenceOverrides' => ['2026-06-09T10:00:00' => [
                'title' => 'Moved',
                'participants' => ['u:dave' => ['@type' => 'Participant', 'roles' => ['attendee'], 'email' => 'dave@example.test']],
            ]],
        ])->assertSucceeded();

        $this->assertStringNotContainsString('ATTENDEE', $this->storedIcs($taskId));
    }

    /**
     * `icsProps` is REST-only: Task/set refuses it, so it cannot smuggle an
     * ATTENDEE or ORGANIZER line in (the REST tests checked the server dropped them).
     */
    public function test_ics_props_cannot_add_an_attendee_or_organizer(): void
    {
        $taskId = $this->createTask();
        $before = $this->storedIcs($taskId);
        $smuggled = [
            ['ATTENDEE' => 'mailto:dave@example.test'],
            ['.ATTENDEE' => 'mailto:dave@example.test'],
            ['ATTENDEE;CN=Dave' => 'mailto:dave@example.test'],
            ['REPEAT' => "1\nATTENDEE:mailto:dave@example.test"],
        ];
        foreach ($smuggled as $icsProps) {
            $this->patchTask($taskId, ['icsProps' => $icsProps])->assertSetError('invalidProperties');
        }
        $this->assertSame($before, $this->storedIcs($taskId));

        foreach ([
            ['.ORGANIZER' => 'mailto:dave@example.test'],
            ['URL' => "http://x\nATTENDEE:mailto:dave@example.test"],
            ['ORGANIZER' => 'mailto:dave@example.test', 'X-CUSTOM-PROP' => 'kept'],
        ] as $icsProps) {
            $this->tasksAs('bob')->create([
                ...$this->sampleTaskCreatePayload($this->listId),
                'icsProps' => $icsProps,
            ])->assertSetError('invalidProperties');
        }
        foreach (CalendarObject::query()->pluck('calendardata') as $ics) {
            $this->assertStringNotContainsString('dave@example.test', (string) $ics);
        }
    }

    public function test_move_to_another_audience_drops_the_assignees_who_cannot_see_it(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'p1' => ['@type' => 'Participant', 'email' => 'guest@outside.test', 'name' => 'Guest', 'roles' => ['attendee']],
        ]])->assertSucceeded();
        $assigned = $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json();

        // bob's inbox is not shared with alice, and an outside address has no access anywhere.
        $moved = $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Moved',
            'participants' => $assigned['participants'],
        ], (string) $assigned['etag'])
            ->assertJsonPath('taskListId', InboxTaskListProvisioner::URI)
            ->json();

        $this->assertSame(['org', 'u:bob'], array_keys($moved['participants']));
        $this->assertSame('bob@example.test', $moved['participants']['org']['email']);
        $ics = $this->storedIcs($taskId);
        $this->assertStringNotContainsString('alice', $ics);
        $this->assertStringNotContainsString('guest@outside.test', $ics);
    }

    public function test_move_within_the_same_list_keeps_every_assignee(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'p1' => ['@type' => 'Participant', 'email' => 'guest@outside.test', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $participants = $this->patchTask($taskId, ['title' => 'Renamed'])->assertSucceeded()->json('participants');
        $this->assertSame(['org', 'e:guest@outside.test'], array_keys($participants));
    }

    public function test_a_person_sharee_cannot_assign_a_team_member_they_share_no_team_with(): void
    {
        $this->shareWithErin();
        $taskId = $this->createTask();
        $patch = function (array $participants) use ($taskId): TasksJmapResult {
            $etag = (string) $this->tasksAs('erin')->task($taskId)->assertSucceeded()->json('etag');

            return $this->tasksAs('erin')->patch($taskId, ['participants' => $participants], $etag);
        };

        $refused = $patch(['u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']]])
            ->assertSetError('invalidParticipant', 'Only people who can edit this task list can be assigned.');
        $this->assertStringNotContainsString('alice', strtolower((string) json_encode($refused->error())));

        // The owner and erin herself can be assigned.
        $patch([
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:erin' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ])
            ->assertJsonPath('participants.u:bob.username', 'bob')
            ->assertJsonPath('participants.u:erin.username', 'erin');
    }

    public function test_unassigning_one_person_keeps_the_others(): void
    {
        $taskId = $this->createTask();
        $this->patchTask($taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]])->assertSucceeded();

        $this->patchTask($taskId, ['participants' => ['u:alice' => null]])

            ->assertJsonMissingPath('participants.u:alice')
            ->assertJsonPath('participants.u:bob.username', 'bob');
    }

    public function test_positional_participant_id_in_a_patch_is_refused(): void
    {
        $taskId = $this->createTask();

        // Over JMAP removing an entry that is not there changes nothing, so the
        // stale positional id is sent as an entry.
        $this->patchTask($taskId, ['participants' => ['att1' => ['@type' => 'Participant', 'email' => 'guest@outside.test', 'roles' => ['attendee']]]])
            ->assertSetError('invalidParticipant');
    }

    public function test_a_writer_sharee_can_assign_the_owner(): void
    {
        $taskId = $this->createTask();
        $aliceListId = (string) collect($this->tasksAs('alice')->taskLists()->json('list'))
            ->firstWhere('name', 'Groceries')['id'];
        $this->assertNotSame('', $aliceListId);
        $etag = (string) $this->tasksAs('alice')->task($taskId)->assertSucceeded()->json('etag');

        $this->tasksAs('alice')->patch($taskId, ['participants' => [
            'u:bob' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]], $etag)->assertJsonPath('participants.u:bob.username', 'bob');
    }

    /**
     * erin can edit the list; she shares Team "side" with bob only, none with alice or carol.
     */
    private function shareWithErin(): void
    {
        $this->seedWgwUser('erin', displayName: 'Erin', email: 'erin@example.test');
        $this->seedSharedTeam('side', 'bob', 'erin');
        $this->tasksAs('bob')->updateTaskList($this->listId, ['shareWith' => [
            'alice' => ['mayWriteAll' => true],
            'carol' => ['mayWriteAll' => false],
            'erin' => ['mayWriteAll' => true],
        ]])->assertSucceeded();
    }

    private function createTask(): string
    {
        return (string) $this->tasksAs('bob')->create($this->sampleTaskCreatePayload($this->listId))
            ->assertSucceeded()
            ->json('id');
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patchTask(string $taskId, array $patch): TasksJmapResult
    {
        $etag = (string) $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('etag');

        return $this->tasksAs('bob')->patch($taskId, $patch, $etag);
    }

    private function storedIcs(string $taskId): string
    {
        $object = CalendarObject::query()->where('uri', explode('#', $taskId)[0].'.ics')->firstOrFail();

        return str_replace("\r\n ", '', (string) $object->calendardata);
    }

    private function vtodoWith(string $lines): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Mozilla//Thunderbird//EN\r\n"
            ."BEGIN:VTODO\r\nUID:tb-1\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:From Thunderbird\r\n"
            .$lines."END:VTODO\r\nEND:VCALENDAR\r\n";
    }
}
