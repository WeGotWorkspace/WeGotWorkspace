<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\Capabilities\JmapCliHints;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The session's vendor capability `https://wegotworkspace.org/jmap/methods`
 * (#3088): every method this session can call, from the dispatcher's own table,
 * plus naming hints per type for the CLI.
 */
final class JmapSessionMethodListTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use GuestTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
    }

    public function test_a_member_session_lists_every_method_of_its_capabilities(): void
    {
        $session = $this->withBearer($this->userBearerToken())->getJson('/api/v1/jmap/session')->assertOk();
        $capabilities = array_keys($session->json('capabilities'));
        $list = $session->json('capabilities')[JmapCliHints::URN];

        $expected = [];
        foreach (JmapMethodDispatcher::METHODS as $class) {
            if (in_array($class::capability(), $capabilities, true)) {
                $expected[$class::name()] = $class::capability();
            }
        }
        ksort($expected);

        $this->assertSame($expected, $list['methods']);
        $this->assertArrayHasKey('CalendarEvent/query', $list['methods']);
        $this->assertSame(JmapCliHints::TYPES, $list['cli']);
    }

    public function test_a_guest_session_lists_no_method_it_cannot_call(): void
    {
        $guest = $this->seedGuest();

        $list = $this->withBearer($this->guestBearerToken($guest))
            ->getJson('/api/v1/jmap/session')
            ->assertOk()
            ->json('capabilities')[JmapCliHints::URN];

        $this->assertNotContains(JmapCapabilities::CONTACTS, array_values($list['methods']));
        $this->assertArrayNotHasKey('ContactCard/query', $list['methods']);
    }

    public function test_every_hint_names_a_type_the_dispatcher_knows(): void
    {
        $types = [];
        foreach (JmapMethodDispatcher::METHODS as $class) {
            $types[explode('/', $class::name())[0]] = true;
        }

        foreach (array_keys(JmapCliHints::TYPES) as $type) {
            $this->assertArrayHasKey($type, $types, "JmapCliHints names {$type}, which no JMAP method uses");
        }
    }
}
