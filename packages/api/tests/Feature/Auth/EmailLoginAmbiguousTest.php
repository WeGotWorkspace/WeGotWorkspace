<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Models\ApiPasswordResetToken;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Identity\UniqueEmailEnforcer;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\Meet\MeetRequestAuth;
use App\Services\Settings\SettingKeys;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk B: an ambiguous email (index off, duplicates present) never signs anyone in. */
final class EmailLoginAmbiguousTest extends WgwDatabaseTestCase
{
    private const MIGRATION = 'database/migrations/wgw/2026_12_01_001040_wgw_unique_principal_email.php';

    protected function setUp(): void
    {
        parent::setUp();
        /** @var Migration $migration */
        $migration = require base_path(self::MIGRATION);
        $migration->down();
        $this->configureWgwJwtKeys();
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->setAppSetting('auth_realm', 'SabreDAV');
        $this->seedWgwUser('alice', email: 'shared@example.test');
        $this->seedWgwUser('bob', email: 'shared@example.test');
        Mail::fake();
    }

    protected function tearDown(): void
    {
        if (! Schema::connection('wgw')->hasIndex('principals', 'uniq_principals_email')) {
            app(UniqueEmailEnforcer::class)->enforce();
        }
        parent::tearDown();
    }

    public function test_resolver_returns_null_for_an_ambiguous_email_but_not_for_usernames(): void
    {
        $resolver = app(LoginIdentifierResolver::class);

        $this->assertNull($resolver->resolveUsername('shared@example.test'));
        $this->assertSame('alice', $resolver->resolveUsername('alice'));
        $this->assertSame('bob', $resolver->resolveUsername('bob'));
    }

    public function test_ambiguous_email_is_rejected(): void
    {
        $this->postJson('/api/v1/auth/token', ['username' => 'shared@example.test', 'password' => 'secret'])
            ->assertStatus(401)
            ->assertJsonPath('error', 'Invalid credentials.');
        $this->assertNull($this->meet('shared@example.test', 'secret'));
    }

    public function test_recovery_for_an_ambiguous_email_creates_no_token(): void
    {
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
        ]);
        $this->postJson('/api/v1/auth/password-resets', ['identifier' => 'shared@example.test'])
            ->assertOk()
            ->assertJson(['ok' => true]);

        $this->assertSame(0, ApiPasswordResetToken::query()->count());
    }

    private function meet(string $identifier, string $password): ?string
    {
        return app(MeetRequestAuth::class)->tryAuthenticatedUsername(
            Request::create('/api/v1/rooms/x/configuration', 'GET', server: [
                'REMOTE_ADDR' => '203.0.113.9',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($identifier.':'.$password),
            ]),
            'SabreDAV',
        );
    }
}
