<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Models\CalendarObject;
use App\Models\CalendarRsvpToken;
use App\Models\Card;
use App\Models\GoogleMigrationJob;
use App\Models\GoogleMigrationRun;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Admin\AdminGroupManagementService;
use App\Services\GoogleMigration\GoogleMigrationService;
use App\Services\Settings\GroupDirectoryService;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakesGoogleWorkspace;
use Tests\Support\WgwDatabaseTestCase;

/** Move a whole Google Workspace organization (Epic #2930) against a fake Google. */
final class GoogleMigrationTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use FakesGoogleWorkspace;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->fakeGoogle();
        Mail::fake();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_uploaded_key_is_never_returned_or_logged(): void
    {
        $key = $this->googleKeyJson();
        $res = $this->withBearer($this->adminBearerToken())
            ->putJson('/api/v1/admin/google-migration/connection', ['key' => $key, 'adminEmail' => 'dana@acme.test'])
            ->assertOk()
            ->assertJsonPath('connection.clientId', '1234567890');
        $this->assertStringNotContainsString('PRIVATE KEY', (string) $res->getContent());

        $state = $this->withBearer($this->adminBearerToken())->getJson('/api/v1/admin/google-migration')->assertOk();
        $this->assertStringNotContainsString('PRIVATE KEY', (string) $state->getContent());
        $stored = (string) AppSetting::getValue('google_migration_key');
        $this->assertNotSame('', $stored);
        $this->assertStringNotContainsString('PRIVATE KEY', $stored, 'The key is encrypted at rest.');
    }

    public function test_a_non_service_account_key_is_refused(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->putJson('/api/v1/admin/google-migration/connection', ['key' => '{"type":"authorized_user"}', 'adminEmail' => 'dana@acme.test'])
            ->assertStatus(400);
    }

    public function test_only_admins_reach_the_move(): void
    {
        $this->withBearer($this->userBearerToken())->getJson('/api/v1/admin/google-migration')->assertForbidden();
    }

    public function test_access_test_falls_back_and_names_a_missing_scope(): void
    {
        $this->connect();
        $this->googleDelegated = array_values(array_filter($this->googleDelegated, static fn (string $s): bool => ! str_ends_with($s, '/keep.readonly')));

        $res = $this->withBearer($this->adminBearerToken())->postJson('/api/v1/admin/google-migration/connection/tests')->assertOk();
        $types = collect($res->json('types'))->keyBy('type');
        $this->assertTrue($types['calendar']['ok']);
        $this->assertFalse($types['calendar']['readonly'], 'Only the read-write calendar scope is delegated.');
        $this->assertTrue($types['drive']['readonly']);
        $this->assertFalse($types['keep']['ok']);
        $this->assertStringContainsString('delegation entry', $types['keep']['error']);
        $this->assertFalse($res->json('ok'));
    }

    public function test_whole_move_lands_every_type_and_sends_no_invitation(): void
    {
        config(['wgw.mail_transport_enabled' => true]);
        $this->connect();
        $admin = $this->adminBearerToken();

        $inventory = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->assertOk();
        $person = $inventory->json('people.0');
        $this->assertSame('dana', $person['username']);
        $this->assertSame('new', $person['account']);
        $this->assertTrue($person['makeAdmin'], 'A Google admin is pre-ticked, not granted silently.');
        $person['makeAdmin'] = false;

        $run = $this->move($admin, [$person]);
        $this->assertSame('done', $run['status']);
        $jobs = collect($run['people'][0]['jobs'])->keyBy('type');
        foreach (['calendar', 'contacts', 'tasks', 'keep', 'drive'] as $type) {
            $this->assertSame('done', $jobs[$type]['status'], $type.': '.json_encode($jobs[$type]));
        }
        $this->assertSame(1, $jobs['calendar']['counts']['events_created']);
        $this->assertSame(1, $jobs['calendar']['counts']['calendars_skipped_not_owner']);
        $this->assertSame(2, $jobs['contacts']['counts']['contacts_created'], 'One contact and one group card.');
        $this->assertSame(2, $jobs['tasks']['counts']['tasks_created']);
        $this->assertSame(1, $jobs['keep']['counts']['notes_created'], 'The trashed note stays behind.');
        $this->assertSame(1, $jobs['drive']['counts']['files']);
        $this->assertSame(1, $jobs['drive']['counts']['exports']);

        // Never an invitation, not even to the outside guest.
        Mail::assertNothingSent();
        $this->assertSame(0, CalendarRsvpToken::query()->count());
        $this->assertDatabaseMissing('users', ['username' => 'dana', 'is_admin' => 1], 'wgw');

        // What landed.
        $event = (string) CalendarObject::query()->where('uid', 'ev1@google.com')->value('calendardata');
        $this->assertStringContainsString('Kickoff', $event);
        $this->assertStringContainsString('guest@outside.example', $event, 'Attendees are kept.');
        $card = str_replace("\r\n ", '', (string) Card::query()->where('uid', 'c1')->value('carddata'));
        $this->assertStringContainsString('X-APPLE-OMIT-YEAR=1604', $card);
        $this->assertStringContainsString('sip:kees@sip.example', $card);
        $this->assertStringContainsString('Shoe size: 44', $card);
        $group = (string) Card::query()->where('uid', 'google-group-g1')->value('carddata');
        $this->assertStringContainsString('urn:uuid:c1', $group);
        $child = (string) CalendarObject::query()->where('uid', 'google-task-t2')->value('calendardata');
        $this->assertStringContainsString('RELATED-TO;RELTYPE=PARENT:google-task-t1', $child);
        $note = (string) CalendarObject::query()->where('componenttype', 'VJOURNAL')->where('calendardata', 'like', '%Boodschappen%')->value('calendardata');
        $this->assertStringContainsString('google-keep', $note);
        $this->assertStringContainsString('- [x] Melk', str_replace('\\n', "\n", $note));
        $dir = $this->adminDataDirectory().'/files/users/dana/Google Drive/Klanten∕2026';
        $this->assertSame($this->google['file'], file_get_contents($dir.'/data.bin'));
        $this->assertFileExists($dir.'/Plan.docx');

        $report = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/report')->assertOk();
        $reasons = implode("\n", array_column($report->json('losses'), 'reason'));
        $this->assertStringContainsString('form files cannot be exported', $reasons);
        $this->assertStringContainsString('focusTime', $reasons);
    }

    public function test_second_run_overwrites_and_adds_only_changes(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');
        $this->move($admin, [$person]);

        $this->google['event'] = str_replace('SUMMARY:Kickoff', 'SUMMARY:Kickoff (moved)', $this->google['event']);
        $this->google['file'] = 'changed bytes';
        $this->google['fileTime'] = '2026-12-18T09:00:00Z';
        $second = $this->move($admin, [$person]);

        $this->assertSame(2, $second['pass']);
        $jobs = collect($second['people'][0]['jobs'])->keyBy('type');
        $this->assertSame(1, $jobs['calendar']['counts']['events_replaced']);
        $this->assertSame(2, $jobs['contacts']['counts']['contacts_already_there']);
        $this->assertSame(2, $jobs['tasks']['counts']['tasks_already_there']);
        $this->assertSame(1, $jobs['keep']['counts']['notes_already_there']);
        $this->assertSame(1, $jobs['drive']['counts']['files'], 'The changed file moves again.');
        $this->assertSame(1, $jobs['drive']['counts']['files_already_there'], 'The unchanged export is skipped.');
        $this->assertSame(1, CalendarObject::query()->where('uid', 'ev1@google.com')->count());
        $this->assertStringContainsString('Kickoff (moved)', (string) CalendarObject::query()->where('uid', 'ev1@google.com')->value('calendardata'));
        $this->assertSame('changed bytes', file_get_contents($this->adminDataDirectory().'/files/users/dana/Google Drive/Klanten∕2026/data.bin'));
    }

    public function test_an_open_tab_may_not_move_a_drive_over_the_limit(): void
    {
        config(['wgw.google_migration.tab_drive_max_bytes' => 5000]);
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');

        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'tab', 'people' => [$person]]])
            ->assertStatus(400)
            ->assertJsonPath('error', fn (string $m): bool => str_contains($m, 'too large'));
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'tab', 'types' => ['calendar'], 'people' => [$person]]])
            ->assertCreated();
    }

    public function test_an_unknown_drive_size_counts_as_over_the_tab_limit(): void
    {
        $this->google['drive_about_fails'] = true;
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')
            ->assertOk()
            ->assertJsonPath('people.0.driveBytes', -1)
            ->json('people.0');

        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'tab', 'people' => [$person]]])
            ->assertStatus(400);
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'people' => [$person]]])
            ->assertCreated();
    }

    public function test_a_username_that_belongs_to_another_account_is_refused(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');
        $person['username'] = 'bob';
        $person['makeAdmin'] = true;

        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'people' => [$person]]])
            ->assertStatus(400)
            ->assertJsonPath('error', fn (string $m): bool => str_contains($m, 'bob'));
        $this->assertSame(0, GoogleMigrationRun::query()->count());
        $this->assertDatabaseMissing('users', ['username' => 'bob', 'is_admin' => 1], 'wgw');
        $this->assertSame(0, CalendarObject::query()->count());
    }

    public function test_a_step_does_nothing_while_another_step_holds_the_run(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');
        $run = $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'people' => [$person]]])->assertCreated()->json();

        $lock = Cache::lock('google-migration-step:'.$run['id'], 60);
        $this->assertTrue($lock->get());
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/steps')->assertOk()->assertJsonPath('busy', true);
        $lock->release();

        $this->assertSame(0, GoogleMigrationJob::query()->where('status', '!=', 'pending')->count());
    }

    public function test_a_failed_import_keeps_the_copies_from_the_first_pass(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');
        $person['makeAdmin'] = false;
        $this->move($admin, [$person]);

        // Same UIDs, but the event is rejected by the importer and the card is over the byte cap.
        $this->google['event'] = str_replace('SUMMARY:Kickoff', "SUMMARY:Broken\r\nRRULE:FREQ=WHENEVER", $this->google['event']);
        $this->google['card'] = str_replace('FN:Kees Jansen', 'FN:Changed Name', $this->google['card']);
        config(['wgw.contacts.import_max_bytes' => 10]);
        $second = $this->move($admin, [$person]);

        $this->assertStringContainsString('SUMMARY:Kickoff', (string) CalendarObject::query()->where('uid', 'ev1@google.com')->value('calendardata'));
        $this->assertSame(1, CalendarObject::query()->where('uid', 'ev1@google.com')->count());
        $card = (string) Card::query()->where('uid', 'c1')->value('carddata');
        $this->assertStringContainsString('FN:Kees Jansen', $card);
        $this->assertStringNotContainsString('Changed Name', $card);

        $report = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/runs/'.$second['id'].'/report')->assertOk();
        $items = implode("\n", array_column($report->json('losses'), 'item'));
        $this->assertStringContainsString('event "Broken"', $items);
        $this->assertStringContainsString('contact c1', $items);
    }

    public function test_two_people_with_one_username_are_refused(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $people = [
            ['email' => 'a.b@acme.test', 'username' => GoogleMigrationService::usernameFor('a.b@acme.test'), 'name' => 'A B', 'makeAdmin' => true],
            ['email' => 'a-b@acme.test', 'username' => GoogleMigrationService::usernameFor('a-b@acme.test'), 'name' => 'A-B'],
        ];
        $this->assertSame($people[0]['username'], $people[1]['username']);

        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'types' => ['calendar'], 'people' => $people]])
            ->assertStatus(400);
        $this->assertSame(0, GoogleMigrationRun::query()->count());
        $this->assertDatabaseMissing('users', ['username' => 'a-b'], 'wgw');
    }

    public function test_contacts_and_tasks_finish_over_several_steps_with_no_time_budget(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $person = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->json('people.0');
        $person['makeAdmin'] = false;
        $started = $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'types' => ['contacts', 'tasks'], 'people' => [$person]]])->assertCreated()->json();
        $run = GoogleMigrationRun::query()->findOrFail($started['id']);

        $steps = 0;
        $progress = [];
        while ($run->refresh()->status === 'running' && $steps < 40) {
            $progress = app(GoogleMigrationService::class)->step($run, 0.0);
            $steps++;
        }

        $this->assertSame('done', $progress['status']);
        $this->assertGreaterThan(3, $steps, 'Each step does a small unit and saves its cursor.');
        $jobs = collect($progress['people'][0]['jobs'])->keyBy('type');
        $this->assertSame(2, $jobs['contacts']['counts']->contacts_created);
        $this->assertSame(2, $jobs['tasks']['counts']->tasks_created);
    }

    public function test_a_shared_drive_becomes_a_team_with_its_members_and_widened_roles(): void
    {
        $this->google['drives'] = [['id' => 'D1', 'name' => 'Marketing']];
        $this->google['permissions']['D1'] = [
            ['type' => 'user', 'role' => 'organizer', 'emailAddress' => 'dana@acme.test'],
            ['type' => 'user', 'role' => 'reader', 'emailAddress' => 'kim@acme.test'],
        ];
        $this->connect();
        $admin = $this->adminBearerToken();
        $inventory = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->assertOk();
        $this->assertSame('marketing', $inventory->json('sharedDrives.0.team'));
        $dana = $inventory->json('people.0');
        $dana['makeAdmin'] = false;
        $people = [$dana, ['email' => 'kim@acme.test', 'username' => 'kim', 'name' => 'Kim']];

        $run = $this->move($admin, $people, $inventory->json('sharedDrives'), ['drive']);
        $this->assertSame('done', $run['status']);

        $members = app(GroupDirectoryService::class)->memberPrincipalUris(AdminConstants::GROUP_PREFIX.'marketing');
        $this->assertContains('principals/dana', $members);
        $this->assertContains('principals/kim', $members);
        $report = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/report')->assertOk();
        $reasons = implode("\n", array_column($report->json('losses'), 'reason'));
        $this->assertStringContainsString('Was reader on "Marketing"', $reasons);

        // The same drive again reuses its Team.
        $again = $this->move($admin, $people, $inventory->json('sharedDrives'), ['drive']);
        $this->assertSame('done', $again['status']);
    }

    public function test_shared_drives_that_share_a_slug_or_hit_an_unrelated_team_are_refused(): void
    {
        $this->connect();
        $admin = $this->adminBearerToken();
        $dana = ['email' => 'dana@acme.test', 'username' => 'dana', 'name' => 'Dana'];
        $options = static fn (array $drives): array => ['options' => ['driver' => 'worker', 'types' => ['calendar'], 'people' => [$dana], 'sharedDrives' => $drives]];

        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', $options([
            ['id' => 'D1', 'name' => 'Sales', 'members' => []],
            ['id' => 'D2', 'name' => 'sales', 'members' => []],
        ]))->assertStatus(400);
        $this->assertSame(0, GoogleMigrationRun::query()->count());
        $this->assertDatabaseMissing('users', ['username' => 'dana'], 'wgw');

        app(AdminGroupManagementService::class)->create('support', 'Support');
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs', $options([['id' => 'D3', 'name' => 'Support', 'members' => []]]))->assertStatus(400);
        $this->assertSame(0, GoogleMigrationRun::query()->count());
        $this->assertDatabaseMissing('users', ['username' => 'dana'], 'wgw');
    }

    public function test_a_one_character_drive_name_gets_a_valid_team_slug(): void
    {
        $this->google['drives'] = [['id' => 'D9', 'name' => 'Q']];
        $this->connect();
        $admin = $this->adminBearerToken();
        $inventory = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration/inventory')->assertOk();
        $slug = (string) $inventory->json('sharedDrives.0.team');
        $this->assertGreaterThanOrEqual(2, strlen($slug));
        $dana = $inventory->json('people.0');
        $dana['makeAdmin'] = false;

        $run = $this->move($admin, [$dana], $inventory->json('sharedDrives'), ['drive']);
        $this->assertSame('done', $run['status']);
        $this->assertTrue(Principal::query()->where('uri', AdminConstants::GROUP_PREFIX.$slug)->exists());
    }

    public function test_hosted_service_connects_with_the_admin_email_only(): void
    {
        config(['wgw.google_migration.service_account_key' => $this->googleKeyJson()]);
        $admin = $this->adminBearerToken();

        $state = $this->withBearer($admin)->getJson('/api/v1/admin/google-migration')->assertOk();
        $state->assertJsonPath('connection.hosted', true)->assertJsonPath('connection.connected', false)->assertJsonPath('connection.clientId', '1234567890');
        $this->assertStringNotContainsString('PRIVATE KEY', (string) $state->getContent());

        $this->withBearer($admin)->putJson('/api/v1/admin/google-migration/connection', ['adminEmail' => 'not-an-email'])->assertStatus(400);
        $this->withBearer($admin)->putJson('/api/v1/admin/google-migration/connection', ['adminEmail' => 'dana@acme.test'])
            ->assertOk()
            ->assertJsonPath('connection.connected', true)
            ->assertJsonPath('connection.hosted', true);
        $this->assertNull(AppSetting::getValue('google_migration_key'), 'No customer key is stored on the hosted service.');
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/connection/tests')->assertOk()->assertJsonPath('ok', true);
    }

    public function test_self_host_still_needs_an_uploaded_key(): void
    {
        $admin = $this->adminBearerToken();
        $this->withBearer($admin)->getJson('/api/v1/admin/google-migration')->assertOk()->assertJsonPath('connection.hosted', false);
        $this->withBearer($admin)->putJson('/api/v1/admin/google-migration/connection', ['adminEmail' => 'dana@acme.test'])->assertStatus(400);
    }

    private function connect(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->putJson('/api/v1/admin/google-migration/connection', ['key' => $this->googleKeyJson(), 'adminEmail' => 'dana@acme.test'])
            ->assertOk();
    }

    /**
     * @param  list<array<string, mixed>>  $people
     * @param  list<array<string, mixed>>  $drives
     * @param  list<string>|null  $types
     * @return array<string, mixed>
     */
    private function move(string $token, array $people, array $drives = [], ?array $types = null): array
    {
        $options = ['driver' => 'worker', 'people' => $people, 'sharedDrives' => $drives] + ($types !== null ? ['types' => $types] : []);
        $run = $this->withBearer($token)->postJson('/api/v1/admin/google-migration/runs', ['options' => $options])->assertCreated()->json();
        for ($i = 0; $i < 10 && $run['status'] === 'running'; $i++) {
            $run = $this->withBearer($token)->postJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/steps')->assertOk()->json();
        }
        $this->assertNotNull(GoogleMigrationRun::query()->find($run['id']));

        return $run;
    }
}
