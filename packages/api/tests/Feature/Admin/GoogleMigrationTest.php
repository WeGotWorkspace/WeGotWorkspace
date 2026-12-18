<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Models\CalendarObject;
use App\Models\CalendarRsvpToken;
use App\Models\Card;
use App\Models\GoogleMigrationJob;
use App\Models\GoogleMigrationRun;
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
        $this->withBearer($admin)->postJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/steps')->assertOk();
        $lock->release();

        $this->assertSame(0, GoogleMigrationJob::query()->where('status', '!=', 'pending')->count());
    }

    private function connect(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->putJson('/api/v1/admin/google-migration/connection', ['key' => $this->googleKeyJson(), 'adminEmail' => 'dana@acme.test'])
            ->assertOk();
    }

    /**
     * @param  list<array<string, mixed>>  $people
     * @return array<string, mixed>
     */
    private function move(string $token, array $people): array
    {
        $run = $this->withBearer($token)->postJson('/api/v1/admin/google-migration/runs', ['options' => ['driver' => 'worker', 'people' => $people]])->assertCreated()->json();
        for ($i = 0; $i < 10 && $run['status'] === 'running'; $i++) {
            $run = $this->withBearer($token)->postJson('/api/v1/admin/google-migration/runs/'.$run['id'].'/steps')->assertOk()->json();
        }
        $this->assertNotNull(GoogleMigrationRun::query()->find($run['id']));

        return $run;
    }
}
