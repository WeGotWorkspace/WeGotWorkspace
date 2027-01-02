<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Models\CalendarAvailabilityLink;
use App\Models\CalendarAvailabilityOwner;
use App\Models\CalendarInstance;
use App\Models\Principal;
use App\Models\User;
use App\Services\Calendars\Availability\AvailabilitySettings;
use Illuminate\Support\Facades\RateLimiter;
use Sabre\VObject\Reader;
use Tests\Support\AvailabilityTestFixtures;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2405: the owner's public availability link and the feed behind it. The
 * owner is carol. Since the 2026-12-12 revision the link needs her sharing
 * switch, so setUp turns it on.
 */
final class AvailabilityPublicLinkTest extends WgwDatabaseTestCase
{
    use AvailabilityTestFixtures;
    use CalendarExtrasOverJmap;

    private const LINK = '/api/v1/calendars/availability/public-link';

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAvailabilityFixtures();
        $this->token = $this->issueBearerTokenFor('carol');
        app(AvailabilitySettings::class)->setEnabled('carol', true);
        RateLimiter::clear('availability-feed-ip:127.0.0.1');
        RateLimiter::clear('availability-feed-miss:127.0.0.1');
    }

    protected function tearDown(): void
    {
        $this->tearDownAvailabilityFixtures();
        parent::tearDown();
    }

    public function test_the_link_is_off_until_turned_on(): void
    {
        $this->assertSame(['enabled' => false], $this->withBearer($this->token)->getJson(self::LINK)->assertOk()->json());
        $this->assertSame(0, CalendarAvailabilityLink::query()->count());
    }

    public function test_turning_on_twice_returns_the_same_link(): void
    {
        $first = $this->withBearer($this->token)->postJson(self::LINK)->assertCreated()->json();
        $second = $this->withBearer($this->token)->postJson(self::LINK)->assertOk()->json();
        $shown = $this->withBearer($this->token)->getJson(self::LINK)->assertOk()->json();

        $this->assertSame($first, $second);
        $this->assertSame($first, $shown);
        $this->assertTrue($first['enabled']);
        $this->assertMatchesRegularExpression('#^https?://.+/api/v1/calendars/availability/feeds/[a-z0-9]{48}$#', $first['httpsUrl']);
        $this->assertMatchesRegularExpression('#^webcal://.+/api/v1/calendars/availability/feeds/[a-z0-9]{48}$#', $first['webcalUrl']);
    }

    public function test_the_token_is_stored_hashed_and_encrypted(): void
    {
        $url = $this->withBearer($this->token)->postJson(self::LINK)->json('httpsUrl');
        $raw = basename($url);
        $row = CalendarAvailabilityLink::query()->firstOrFail();

        $this->assertSame(hash('sha256', $raw), $row->token_hash);
        $stored = (string) CalendarAvailabilityLink::query()->toBase()->value('token_cipher');
        $this->assertStringNotContainsString($raw, $stored);
        $this->assertSame($raw, $row->token_cipher);
    }

    public function test_the_link_needs_a_signed_in_user(): void
    {
        $this->getJson(self::LINK)->assertUnauthorized();
        $this->postJson(self::LINK)->assertUnauthorized();
        $this->putJson(self::LINK)->assertUnauthorized();
        $this->patchJson(self::LINK, ['followDetails' => true])->assertUnauthorized();
        $this->deleteJson(self::LINK)->assertUnauthorized();
    }

    public function test_people_have_their_own_link(): void
    {
        $this->withBearer($this->token)->postJson(self::LINK)->assertCreated();
        $bob = $this->issueBearerTokenFor('bob');

        $this->assertSame(['enabled' => false], $this->withBearer($bob)->getJson(self::LINK)->json());
    }

    public function test_the_feed_shows_merged_busy_blocks_for_the_next_weeks(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'a', $day + 36000, $day + 39600);
        $this->seedBusy('carol', 'b', $day + 38000, $day + 43200);
        $this->seedBusy('carol', 'c', $day + 43200, $day + 46800);
        $this->seedBusy('carol', 'd', $day + 4 * 86400 + 32400, $day + 4 * 86400 + 36000);
        $feed = $this->feed($this->publicUrl());

        $this->assertSame([
            [gmdate('Ymd\THis\Z', $day + 36000), gmdate('Ymd\THis\Z', $day + 46800)],
            [gmdate('Ymd\THis\Z', $day + 4 * 86400 + 32400), gmdate('Ymd\THis\Z', $day + 4 * 86400 + 36000)],
        ], $feed);
    }

    public function test_free_cancelled_and_do_not_add_never_show(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'busy', $day + 36000, $day + 39600);
        $this->seedBusy('carol', 'free', $day + 50000, $day + 53000, ['TRANSP:TRANSPARENT']);
        $this->seedBusy('carol', 'cancelled', $day + 60000, $day + 63000, ['STATUS:CANCELLED']);
        $this->seedNamedCalendarFor('carol', 'work', 'Work');
        $this->seedBusy('carol', 'excluded', $day + 70000, $day + 73000, [], 'work');
        app(AvailabilitySettings::class)->setPref('carol', $this->calendarIdOf('work'), false, null);

        $this->assertSame(
            [[gmdate('Ymd\THis\Z', $day + 36000), gmdate('Ymd\THis\Z', $day + 39600)]],
            $this->feed($this->publicUrl()),
        );
    }

    public function test_the_link_cannot_be_turned_on_without_sharing(): void
    {
        app(AvailabilitySettings::class)->setEnabled('carol', false);

        $this->withBearer($this->token)->postJson(self::LINK)->assertStatus(409);
        $this->assertSame(0, CalendarAvailabilityLink::query()->count());
    }

    public function test_turning_sharing_off_ends_the_link_and_turning_it_on_does_not_bring_it_back(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'a', $day + 36000, $day + 39600);
        $url = $this->publicUrl();
        $this->assertCount(1, $this->feed($url));

        $this->calendarExtrasAs('carol', $this->token)->updateSetting('AvailabilitySettings', ['enabled' => false])->assertSucceeded();
        $this->get($url)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($this->token)->getJson(self::LINK)->json());

        $this->calendarExtrasAs('carol', $this->token)->updateSetting('AvailabilitySettings', ['enabled' => true])->assertSucceeded();
        $this->get($url)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($this->token)->getJson(self::LINK)->json());
    }

    public function test_the_feed_is_not_found_while_sharing_is_off_even_with_a_link_row(): void
    {
        $url = $this->publicUrl();
        // A row left behind (written before the switch rule): the feed still checks the switch.
        CalendarAvailabilityOwner::query()->where('principal_uri', 'principals/carol')->update(['enabled' => false]);

        $this->get($url)->assertNotFound();
    }

    public function test_the_migration_deletes_links_of_owners_who_are_not_sharing(): void
    {
        $url = $this->publicUrl();
        $row = CalendarAvailabilityLink::query()->where('principal_uri', 'principals/carol')->firstOrFail()->getAttributes();

        $migration = require database_path('migrations/wgw/2026_12_12_001080_wgw_calendar_availability_links_follow_details.php');
        $migration->up();
        $migration->up();
        $this->assertSame(1, CalendarAvailabilityLink::query()->count());
        $this->get($url)->assertOk();

        // Cleared without setEnabled, so the link row stays behind.
        CalendarAvailabilityOwner::query()->where('principal_uri', 'principals/carol')->update(['enabled' => false]);
        $migration->up();
        $migration->up();
        $this->assertSame(0, CalendarAvailabilityLink::query()->count());

        $this->calendarExtrasAs('carol', $this->token)->updateSetting('AvailabilitySettings', ['enabled' => true])->assertSucceeded();
        $this->get($url)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($this->token)->getJson(self::LINK)->json());

        // No owner row at all.
        CalendarAvailabilityLink::query()->insert($row);
        CalendarAvailabilityOwner::query()->delete();
        $migration->up();
        $this->assertSame(0, CalendarAvailabilityLink::query()->count());
    }

    public function test_a_new_link_is_busy_only(): void
    {
        $this->publicUrl();

        $this->assertFalse($this->withBearer($this->token)->getJson(self::LINK)->json('followDetails'));
    }

    public function test_busy_only_can_be_turned_off_and_back_on(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'a', $day + 36000, $day + 39600, ['SUMMARY:Board meeting', 'LOCATION:Room 4']);
        app(AvailabilitySettings::class)->setPref('carol', $this->calendarIdOf('default'), true, AvailabilitySettings::DETAIL_DETAILS);
        $url = $this->publicUrl();

        $link = $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => true])->assertOk()->json();
        $this->assertTrue($link['followDetails']);
        $this->assertSame($url, $link['httpsUrl']);
        $body = (string) $this->get($url)->assertOk()->getContent();
        $this->assertStringContainsString('SUMMARY:Board meeting', $body);
        $this->assertStringContainsString('LOCATION:Room 4', $body);

        $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => false])->assertOk();
        $body = (string) $this->get($url)->assertOk()->getContent();
        $this->assertStringNotContainsString('Board', $body);
        $this->assertStringNotContainsString('Room 4', $body);
    }

    public function test_following_details_keeps_time_only_calendars_and_private_events_busy(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'shown', $day + 36000, $day + 39600, ['SUMMARY:Board meeting']);
        $this->seedBusy('carol', 'private', $day + 50000, $day + 53000, ['SUMMARY:Doctor', 'CLASS:PRIVATE']);
        $this->seedNamedCalendarFor('carol', 'work', 'Work');
        $this->seedBusy('carol', 'timeonly', $day + 60000, $day + 63000, ['SUMMARY:Payroll review'], 'work');
        app(AvailabilitySettings::class)->setPref('carol', $this->calendarIdOf('default'), true, AvailabilitySettings::DETAIL_DETAILS);
        $url = $this->publicUrl();
        $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => true])->assertOk();

        $summaries = [];
        foreach (Reader::read((string) $this->get($url)->assertOk()->getContent())->select('VEVENT') as $event) {
            $summaries[] = (string) $event->SUMMARY;
        }
        sort($summaries);

        $this->assertSame(['Board meeting', 'Busy', 'Busy'], $summaries);
    }

    public function test_an_unknown_class_stays_busy_and_a_missing_class_shows_its_title(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'unknown', $day + 50000, $day + 53000, ['SUMMARY:Secret plan', 'LOCATION:Vault', 'CLASS:PRIVATEEVENT']);
        $this->seedBusy('carol', 'plain', $day + 36000, $day + 39600, ['SUMMARY:Board meeting']);
        app(AvailabilitySettings::class)->setPref('carol', $this->calendarIdOf('default'), true, AvailabilitySettings::DETAIL_DETAILS);
        $url = $this->publicUrl();
        $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => true])->assertOk();

        $body = (string) $this->get($url)->assertOk()->getContent();
        $summaries = [];
        foreach (Reader::read($body)->select('VEVENT') as $event) {
            $summaries[] = (string) $event->SUMMARY;
        }
        sort($summaries);

        $this->assertSame(['Board meeting', 'Busy'], $summaries);
        $this->assertStringNotContainsString('Secret plan', $body);
        $this->assertStringNotContainsString('Vault', $body);
    }

    public function test_follow_details_needs_a_link_and_a_boolean(): void
    {
        $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => true])->assertStatus(409);
        $this->publicUrl();
        $this->withBearer($this->token)->patchJson(self::LINK, ['followDetails' => 'yes'])->assertStatus(422);
        $this->withBearer($this->token)->patchJson(self::LINK, [])->assertStatus(422);
    }

    public function test_titles_and_locations_stay_hidden_even_with_details_chosen(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'a', $day + 36000, $day + 39600, ['SUMMARY:Board meeting', 'LOCATION:Room 4']);
        app(AvailabilitySettings::class)->setPref('carol', $this->calendarIdOf('default'), true, AvailabilitySettings::DETAIL_DETAILS);

        $body = $this->get($this->publicUrl())->assertOk()->getContent();

        $this->assertStringNotContainsString('Board', (string) $body);
        $this->assertStringNotContainsString('Room 4', (string) $body);
    }

    public function test_regenerate_ends_old_url(): void
    {
        $old = $this->publicUrl();
        $new = $this->withBearer($this->token)->putJson(self::LINK)->assertOk()->json('httpsUrl');

        $this->assertNotSame($old, $new);
        $this->get($old)->assertNotFound();
        $this->get($new)->assertOk();
        $this->assertSame($new, $this->withBearer($this->token)->getJson(self::LINK)->json('httpsUrl'));
        $this->assertSame(1, CalendarAvailabilityLink::query()->count());
    }

    public function test_regenerate_while_off_is_a_conflict(): void
    {
        $this->withBearer($this->token)->putJson(self::LINK)->assertStatus(409);
        $this->assertSame(0, CalendarAvailabilityLink::query()->count());
    }

    public function test_turning_off_ends_the_url_and_is_idempotent(): void
    {
        $url = $this->publicUrl();
        $this->withBearer($this->token)->deleteJson(self::LINK)->assertNoContent();
        $this->withBearer($this->token)->deleteJson(self::LINK)->assertNoContent();

        $this->get($url)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($this->token)->getJson(self::LINK)->json());
        $again = $this->withBearer($this->token)->postJson(self::LINK)->assertCreated()->json('httpsUrl');
        $this->assertNotSame($url, $again);
        $this->get($url)->assertNotFound();
    }

    public function test_every_refusal_looks_the_same(): void
    {
        $revoked = $this->publicUrl();
        $this->withBearer($this->token)->deleteJson(self::LINK)->assertNoContent();
        app(AvailabilitySettings::class)->setEnabled('bob', true);
        $disabledUrl = $this->withBearer($this->issueBearerTokenFor('bob'))->postJson(self::LINK)->json('httpsUrl');
        User::query()->where('username', 'bob')->update(['enabled' => false]);

        $bodies = [];
        foreach ([$revoked, $disabledUrl, str_replace(basename($revoked), str_repeat('a', 48), $revoked), $revoked.'x.ics'] as $url) {
            $response = $this->get($url)->assertNotFound();
            $bodies[] = $response->getContent();
        }
        $this->assertCount(1, array_unique($bodies));
    }

    public function test_the_dot_ics_suffix_is_accepted(): void
    {
        $this->get($this->publicUrl().'.ics')->assertOk();
    }

    public function test_etag_answers_not_modified_and_the_response_is_not_cached(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'a', $day + 36000, $day + 39600);
        $url = $this->publicUrl();

        $first = $this->get($url)->assertOk();
        $etag = (string) $first->headers->get('ETag');
        $this->assertNotSame('', $etag);
        $this->assertStringContainsString('no-cache', (string) $first->headers->get('Cache-Control'));
        $this->assertSame('noindex', $first->headers->get('X-Robots-Tag'));
        $this->assertStringStartsWith('text/calendar', (string) $first->headers->get('Content-Type'));
        $this->assertStringContainsString('availability.ics', (string) $first->headers->get('Content-Disposition'));
        $this->withHeaders(['If-None-Match' => $etag])->get($url)->assertStatus(304);

        $this->seedBusy('carol', 'b', $day + 50000, $day + 53000);
        $this->withHeaders(['If-None-Match' => $etag])->get($url)->assertOk();
    }

    public function test_the_calendar_name_is_the_owners_display_name_and_availability(): void
    {
        Principal::forUsername('carol')->update(['displayname' => 'Carol Example']);
        $body = $this->get($this->publicUrl())->assertOk()->getContent();

        $this->assertStringContainsString("X-WR-CALNAME:Carol Example's Availability", $body);
        $this->assertStringContainsString("NAME:Carol Example's Availability", $body);
    }

    public function test_the_calendar_name_is_plain_availability_without_a_display_name(): void
    {
        Principal::forUsername('carol')->update(['displayname' => '']);
        $body = $this->get($this->publicUrl())->assertOk()->getContent();

        $this->assertStringContainsString('X-WR-CALNAME:Availability', $body);
    }

    public function test_an_incomplete_week_fails_instead_of_showing_free_time(): void
    {
        $day = self::monday() + 86400;
        $this->seedBusy('carol', 'huge', $day + 36000, $day + 39600, ['DESCRIPTION:'.str_repeat('y', 600_000)]);

        $this->get($this->publicUrl())->assertStatus(503)->assertHeader('Retry-After');
    }

    public function test_guessing_tokens_is_limited_per_address_before_any_work(): void
    {
        for ($i = 0; $i < 30; $i++) {
            $this->get('/api/v1/calendars/availability/feeds/'.str_repeat('b', 47).($i % 10))->assertNotFound();
        }
        $url = $this->publicUrl();

        $response = $this->get($url)->assertStatus(429);
        $this->assertGreaterThan(0, (int) $response->headers->get('Retry-After'));
        $this->assertSame('rate_limited', $response->json('code'));
    }

    public function test_a_calendar_without_busy_time_is_a_valid_empty_feed(): void
    {
        $this->assertSame([], $this->feed($this->publicUrl()));
    }

    public function test_the_calendar_app_routes_do_not_swallow_the_link_path(): void
    {
        $this->withBearer($this->token)->getJson('/api/v1/calendars/availability/feed')->assertStatus(404);
        $this->withBearer($this->token)->getJson(self::LINK)->assertOk();
    }

    /** Monday 00:00 UTC of the current week. */
    private static function monday(): int
    {
        $now = time();

        return gmmktime(0, 0, 0, (int) gmdate('n', $now), (int) gmdate('j', $now) - ((int) gmdate('N', $now) - 1), (int) gmdate('Y', $now));
    }

    private function publicUrl(): string
    {
        $url = $this->withBearer($this->token)->postJson(self::LINK)->json('httpsUrl');
        $this->assertIsString($url);

        return $url;
    }

    /**
     * @return list<array{0: string, 1: string}> DTSTART and DTEND of every VEVENT
     */
    private function feed(string $url): array
    {
        $body = (string) $this->get($url)->assertOk()->getContent();
        $calendar = Reader::read($body);
        $blocks = [];
        foreach ($calendar->select('VEVENT') as $event) {
            $blocks[] = [(string) $event->DTSTART, (string) $event->DTEND];
        }

        return $blocks;
    }

    /**
     * @param  list<string>  $lines
     */
    private function seedBusy(string $owner, string $uid, int $start, int $end, array $lines = [], string $calendar = 'default'): void
    {
        $this->seedEventViaPdo(
            $owner,
            "{$uid}.ics",
            $this->eventIcs($uid, ':'.gmdate('Ymd\THis\Z', $start), ':'.gmdate('Ymd\THis\Z', $end), $lines),
            $calendar,
        );
    }

    private function calendarIdOf(string $uri): int
    {
        return (int) CalendarInstance::query()->where('principaluri', 'principals/carol')->where('uri', $uri)->value('calendarid');
    }
}
