<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Models\CalendarWorkingHours;
use App\Services\Calendars\Availability\AvailabilitySettings;
use App\Services\Calendars\Availability\TeamAvailabilityPushState;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Tests\Support\AvailabilityTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2933: `GET|PUT /api/v1/calendars/working-hours` and what teammates see of
 * it on `TeamMember/get`.
 */
final class WorkingHoursTest extends WgwDatabaseTestCase
{
    use AvailabilityTestFixtures;

    /** @var array<string, string> */
    private array $tokens = [];

    private const WEEKDAYS = [
        ['day' => 1, 'start' => '09:00', 'end' => '17:00'],
        ['day' => 2, 'start' => '09:00', 'end' => '17:00'],
        ['day' => 3, 'start' => '09:00', 'end' => '17:00'],
        ['day' => 4, 'start' => '09:00', 'end' => '17:00'],
        ['day' => 5, 'start' => '09:00', 'end' => '17:00'],
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAvailabilityFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAvailabilityFixtures();
        parent::tearDown();
    }

    public function test_defaults_for_someone_who_never_saved(): void
    {
        $this->withBearer($this->token('bob'))->getJson('/api/v1/calendars/working-hours')
            ->assertOk()
            ->assertExactJson(['enabled' => false, 'timeZone' => null, 'days' => self::WEEKDAYS]);
    }

    public function test_round_trip_sorts_days_and_keeps_them_while_off(): void
    {
        $days = [
            ['day' => 3, 'start' => '10:00', 'end' => '14:30'],
            ['day' => 1, 'start' => '08:00', 'end' => '24:00'],
        ];
        $this->putHours('bob', ['enabled' => true, 'timeZone' => 'Europe/Amsterdam', 'days' => $days])
            ->assertOk()
            ->assertExactJson(['enabled' => true, 'timeZone' => 'Europe/Amsterdam', 'days' => [$days[1], $days[0]]]);

        $this->putHours('bob', ['enabled' => false])->assertOk()->assertJsonPath('timeZone', 'Europe/Amsterdam');
        $this->withBearer($this->token('bob'))->getJson('/api/v1/calendars/working-hours')
            ->assertOk()
            ->assertExactJson(['enabled' => false, 'timeZone' => 'Europe/Amsterdam', 'days' => [$days[1], $days[0]]]);
    }

    public function test_people_have_their_own_working_hours(): void
    {
        $this->putHours('bob', ['enabled' => true, 'timeZone' => 'Europe/Amsterdam', 'days' => [self::WEEKDAYS[0]]])->assertOk();
        $this->putHours('carol', ['enabled' => true, 'timeZone' => 'UTC'])->assertOk();

        $this->withBearer($this->token('bob'))->getJson('/api/v1/calendars/working-hours')
            ->assertOk()
            ->assertExactJson(['enabled' => true, 'timeZone' => 'Europe/Amsterdam', 'days' => [self::WEEKDAYS[0]]]);
        $this->withBearer($this->token('carol'))->getJson('/api/v1/calendars/working-hours')
            ->assertOk()
            ->assertExactJson(['enabled' => true, 'timeZone' => 'UTC', 'days' => self::WEEKDAYS]);
    }

    public function test_wrong_types_are_400_and_nothing_is_written(): void
    {
        foreach ([
            ['enabled' => 'yes'],
            ['color' => 'red'],
            ['timeZone' => 12],
            ['days' => 'mon'],
            ['days' => [['day' => 8, 'start' => '09:00', 'end' => '17:00']]],
            ['days' => [['day' => 1, 'start' => '9:00', 'end' => '17:00']]],
            ['days' => [['day' => 1, 'start' => '09:00', 'end' => '24:30']]],
            ['days' => [['day' => 1, 'start' => '09:00']]],
        ] as $body) {
            $this->putHours('bob', $body)->assertStatus(400);
        }
        $this->assertSame(0, CalendarWorkingHours::query()->count());
    }

    public function test_invalid_values_are_422_and_nothing_is_written(): void
    {
        foreach ([
            ['timeZone' => 'Mars/Olympus'],
            ['days' => [['day' => 1, 'start' => '17:00', 'end' => '09:00']]],
            ['days' => [['day' => 1, 'start' => '09:00', 'end' => '09:00']]],
            ['days' => [['day' => 1, 'start' => '09:00', 'end' => '12:00'], ['day' => 1, 'start' => '13:00', 'end' => '17:00']]],
            ['enabled' => true],
            ['enabled' => true, 'timeZone' => null],
        ] as $body) {
            $this->putHours('bob', $body)->assertStatus(422);
        }
        $this->assertSame(0, CalendarWorkingHours::query()->count());
    }

    public function test_teammates_see_working_hours_and_a_save_moves_version_state_and_push(): void
    {
        $push = app(TeamAvailabilityPushState::class);
        $before = $this->teamMember('carol', 'bob');
        $pushBefore = $push->stateFor('carol');
        $this->assertNull($before['member']['workingHours']);

        $this->putHours('bob', ['enabled' => true, 'timeZone' => 'Europe/Amsterdam'])->assertOk();

        $after = $this->teamMember('carol', 'bob');
        $this->assertSame(['timeZone' => 'Europe/Amsterdam', 'days' => self::WEEKDAYS], $after['member']['workingHours']);
        $this->assertNotSame($before['member']['version'], $after['member']['version']);
        $this->assertNotSame($before['state'], $after['state']);
        $this->assertNotSame($pushBefore, $push->stateFor('carol'));

        $this->putHours('bob', ['enabled' => false])->assertOk();
        $this->assertNull($this->teamMember('carol', 'bob')['member']['workingHours']);
    }

    public function test_working_hours_alone_share_nothing_while_the_switch_is_off(): void
    {
        app(AvailabilitySettings::class)->setEnabled('bob', false);
        $this->putHours('bob', ['enabled' => true, 'timeZone' => 'UTC'])->assertOk();

        $get = $this->jmapCall('carol', 'TeamMember/get', ['ids' => ['bob']]);
        $this->assertSame([], $get['list']);
        $this->assertSame(['bob'], $get['notFound']);
    }

    /**
     * @return array{state: string, member: array<string, mixed>}
     */
    private function teamMember(string $viewer, string $id): array
    {
        $get = $this->jmapCall($viewer, 'TeamMember/get', ['ids' => [$id]]);
        $this->assertCount(1, $get['list']);

        return ['state' => $get['state'], 'member' => $get['list'][0]];
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmapCall(string $username, string $method, array $args): array
    {
        $response = $this->withBearer($this->token($username))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::AVAILABILITY],
            'methodCalls' => [[$method, ['accountId' => $username, ...$args], 'c0']],
        ])->assertOk()->json('methodResponses.0');
        $this->assertSame($method, $response[0], json_encode($response) ?: '');

        return $response[1];
    }

    /** @param array<string, mixed> $body */
    private function putHours(string $username, array $body): TestResponse
    {
        return $this->withBearer($this->token($username))->putJson('/api/v1/calendars/working-hours', $body);
    }

    private function token(string $username): string
    {
        return $this->tokens[$username] ??= $this->issueBearerTokenFor($username);
    }
}
