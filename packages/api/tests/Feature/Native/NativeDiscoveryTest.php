<?php

declare(strict_types=1);

namespace Tests\Feature\Native;

use App\Services\Jmap\JmapCapabilities;
use App\Support\NativeContract;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** The public document a native client reads before sign-in, and the contract version in its JMAP Session. */
final class NativeDiscoveryTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_anyone_can_read_the_document(): void
    {
        $response = $this->getJson('/api/v1/native/discovery')->assertOk();

        $response->assertJson([
            'product' => 'wegotworkspace',
            'name' => 'localhost',
            'contractVersion' => NativeContract::VERSION,
            'oldestContractVersion' => NativeContract::OLDEST_VERSION,
            'minimumClientVersion' => NativeContract::MINIMUM_CLIENT_VERSION,
        ]);
        $this->assertStringEndsWith('/api/v1/jmap/session', (string) $response->json('jmapSessionEndpoint'));
        $this->assertStringStartsWith('http', (string) $response->json('jmapSessionEndpoint'));
        $this->assertNull($response->headers->get('Access-Control-Allow-Origin'));
    }

    public function test_the_session_carries_the_same_versions(): void
    {
        $session = $this->withBearer($this->issueBearerToken())->getJson('/api/v1/jmap/session')->assertOk()->json();

        $this->assertSame(NativeContract::versions(), $session['capabilities'][JmapCapabilities::NATIVE_CLIENT]);
    }
}
