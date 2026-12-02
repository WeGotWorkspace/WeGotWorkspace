<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Dav\SabreServerFactory;
use App\Models\Principal;
use App\Services\Auth\LoginRateLimiter;
use App\Support\WgwSettings;
use Illuminate\Testing\TestResponse;
use Sabre\HTTP\Request as SabreRequest;
use Sabre\HTTP\Response as SabreResponse;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;

/** #2508 chunk B: a DAV client may sign in with an email; the principal stays the username. */
final class EmailLoginDavTest extends WgwDatabaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        $this->app['env'] = 'production';
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);

        $installRoot = sys_get_temp_dir().'/wgw-dav-email-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir.'/files/users', 0775, true);
        mkdir($dataDir.'/files/groups', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir, 'alice');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        $this->setAppSetting(WgwSettings::AUTH_REALM, 'SabreDAV');
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->configureWgwJwtKeys();
        // markInstalled() seeded alice with password "secret".
        Principal::query()->where('uri', 'principals/alice')->update(['email' => 'alice@example.test']);
        unset($_COOKIE['sabre_ui_auth']);
    }

    public function test_principal_is_username(): void
    {
        $body = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';

        foreach (['alice', 'alice@example.test', 'Alice@Example.TEST'] as $identifier) {
            $content = $this->davPrincipalBody($identifier, 'secret', $body);
            $this->assertStringContainsString('principals/alice', $content);
            $this->assertStringNotContainsString('example.test', $content);
        }
    }

    public function test_unknown_email_and_wrong_password_both_answer_401(): void
    {
        $this->dav('alice@example.test', 'wrong')->assertStatus(401);
        $this->dav('ghost@example.test', 'secret')->assertStatus(401);
    }

    public function test_alternating_identifiers_share_one_limit(): void
    {
        $identifiers = ['alice', 'Alice@Example.test'];
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->dav($identifiers[$attempt % 2], 'wrong')->assertStatus(401);
        }

        $this->dav('alice@example.test', 'wrong')->assertStatus(429);
        $this->dav('alice', 'wrong')->assertStatus(429);
    }

    private function davPrincipalBody(string $identifier, string $password, string $body): string
    {
        $auth = 'Basic '.base64_encode($identifier.':'.$password);
        $_SERVER['HTTP_AUTHORIZATION'] = $auth;
        $_SERVER['REMOTE_ADDR'] = '203.0.113.9';
        $this->app->forgetScopedInstances();

        $server = app(SabreServerFactory::class)->create();
        $request = new SabreRequest('PROPFIND', '/', ['Authorization' => $auth, 'Depth' => '0', 'Content-Type' => 'application/xml'], $body);
        $request->setBaseUrl('/');
        $response = new SabreResponse;
        $server->httpRequest = $request;
        $server->httpResponse = $response;
        $server->invokeMethod($request, $response, false);
        $this->assertSame(207, $response->getStatus());

        return (string) $response->getBodyAsString();
    }

    private function dav(string $identifier, string $password): TestResponse
    {
        return $this->call('PROPFIND', '/files', [], [], [], [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($identifier.':'.$password),
            'HTTP_DEPTH' => '0',
            'REMOTE_ADDR' => '203.0.113.9',
        ]);
    }
}
