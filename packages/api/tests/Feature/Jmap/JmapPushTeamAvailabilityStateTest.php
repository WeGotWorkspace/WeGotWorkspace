<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Calendar;
use App\Models\CalendarInstance;
use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Calendars\Availability\AvailabilitySettings;
use Illuminate\Support\Facades\DB;
use Tests\Support\AvailabilityTestFixtures;
use Tests\Support\InteractsWithJmapEventSource;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The `TeamAvailability` push type (#2520): one opaque state per viewer over the people they may
 * see free/busy of and the calendars that count towards their busy time. bob (switch on) and carol
 * (switch off) share the Team `eng`; dave, erin and frank are the outsiders and the switched-off
 * colleague the privacy cases need.
 */
final class JmapPushTeamAvailabilityStateTest extends WgwDatabaseTestCase
{
    use AvailabilityTestFixtures;
    use InteractsWithJmapEventSource;

    protected function setUp(): void
    {
        parent::setUp();
        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->configureWgwJwtKeys();
        $this->setUpAvailabilityFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->seedWgwUser('erin', displayName: 'Erin');
        $this->seedWgwUser('frank', displayName: 'Frank');
        foreach (['dave', 'erin', 'frank'] as $username) {
            $this->seedDefaultCalendarFor($username);
        }
        $this->joinCalendarFixtureTeam();
        $this->addToEng('frank');
        app(AvailabilitySettings::class)->setEnabled('erin', true);
    }

    protected function tearDown(): void
    {
        $this->tearDownAvailabilityFixtures();
        parent::tearDown();
    }

    public function test_a_viewer_with_nobody_visible_has_the_empty_state(): void
    {
        $this->assertSame('0', $this->stateOf('dave'));
    }

    public function test_the_state_is_an_opaque_hash_without_tokens_ids_or_people(): void
    {
        $this->writeTo('bob');
        $state = $this->stateOf('carol');

        $this->assertMatchesRegularExpression('/^[0-9a-f]{16}$/', $state);
        $this->assertSame($state, $this->stateOf('carol'), 'No write, no change.');
    }

    public function test_a_write_to_a_visible_colleagues_calendar_changes_the_state(): void
    {
        $before = $this->stateOf('carol');

        $this->writeTo('bob');

        $this->assertNotSame($before, $this->stateOf('carol'));
    }

    public function test_a_write_to_a_second_calendar_of_a_visible_colleague_changes_the_state(): void
    {
        $this->seedNamedCalendarFor('bob', 'second', 'Second');
        $before = $this->stateOf('carol');

        $this->writeTo('bob', 'second');

        $this->assertNotSame($before, $this->stateOf('carol'));
    }

    public function test_a_write_to_a_team_calendar_changes_the_state_of_everyone_who_sees_a_member(): void
    {
        $carol = $this->stateOf('carol');
        $bob = $this->stateOf('bob');

        $this->bumpTeamCalendar('eng');

        $this->assertNotSame($carol, $this->stateOf('carol'));
        $this->assertNotSame($bob, $this->stateOf('bob'));
    }

    public function test_a_write_to_the_calendar_of_someone_who_is_not_visible_does_not_change_the_state(): void
    {
        $before = $this->stateOf('carol');

        $this->writeTo('dave');
        $this->writeTo('erin');

        $this->assertSame($before, $this->stateOf('carol'), 'An outsider, even with the switch on, never rings.');
    }

    public function test_a_write_to_the_calendar_of_a_colleague_with_the_switch_off_does_not_change_the_state(): void
    {
        $before = $this->stateOf('carol');

        $this->writeTo('frank');

        $this->assertSame($before, $this->stateOf('carol'));
    }

    public function test_a_write_to_an_excluded_calendar_does_not_change_the_state(): void
    {
        $this->seedNamedCalendarFor('bob', 'private', 'Private');
        app(AvailabilitySettings::class)->setPref('bob', $this->calendarId('bob', 'private'), false, null);
        $before = $this->stateOf('carol');

        $this->writeTo('bob', 'private');

        $this->assertSame($before, $this->stateOf('carol'));
    }

    public function test_changing_the_include_choice_changes_the_state(): void
    {
        $this->seedNamedCalendarFor('bob', 'private', 'Private');
        $before = $this->stateOf('carol');

        app(AvailabilitySettings::class)->setPref('bob', $this->calendarId('bob', 'private'), false, null);

        $this->assertNotSame($before, $this->stateOf('carol'));
    }

    public function test_the_switch_changes_the_state(): void
    {
        app(AvailabilitySettings::class)->setEnabled('bob', false);
        $this->assertSame('0', $this->stateOf('carol'), 'Nobody left to see.');

        app(AvailabilitySettings::class)->setEnabled('bob', true);
        $this->assertNotSame('0', $this->stateOf('carol'));
    }

    public function test_a_colleague_switching_on_changes_the_state(): void
    {
        $before = $this->stateOf('carol');

        app(AvailabilitySettings::class)->setEnabled('frank', true);

        $this->assertNotSame($before, $this->stateOf('carol'));
    }

    public function test_joining_and_leaving_the_team_change_the_state(): void
    {
        $before = $this->stateOf('dave');
        $this->assertSame('0', $before);

        $this->addToEng('dave');
        $joined = $this->stateOf('dave');
        $this->assertNotSame('0', $joined);

        GroupMember::query()
            ->where('member_id', Principal::forUsername('dave')?->id)
            ->where('principal_id', Principal::query()->where('uri', 'principals/groups/eng')->value('id'))
            ->delete();
        $this->assertSame('0', $this->stateOf('dave'));
    }

    public function test_a_rename_of_a_visible_colleague_changes_the_state(): void
    {
        $before = $this->stateOf('carol');

        Principal::query()->where('uri', 'principals/bob')->update(['displayname' => 'Robert']);

        $this->assertNotSame($before, $this->stateOf('carol'));
    }

    public function test_the_type_is_served_only_when_asked_for_or_for_everything(): void
    {
        $token = $this->issueBearerTokenFor('carol');

        $this->assertArrayNotHasKey('TeamAvailability', $this->changedStates($this->readEventSource($token, 'Note'), 'carol'));
        $this->assertArrayHasKey('TeamAvailability', $this->changedStates($this->readEventSource($token, 'TeamAvailability'), 'carol'));
        $this->assertArrayHasKey('TeamAvailability', $this->changedStates($this->readEventSource($token), 'carol'));
    }

    public function test_a_write_rings_an_open_stream_for_the_type(): void
    {
        $token = $this->issueBearerTokenFor('carol');
        $id = $this->readEventSource($token, 'TeamAvailability')['id'];
        $this->assertIsString($id);
        $this->assertSame("retry: 3000\n\n", $this->eventSource($token, 'TeamAvailability', $id)->getContent());

        $this->writeTo('bob');

        $stream = $this->readEventSource($token, 'TeamAvailability', $id);
        $this->assertSame(['TeamAvailability'], array_keys($this->changedStates($stream, 'carol')));
    }

    public function test_the_session_advertises_the_push_type_on_the_availability_capability(): void
    {
        $session = $this->withBearer($this->issueBearerTokenFor('carol'))->getJson('/api/v1/jmap/session')->assertOk();
        $account = $session->json('accounts.carol.accountCapabilities');

        $this->assertIsArray($account);
        $this->assertSame('TeamAvailability', $account['urn:wgw:jmap:availability']['pushType'] ?? null);
    }

    public function test_the_state_costs_the_same_number_of_queries_for_few_and_many_colleagues(): void
    {
        $few = $this->queriesForState('carol');

        for ($i = 0; $i < 12; $i++) {
            $this->addColleagueWithCalendars('mate'.$i);
        }
        $many = $this->queriesForState('carol');

        $this->assertSame($few, $many, 'The number of reads must not grow with the number of colleagues.');
        $this->assertLessThanOrEqual(15, $many);
    }

    private function stateOf(string $username): string
    {
        return $this->changedStates($this->readEventSource($this->issueBearerTokenFor($username), 'TeamAvailability'), $username)['TeamAvailability'];
    }

    private function addToEng(string $username): void
    {
        $member = Principal::forUsername($username);
        $team = Principal::query()->where('uri', 'principals/groups/eng')->first();
        $this->assertNotNull($member);
        $this->assertNotNull($team);
        $this->addPrincipalToGroup($team, $member);
    }

    private function addColleagueWithCalendars(string $username): void
    {
        $this->seedWgwUser($username, displayName: ucfirst($username));
        $this->addToEng($username);
        $this->seedDefaultCalendarFor($username);
        $this->seedNamedCalendarFor($username, 'two', 'Two');
        $this->seedNamedCalendarFor($username, 'three', 'Three');
        app(AvailabilitySettings::class)->setEnabled($username, true);
    }

    private function writeTo(string $username, string $calendarUri = 'default'): void
    {
        static $n = 0;
        $n++;
        $this->seedEventViaPdo(
            $username,
            'e'.$n.'.ics',
            $this->eventIcs('uid-'.$n, ':20300107T100000Z', ':20300107T110000Z'),
            $calendarUri,
        );
    }

    private function bumpTeamCalendar(string $slug): void
    {
        $calendarIds = CalendarInstance::query()->where('principaluri', 'principals/groups/'.$slug)->pluck('calendarid');
        $this->assertNotEmpty($calendarIds);
        Calendar::query()->whereIn('id', $calendarIds)->increment('synctoken');
    }

    private function calendarId(string $username, string $uri): int
    {
        return (int) CalendarInstance::query()->where('principaluri', 'principals/'.$username)->where('uri', $uri)->value('calendarid');
    }

    private function queriesForState(string $username): int
    {
        $token = $this->issueBearerTokenFor($username);
        $this->readEventSource($token, 'TeamAvailability');
        DB::connection('wgw')->flushQueryLog();
        DB::connection('wgw')->enableQueryLog();
        $this->readEventSource($token, 'TeamAvailability');
        $count = count(DB::connection('wgw')->getQueryLog());
        DB::connection('wgw')->disableQueryLog();

        return $count;
    }
}
