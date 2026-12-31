<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\User;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Mcp\McpScopes;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Services\Teams\TeamColleagues;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Laravel\Passport\Passport;
use Tests\Support\AdminOverJmap;
use Tests\Support\Calendars\CalendarExtrasJmapClient;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\Calendars\CalendarJmapResult;
use Tests\Support\ConfiguresMcp;
use Tests\Support\DriveTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\Projects\ProjectsOverJmap;
use Tests\Support\SettingsOverJmap;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840 chunk B: one test per row of the external capability gate (plan.md). Each row
 * also checks that a member still passes the same check, so the gate is per user.
 */
final class ExternalUserGateTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use CalendarExtrasOverJmap;
    use ConfiguresMcp;
    use DriveTestFixtures;
    use GuestTestFixtures;
    use ProjectsOverJmap;
    use SettingsOverJmap;
    use TasksOverJmap;

    private GuestIdentity $guest;

    private string $guestToken;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->guest = $this->seedGuest();
        $this->guestToken = $this->guestBearerToken($this->guest);
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_row_1_no_personal_calendars_task_lists_notebooks_or_imports(): void
    {
        $this->tasksAs($this->guest->username, $this->guestToken)->createTaskList(['name' => 'Mine'])->assertSetError('forbidden');
        $this->asGuest()->postJson('/api/v1/notes/notebooks', ['name' => 'Mine'])->assertForbidden();
        $this->asGuest()->postJson('/api/v1/calendars/events/import', [])->assertForbidden();
        $this->asGuest()->postJson('/api/v1/tasks/items/import', [])->assertForbidden();
        $this->asGuest()->postJson('/api/v1/contacts/cards/import', [])->assertForbidden();
        $this->asGuest()->postJson('/api/v1/contacts/imports/apple-archive', [])->assertForbidden();
        // Calendar subscriptions are JMAP `CalendarSubscription/set` (#3228); a guest has no calendar settings capability.
        $this->assertUnknownCapability($this->guestCalendarExtras()->subscribe(['url' => 'https://example.test/x.ics']));

        $created = $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::CALENDARS], [
            ['Calendar/set', ['accountId' => $this->guest->username, 'create' => ['c1' => ['name' => 'Mine']]], 'a'],
        ])->assertOk();
        $this->assertSame([], (array) ($created->json('methodResponses.0.1.created') ?? []));
        $this->assertArrayHasKey('c1', (array) $created->json('methodResponses.0.1.notCreated'));

        $notebook = $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::NOTES], [
            ['Notebook/set', ['accountId' => $this->guest->username, 'create' => ['n1' => ['name' => 'Mine']]], 'a'],
        ])->assertOk();
        $this->assertArrayHasKey('n1', (array) $notebook->json('methodResponses.0.1.notCreated'));

        // A member still creates their own.
        $this->tasksAs('bob')->createTaskList(['name' => 'Mine'])->assertSucceeded();
        $this->asMember()->postJson('/api/v1/notes/notebooks', ['name' => 'Mine'])->assertSuccessful();
    }

    public function test_row_2_no_personal_drive_root_or_quota(): void
    {
        foreach (['/users/'.$this->guest->username, '/', '/users', '/groups'] as $path) {
            $status = $this->asGuest()->getJson('/api/v1/files/children?path='.rawurlencode($path))->status();
            $this->assertContains($status, [403, 404], $path);
        }
        $this->assertDirectoryDoesNotExist(storage_path('app/files/users/'.$this->guest->username));

        // A member's indexed home must stay invisible to a grant-less guest.
        Storage::disk('wgw_files')->put('users/bob/secret.md', 'private');
        $bobNodes = $this->jmap($this->issueBearerTokenFor('bob'), [JmapCapabilities::CORE, JmapCapabilities::FILENODE], [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => null], 'a'],
        ])->assertOk()->json('methodResponses.0.1.list');
        $this->assertNotEmpty($bobNodes);

        // FileNode calls index missing roots: they must not mint a guest home either.
        $guestCalls = $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::FILENODE], [
            ['FileNode/get', ['accountId' => $this->guest->username, 'ids' => null], 'a'],
            ['FileNode/query', ['accountId' => $this->guest->username], 'b'],
            ['FileNode/tags', ['accountId' => $this->guest->username], 'c'],
        ])->assertOk()->json('methodResponses');
        $this->assertSame('FileNode/get', $guestCalls[0][0]);
        $this->assertSame([], $guestCalls[0][1]['list']);
        $this->assertSame('FileNode/query', $guestCalls[1][0]);
        $this->assertSame([], $guestCalls[1][1]['ids']);
        $guestJson = json_encode($guestCalls, JSON_THROW_ON_ERROR);
        foreach (array_column($bobNodes, 'id') as $bobId) {
            $this->assertStringNotContainsString('"'.$bobId.'"', $guestJson);
        }
        $this->assertFalse(Storage::disk('wgw_files')->directoryExists('users/'.$this->guest->username));
        $this->assertFalse(DB::connection('wgw')->table('jmap_file_nodes')
            ->where('storage_key', 'users/'.$this->guest->username)->exists());

        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::QUOTA], [
            ['Quota/get', ['accountId' => $this->guest->username], 'a'],
        ])->assertStatus(400)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');

        $this->asMember()->getJson('/api/v1/files/children?path=/users/bob')->assertOk();
        $this->jmap($this->issueBearerTokenFor('bob'), [JmapCapabilities::CORE, JmapCapabilities::FILENODE], [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => null], 'a'],
        ])->assertOk();
    }

    /**
     * No personal root must not hide what is shared: a guest with one grant sees exactly that
     * item through FileNode, and none of the owner's other files (Epic #2840; C, D and F rely on it).
     */
    public function test_row_2_a_guest_still_sees_exactly_what_is_shared(): void
    {
        $disk = Storage::disk('wgw_files');
        $disk->put('users/bob/shared/plan.md', 'shared');
        $disk->put('users/bob/shared/notes.md', 'shared too');
        $disk->put('users/bob/private.md', 'private');
        $this->asMember()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/bob/shared',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'view']],
        ])->assertCreated();
        // Before chunk C a grant cannot name a guest; accepting an invite turns a grant into
        // exactly this user grant (GuestInvitationAccept), so hand alice's over to the guest.
        $this->assertSame(1, DriveShareGrant::query()->where('grantee_user', 'alice')
            ->update(['grantee_user' => $this->guest->username]));
        $bobNodes = $this->jmap($this->issueBearerTokenFor('bob'), [JmapCapabilities::CORE, JmapCapabilities::FILENODE], [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => null], 'a'],
        ])->assertOk()->json('methodResponses.0.1.list');

        $calls = $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::FILENODE], [
            ['FileNode/get', ['accountId' => $this->guest->username, 'ids' => null], 'a'],
            ['FileNode/query', ['accountId' => $this->guest->username], 'b'],
        ])->assertOk()->json('methodResponses');

        $names = array_map(static fn (array $node): string => (string) $node['name'], $calls[0][1]['list']);
        sort($names);
        $this->assertSame(['notes.md', 'plan.md', 'shared'], $names);
        $this->assertCount(3, $calls[1][1]['ids']);
        $seen = array_column($calls[0][1]['list'], 'id');
        foreach ($bobNodes as $node) {
            if (! in_array($node['name'], ['shared', 'plan.md', 'notes.md'], true)) {
                $this->assertNotContains($node['id'], $seen, (string) $node['name']);
            }
        }
        $this->assertFalse($disk->directoryExists('users/'.$this->guest->username));
    }

    public function test_a_guest_owns_no_share_path_under_their_own_username(): void
    {
        $path = '/users/'.$this->guest->username.'/plan.md';

        $this->asGuest()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path, 'kind' => 'public', 'defaultAccess' => 'view',
        ])->assertForbidden();
        $this->assertSame(0, DB::table('drive_shares')->count());
        $this->asGuest()->shareJmap('GET', '/api/v1/files/shares/at-path?path='.rawurlencode($path))->assertForbidden();

        // Nor a group path, of either kind: a guest belongs to no group.
        foreach ([$path, '/groups/team/plan.md'] as $anyPath) {
            $this->asGuest()->shareJmap('POST', '/api/v1/files/shares', [
                'path' => $anyPath, 'kind' => 'member', 'defaultAccess' => 'view',
            ])->assertForbidden();
        }
        $this->asGuest()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/groups/team/plan.md', 'kind' => 'public', 'defaultAccess' => 'view',
        ])->assertForbidden();
        $this->assertSame(0, DB::table('drive_shares')->count());

        // A member still shares their own file.
        $this->asMember()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/bob/plan.md', 'kind' => 'public', 'defaultAccess' => 'view',
        ])->assertSuccessful();
    }

    public function test_row_3_no_mail(): void
    {
        $this->assertUnknownCapability($this->guestCalendarExtras()->setting('CalendarReplyMailbox'));
        $this->assertUnknownCapability($this->guestCalendarExtras()->testReplyMailbox());
        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::MAIL], [])
            ->assertStatus(400)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    /** Meet rooms of their own: row 12, {@see ExternalMeetRoomGateTest}. */
    public function test_row_4_no_dms(): void
    {
        $this->asGuest()->postJson('/api/v1/chat/dms', ['principal' => 'bob'])->assertForbidden();
    }

    public function test_row_5_no_app_passwords(): void
    {
        // App passwords and devices are JMAP types under account-security (#3229): not in a guest's Session.
        $using = [JmapCapabilities::CORE, JmapCapabilities::ACCOUNT_SECURITY];
        foreach (['AppPassword/get', 'Device/get', 'AppPassword/set'] as $method) {
            $this->jmap($this->guestToken, $using, [[$method, ['accountId' => 'guest@example.com'], 'a']])
                ->assertStatus(400)
                ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        }
        $session = $this->asGuest()->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::ACCOUNT_SECURITY, (array) $session->json('capabilities'));
        $member = $this->issueBearerTokenFor('bob');
        $this->jmap($member, $using, [['AppPassword/get', ['accountId' => 'bob'], 'a']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'AppPassword/get');
    }

    public function test_row_6_no_admin_or_team_admin_surfaces(): void
    {
        $this->asGuest()->getJson('/api/v1/admin/state')->assertForbidden();
        // Team rosters and member writes are JMAP (#3227): a guest's session has no teams capability.
        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::TEAMS], [
            ['Team/set', ['accountId' => $this->guest->username, 'update' => ['team' => ['members/bob/isTeamAdmin' => true]]], 'c0'],
        ])->assertStatus(400)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        $this->assertArrayNotHasKey(JmapCapabilities::TEAMS, $this->asGuest()->getJson('/api/v1/jmap/session')->assertOk()->json('capabilities'));
    }

    public function test_row_7_no_team_or_project_creation(): void
    {
        $this->asGuest()->projects()->create(['name' => 'X', 'groupSlug' => 'team'])->assertForbidden();
        $this->adminJmap($this->guestToken, [['AdminTeam/set', ['accountId' => $this->guest->username, 'create' => ['t' => ['name' => 'x']]], 'c']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_row_8_no_mcp_or_ai_connectors(): void
    {
        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::ACCOUNT_SECURITY], [['McpGrant/get', ['accountId' => 'guest@example.com'], 'a']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');

        $this->flushHeaders();
        $this->enableMcp();
        $user = User::query()->where('username', $this->guest->username)->firstOrFail();
        Passport::actingAs($user, [McpScopes::SETTINGS], 'api', $this->mcpClient());
        $this->postJson('/mcp', ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list'])->assertForbidden();
    }

    public function test_row_9_no_member_directory_or_pickers(): void
    {
        $this->asGuest()->shareJmap('GET', '/api/v1/files/shares/principals')->assertForbidden();
        $this->asGuest()->shareJmap('GET', '/api/v1/files/shares/by-principal?principal=bob')->assertForbidden();
        // The invitee picker is JMAP `CalendarInvitee/get` (#3228), under calendar settings.
        $this->assertUnknownCapability($this->guestCalendarExtras()->invitees());
        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::TEAMS], [
            ['TeamCandidate/query', ['accountId' => $this->guest->username, 'filter' => ['teamId' => 'team', 'text' => 'bob']], 'c0'],
        ])->assertStatus(400)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        $this->asGuest()->getJson('/api/v1/search/results?q=bob')->assertForbidden();

        // A guest is in no Team, so the colleague rule gives no colleagues.
        $this->assertSame([$this->guest->username], $this->app->make(TeamColleagues::class)->colleagues($this->guest->username)->usernames());
    }

    public function test_row_10_no_personal_chat_channel_or_ad_hoc_meeting(): void
    {
        $this->asGuest()->postJson('/api/v1/chat/channels', ['name' => 'Mine', 'kind' => 'channel'])->assertForbidden();
        $this->asGuest()->postJson('/api/v1/chat/channels', ['name' => 'Call', 'kind' => 'meeting'])->assertForbidden();

        $this->asMember()->postJson('/api/v1/chat/channels', ['name' => 'Mine', 'kind' => 'channel'])->assertCreated();
    }

    public function test_row_11_jmap_session_leaves_out_mail_contacts_availability_and_calendar_settings(): void
    {
        $session = $this->asGuest()->getJson('/api/v1/jmap/session')->assertOk();
        $capabilities = array_keys((array) $session->json('capabilities'));
        foreach ([JmapCapabilities::MAIL, JmapCapabilities::CONTACTS, JmapCapabilities::AVAILABILITY, JmapCapabilities::QUOTA, JmapCapabilities::CALENDAR_SETTINGS] as $urn) {
            $this->assertNotContains($urn, $capabilities, $urn);
            $this->assertArrayNotHasKey($urn, (array) $session->json('primaryAccounts'));
        }
        foreach ([JmapCapabilities::FILENODE, JmapCapabilities::NOTES, JmapCapabilities::CHAT, JmapCapabilities::CALENDAR_INBOX] as $urn) {
            $this->assertContains($urn, $capabilities, $urn);
        }

        $calls = [
            JmapCapabilities::MAIL => [],
            JmapCapabilities::CONTACTS => [['AddressBook/get', ['accountId' => $this->guest->username], 'a']],
            JmapCapabilities::AVAILABILITY => [],
            JmapCapabilities::CALENDAR_SETTINGS => [['WorkingHours/get', ['accountId' => $this->guest->username, 'ids' => ['singleton']], 'a']],
        ];
        foreach ($calls as $urn => $methodCalls) {
            $this->jmap($this->guestToken, [JmapCapabilities::CORE, $urn], $methodCalls)
                ->assertStatus(400)
                ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        }

        // A member keeps them, and a guest's Session state differs from a member's.
        $member = $this->asMember()->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::CONTACTS, (array) $member->json('capabilities'));
        $this->assertArrayHasKey(JmapCapabilities::CALENDAR_SETTINGS, (array) $member->json('capabilities'));
        // The admin types are for instance admins only (#3231).
        $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, (array) $member->json('capabilities'));
        $this->assertNotSame($member->json('state'), $session->json('state'));
    }

    public function test_profile_and_two_factor_settings_are_closed(): void
    {
        // A guest reads their own UserSettings (origin guest) but cannot change it (#3221).
        $settings = $this->userSettings($this->guestToken, $this->guest->username);
        $this->assertSame('guest', $settings['origin']);
        $error = $this->settingsSetError($this->updateUserSettings($this->guestToken, $this->guest->username, [
            'displayName' => 'Someone else',
            'email' => 'mine@outside.example',
            'currentPassword' => 'secret',
        ]));
        $this->assertSame('forbidden', $error['type']);
        $this->assertSame($settings['displayName'], $this->userSettings($this->guestToken, $this->guest->username)['displayName']);
        $this->asGuest()->postJson('/api/v1/settings/totp')->assertForbidden();
    }

    public function test_reading_lists_provisions_no_home_collections_for_a_guest(): void
    {
        $this->tasksAs($this->guest->username, $this->guestToken)->taskLists()->assertSucceeded();
        $this->asGuest()->getJson('/api/v1/notes/notebooks')->assertOk();
        $this->asGuest()->getJson('/api/v1/chat/channels')->assertOk();
        $this->jmap($this->guestToken, [JmapCapabilities::CORE, JmapCapabilities::CALENDARS], [
            ['Calendar/get', ['accountId' => $this->guest->username], 'c0'],
        ])->assertOk();
        // The nightly backfills walk every user; they skip guests too.
        app(UserCalendarCollectionsProvisioner::class)->ensureForAllUsers();
        app(InboxTaskListProvisioner::class)->ensureForAllUsers();
        app(AddressBookProvisioner::class)->ensureForAllUsers();

        $principal = 'principals/'.$this->guest->username;
        $this->assertSame(0, DB::connection('wgw')->table('calendarinstances')->where('principaluri', $principal)->count());
        $this->assertSame(0, DB::connection('wgw')->table('addressbooks')->where('principaluri', $principal)->count());
        // A member still gets theirs.
        $this->assertGreaterThan(0, DB::connection('wgw')->table('calendarinstances')->where('principaluri', 'principals/bob')->count());
    }

    public function test_what_a_guest_keeps(): void
    {
        $this->asGuest()->getJson('/api/v1/me')->assertOk();
        $this->asGuest()->shareJmap('GET', '/api/v1/files/shared-with-me')->assertOk();
        $this->asGuest()->getJson('/api/v1/notifications')->assertOk();
    }

    private function guestCalendarExtras(): CalendarExtrasJmapClient
    {
        return $this->calendarExtrasAs($this->guest->username, $this->guestToken);
    }

    /** A guest's request naming `urn:wgw:jmap:calendar-settings` is refused whole (REST was 403). */
    private function assertUnknownCapability(CalendarJmapResult $result): void
    {
        $result->assertSetError('urn:ietf:params:jmap:error:unknownCapability');
        $this->assertSame(400, $result->httpStatus());
    }

    private function asGuest(): static
    {
        return $this->withBearer($this->guestToken);
    }

    private function asMember(): static
    {
        return $this->withBearer($this->issueBearerTokenFor('bob'));
    }

    /**
     * @param  list<string>  $using
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function jmap(string $token, array $using, array $calls): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', ['using' => $using, 'methodCalls' => $calls]);
    }
}
