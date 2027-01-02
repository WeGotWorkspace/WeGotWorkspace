<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Models\CalendarAvailabilityPref;
use App\Services\Calendars\Availability\AvailabilitySettings;
use Illuminate\Support\Facades\Route;
use Tests\Support\AvailabilityTestFixtures;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\Calendars\CalendarJmapResult;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #1909: the `AvailabilitySettings` singleton (JMAP `AvailabilitySettings/get|set`
 * since #3228, formerly `GET|PUT /api/v1/calendars/availability`). Defaults,
 * round trip, `invalidProperties` for wrong types (REST 400) and for foreign
 * calendars and details on a Team calendar (REST 422; nothing written),
 * choices kept while off.
 */
final class CalendarAvailabilitySettingsTest extends WgwDatabaseTestCase
{
    use AvailabilityTestFixtures;
    use CalendarExtrasOverJmap;

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAvailabilityFixtures();
        $this->token = $this->issueBearerTokenFor('carol');
    }

    protected function tearDown(): void
    {
        $this->tearDownAvailabilityFixtures();
        parent::tearDown();
    }

    public function test_defaults_list_own_and_team_calendars_included_and_busy(): void
    {
        $this->seedNamedCalendarFor('carol', 'work', 'Work');

        $settings = $this->settings()->assertSucceeded()->json();
        $this->assertIsArray($settings);
        foreach ($settings['calendars'] as $calendar) {
            $this->assertTrue($calendar['color'] === null || is_string($calendar['color']));
        }
        $settings['calendars'] = array_map(static fn (array $calendar): array => array_diff_key($calendar, ['color' => 1]), $settings['calendars']);

        $this->assertSame([
            'enabled' => false,
            'teams' => [['slug' => 'eng', 'name' => 'Engineering']],
            'calendars' => [
                $this->row('default', 'personal'),
                $this->row('work', 'personal', name: 'Work'),
                $this->row('group-eng', 'team', name: 'Engineering'),
            ],
        ], $settings);
    }

    public function test_round_trip_and_choices_are_kept_while_off(): void
    {
        $this->putSettings([
            'enabled' => true,
            'calendars' => [
                ['calendarId' => 'default', 'detail' => 'details'],
                ['calendarId' => 'group-eng', 'include' => false],
            ],
        ])->assertSucceeded()->assertJsonPath('enabled', true);

        $this->putSettings(['enabled' => false])->assertSucceeded();
        $this->putSettings(['enabled' => true])->assertSucceeded();

        $settings = $this->settings()->assertSucceeded();
        $this->assertTrue($settings->json('enabled'));
        $byId = array_column($settings->json('calendars'), null, 'calendarId');
        $this->assertSame(['include' => true, 'detail' => 'details'], array_intersect_key($byId['default'], ['include' => 1, 'detail' => 1]));
        $this->assertSame(['include' => false, 'detail' => 'busy'], array_intersect_key($byId['group-eng'], ['include' => 1, 'detail' => 1]));
    }

    public function test_details_on_a_team_calendar_is_refused_and_nothing_is_written(): void
    {
        $this->putSettings([
            'enabled' => true,
            'calendars' => [
                ['calendarId' => 'default', 'include' => false],
                ['calendarId' => 'group-eng', 'detail' => 'details'],
            ],
        ])->assertSetError('invalidProperties', 'Team calendars only share busy time.');

        $this->assertNothingWritten();
    }

    public function test_a_calendar_that_is_not_the_callers_source_is_refused(): void
    {
        $this->seedNamedCalendarFor('bob', 'secret', 'Secret');
        foreach (['secret', 'nope', 'group-ops'] as $foreign) {
            $this->putSettings(['enabled' => true, 'calendars' => [['calendarId' => $foreign, 'include' => false]]])->assertSetError('invalidProperties', 'calendarId is not one of your own personal or Team event calendars.');
        }

        $this->assertNothingWritten();
    }

    public function test_wrong_types_are_invalid_properties(): void
    {
        $bodies = [
            ['enabled' => 'yes'],
            ['calendars' => 'default'],
            ['calendars' => [['include' => false]]],
            ['calendars' => [['calendarId' => 'default', 'include' => 'no']]],
            ['calendars' => [['calendarId' => 'default', 'detail' => 'everything']]],
            ['calendars' => [['calendarId' => 'default', 'color' => '#fff']]],
            ['other' => true],
            ['calendars' => array_fill(0, 201, ['calendarId' => 'default'])],
        ];
        foreach ($bodies as $body) {
            $refused = $this->putSettings($body)->assertSetError('invalidProperties');
            $this->assertSame([array_key_first($body)], $refused->error()['properties'] ?? null);
        }

        $this->assertNothingWritten();
    }

    public function test_settings_route_is_gone_and_the_public_link_stays_above_the_feed_routes(): void
    {
        $uris = array_values(array_unique(array_map(
            static fn ($route): string => $route->uri(),
            Route::getRoutes()->getRoutes(),
        )));
        $publicLink = array_search('api/v1/calendars/availability/public-link', $uris, true);
        $feed = array_search('api/v1/calendars/{calendarId}/feed', $uris, true);

        $this->assertNotContains('api/v1/calendars/availability', $uris);
        $this->assertIsInt($publicLink);
        $this->assertLessThan($feed, $publicLink);
    }

    private function settings(): CalendarJmapResult
    {
        return $this->calendarExtrasAs('carol', $this->token)->setting('AvailabilitySettings');
    }

    /**
     * @param  array<mixed>  $body  the old REST `PUT` body, now the singleton's patch
     */
    private function putSettings(array $body): CalendarJmapResult
    {
        return $this->calendarExtrasAs('carol', $this->token)->updateSetting('AvailabilitySettings', $body);
    }

    private function assertNothingWritten(): void
    {
        $this->assertFalse(app(AvailabilitySettings::class)->isEnabled('carol'));
        $this->assertSame(0, CalendarAvailabilityPref::query()->where('principal_uri', 'principals/carol')->count());
    }

    /**
     * @return array<string, mixed>
     */
    private function row(string $calendarId, string $source, string $name = 'Calendar'): array
    {
        return [
            'calendarId' => $calendarId,
            'name' => $name,
            'source' => $source,
            'include' => true,
            'detail' => 'busy',
        ];
    }
}
