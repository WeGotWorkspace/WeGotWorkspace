<?php

declare(strict_types=1);

namespace Tests\Architecture;

use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Services\Native\NativeClient;
use App\Services\Native\NativeDevices;
use App\Support\NativeContract;
use App\Support\NativeTrafficBudget;
use App\Support\TrafficBudget;
use Tests\Support\OpenApiContract;
use Tests\TestCase;

/**
 * Every call the native client WeGotDrive makes. A failure here means a change breaks an app
 * people already installed: keep the call, or raise {@see NativeContract::VERSION} and keep
 * the old one working for a version.
 */
final class NativeContractTest extends TestCase
{
    private const OPERATIONS = [
        'GET /native/discovery',
        'POST /native/tokens',
        'POST /native/tokens/revocations',
        'GET /jmap/session',
        'POST /jmap',
        'POST /jmap/upload/{accountId}',
        'GET /jmap/download/{accountId}/{blobId}/{name}',
        'GET /jmap/events/{types}/{closeafter}/{ping}',
    ];

    private const METHODS = [
        'FileNode/get', 'FileNode/set', 'FileNode/query', 'FileNode/changes',
        'BlobAssembly/set', 'BlobAssembly/append', 'BlobAssembly/finish', 'BlobAssembly/get',
        'Quota/get',
    ];

    private const CAPABILITIES = [
        JmapCapabilities::CORE,
        JmapCapabilities::FILENODE,
        JmapCapabilities::QUOTA,
        'https://wegotworkspace.org/jmap/filenode-tree',
        'https://wegotworkspace.org/jmap/filenode-version-check',
        'https://wegotworkspace.org/jmap/filenode-client-modified',
        'https://wegotworkspace.org/jmap/blob-assembly',
        'https://wegotworkspace.org/jmap/native-client',
    ];

    public function test_the_routes_of_the_client_exist(): void
    {
        $this->assertSame([], array_values(array_diff(self::OPERATIONS, OpenApiContract::registeredApiOperations())));
        $this->assertSame([], array_values(array_diff(self::OPERATIONS, OpenApiContract::documentedApiOperations())));
    }

    public function test_the_jmap_methods_of_the_client_exist(): void
    {
        $names = array_map(static fn (string $method): string => $method::name(), JmapMethodDispatcher::METHODS);

        $this->assertSame([], array_values(array_diff(self::METHODS, $names)));
    }

    public function test_the_capabilities_of_the_client_exist(): void
    {
        $urns = array_map(fn (string $provider): string => $this->app->make($provider)->urn(), JmapCapabilitySet::PROVIDERS);

        $this->assertSame([], array_values(array_diff(self::CAPABILITIES, [JmapCapabilities::CORE, ...$urns])));
    }

    public function test_the_sign_in_of_the_client_keeps_its_names(): void
    {
        $this->assertSame('wegotdrive', NativeClient::ID);
        $this->assertSame('org.wegotworkspace.wegotdrive:/oauth/callback', NativeClient::REDIRECT_URI);
        $this->assertSame('/oauth/native/authorize', NativeClient::AUTHORIZE_PATH);
    }

    public function test_the_traffic_numbers_of_the_client_keep_their_names(): void
    {
        $this->assertSame('X-WGW-Native-Device', NativeDevices::HEADER);
        $this->assertSame('X-WGW-Traffic-Budget', TrafficBudget::HEADER);
        $this->assertMatchesRegularExpression(
            '/^native-active=\d+; native-idle=\d+; native-background=\d+; native-jitter=\d+; native-work=\d+$/',
            NativeTrafficBudget::forAddress(1, 1)->header(),
        );
    }

    public function test_one_older_contract_at_most_is_still_served(): void
    {
        $this->assertGreaterThanOrEqual(NativeContract::OLDEST_VERSION, NativeContract::VERSION);
        $this->assertMatchesRegularExpression('/^\d+\.\d+\.\d+$/', NativeContract::MINIMUM_CLIENT_VERSION);
    }
}
