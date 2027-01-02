<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Federation\Provider\ManualClients;
use App\Services\Federation\Provider\ProviderSettings;
use App\Services\Jmap\Push\JmapPushStateResolver;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FederationHostFixtures;
use Tests\Support\InteractsWithAdminJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The push types of the admin federation types (#3232): served to an org admin only (alice),
 * never to a member (bob). The state is the one `Foo/get` hands out, opaque, the same for every
 * admin, and every write moves it, whichever path made it.
 */
final class JmapPushAdminFederationStateTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use FederationHostFixtures;
    use InteractsWithAdminJmap;

    private const TYPES = ['FederationProvider', 'FederationPartner', 'FederationIdentity', 'FederationInvitation', 'FederationClient'];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->setUpFederationHost();
        Cache::flush();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_only_an_admin_is_served_the_admin_types(): void
    {
        $resolver = app(JmapPushStateResolver::class);
        $this->assertSame(self::TYPES, array_values(array_intersect($resolver->enabledTypes(null, 'alice'), self::TYPES)));
        $this->assertSame([], array_values(array_intersect($resolver->enabledTypes(null, 'bob'), self::TYPES)));
        $this->assertSame([], $resolver->enabledTypes(['FederationPartner'], 'bob'));
    }

    public function test_the_pushed_state_is_the_get_state_and_stable(): void
    {
        $token = $this->adminBearerToken();
        $states = $this->states();
        $this->assertSame($states, $this->states());
        foreach (self::TYPES as $type) {
            $this->assertSame($this->adminCall($token, $type.'/get', ['ids' => []])['state'], $states[$type], $type);
            $this->assertMatchesRegularExpression('/^[0-9a-f]{16}$/', $states[$type], $type);
        }
    }

    public function test_each_write_moves_its_own_type_only(): void
    {
        $partner = null;
        $writes = [
            'FederationProvider' => fn () => app(ProviderSettings::class)->setEnabled(true),
            'FederationPartner' => function () use (&$partner): void {
                $partner = $this->approvedPartner();
            },
            'FederationInvitation' => function () use (&$partner): void {
                $this->adminCreate($this->adminBearerToken(), 'FederationInvitation', ['partnerId' => (string) $partner?->id, 'homeUsername' => 'bert']);
            },
            'FederationIdentity' => function () use (&$partner): void {
                $this->assertNotNull($partner);
                $this->federatedPerson($partner);
            },
            'FederationClient' => fn () => app(ManualClients::class)->create(['name' => 'Cloud', 'redirect_uris' => ['https://cloud.example/cb']]),
        ];
        foreach ($writes as $type => $write) {
            $before = $this->states();
            $write();
            $after = $this->states();
            $this->assertNotSame($before[$type], $after[$type], $type.' did not move');
            foreach (['FederationProvider', 'FederationClient'] as $other) {
                if ($other !== $type) {
                    $this->assertSame($before[$other], $after[$other], $type.' moved '.$other);
                }
            }
        }
        foreach ($this->states() as $type => $state) {
            $this->assertDoesNotMatchRegularExpression('/alice|anna|bert|home\.example|cloud/i', $state, $type);
        }
    }

    /** @return array<string, string> */
    private function states(): array
    {
        $resolver = app(JmapPushStateResolver::class);
        $states = $resolver->resolve('alice', $resolver->enabledTypes(self::TYPES, 'alice'))['states'];

        return array_map(static fn (array $row): string => $row['state'], $states);
    }
}
