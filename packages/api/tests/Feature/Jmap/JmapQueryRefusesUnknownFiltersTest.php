<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Support\WgwSettings;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * A filter condition a server does not support must be refused with
 * `unsupportedFilter` (RFC 8620 §5.5), not ignored: an ignored condition turns
 * "events next week" into "every event" without a word (#3086).
 *
 * Every `<Type>/query` the dispatcher can run is covered, so a new one is too.
 */
final class JmapQueryRefusesUnknownFiltersTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->setAppSetting(WgwSettings::CONTACTS_ENABLED, true);
    }

    /**
     * @return iterable<string, array{class-string}>
     */
    public static function queryMethods(): iterable
    {
        foreach (JmapMethodDispatcher::METHODS as $class) {
            if (str_ends_with($class::name(), '/query')) {
                yield $class::name() => [$class];
            }
        }
    }

    /**
     * @param  class-string  $class
     */
    #[DataProvider('queryMethods')]
    public function test_an_unknown_filter_condition_is_refused(string $class): void
    {
        $using = array_values(array_unique([JmapCapabilities::CORE, JmapCapabilities::FILENODE, $class::capability()]));
        if ($class::capability() === JmapCapabilities::ADMIN) {
            // Admin-only types (urn:wgw:jmap:admin): a member is refused before any filter is read.
            $this->grantAdminRole('bob');
        }

        // The admin types are in an org admin's Session only (#3232).
        $admin = $class::capability() === JmapCapabilities::ADMIN;
        $response = $this->withBearer($admin ? $this->adminBearerToken() : $this->userBearerToken())->postJson('/api/v1/jmap', [
            'using' => $using,
            'methodCalls' => [[
                $class::name(),
                ['accountId' => $admin ? 'alice' : 'bob', 'filter' => ['noSuchCondition' => 'x']],
                'q',
            ]],
        ])->assertOk();

        $this->assertSame(
            ['error', 'unsupportedFilter'],
            [$response->json('methodResponses.0.0'), $response->json('methodResponses.0.1.type')],
            $class::name().' answered '.json_encode($response->json('methodResponses.0')),
        );
    }
}
