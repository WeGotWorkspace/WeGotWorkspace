<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Models\McpAuditEvent;
use App\Services\Mcp\ConsentIntent;
use App\Services\Mcp\McpAuditLogger;
use App\Services\Mcp\McpOAuthSubscriber;
use App\Services\Mcp\McpScopes;
use Laravel\Passport\Bridge\Client as BridgeClient;
use Laravel\Passport\Bridge\Scope;
use Laravel\Passport\Bridge\User as BridgeUser;
use Laravel\Passport\Events\AccessTokenCreated;
use Laravel\Passport\Events\RefreshTokenCreated;
use Laravel\Passport\Passport;
use League\OAuth2\Server\RequestTypes\AuthorizationRequest;
use Tests\Support\ConfiguresMcp;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class McpConsentAndGrantsTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use SettingsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpSettingsFixtures();
        $this->enableMcp();
    }

    protected function tearDown(): void
    {
        $this->tearDownSettingsFixtures();
        parent::tearDown();
    }

    public function test_consent_login_without_intent_is_forbidden(): void
    {
        $this->post('/oauth/session', [
            'username' => 'bob',
            'password' => 'secret',
        ])->assertForbidden();
    }

    public function test_consent_login_with_forged_origin_is_forbidden(): void
    {
        $intent = app(ConsentIntent::class)->issue('_login', 'session');
        $this->withHeaders(['Origin' => 'https://evil.example'])
            ->post('/oauth/session', [
                'username' => 'bob',
                'password' => 'secret',
                'intent' => $intent,
            ])
            ->assertForbidden();
    }

    public function test_consent_login_with_valid_intent_signs_in(): void
    {
        $intent = app(ConsentIntent::class)->issue('_login', 'session');
        $this->post('/oauth/session', [
            'username' => 'bob',
            'password' => 'secret',
            'intent' => $intent,
        ])->assertRedirect();
        $this->assertAuthenticatedAs($this->mcpUser('bob'), 'web');
    }

    public function test_authorize_approve_without_intent_is_forbidden(): void
    {
        $user = $this->mcpUser('bob');
        $this->actingAs($user, 'web');
        $this->post('/oauth/authorize', [
            'client_id' => 'not-a-client',
            'auth_token' => 'nope',
        ])->assertForbidden();
    }

    public function test_list_grants_omits_expired_access_token_without_refresh(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient('Claude', 'https://claude.ai');
        $accessId = $this->issueMcpGrant($user, $client, [McpScopes::DRIVE]);
        Passport::token()->newQuery()->whereKey($accessId)->update([
            'expires_at' => now()->subHour(),
        ]);

        $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/settings/mcp-grants')
            ->assertOk()
            ->assertJsonPath('list', [])->assertJsonMissingPath('grants');
    }

    public function test_list_grants_includes_expired_access_token_with_valid_refresh(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient('Claude', 'https://claude.ai');
        $accessId = $this->issueMcpGrant($user, $client, [McpScopes::DRIVE, McpScopes::OFFLINE_ACCESS]);
        Passport::token()->newQuery()->whereKey($accessId)->update([
            'expires_at' => now()->subHour(),
        ]);
        Passport::refreshToken()->newQuery()->create([
            'id' => bin2hex(random_bytes(40)),
            'access_token_id' => $accessId,
            'revoked' => false,
            'expires_at' => now()->addDays(30),
        ]);

        $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/settings/mcp-grants')
            ->assertOk()
            ->assertJsonPath('list.0.clientOrigin', 'https://claude.ai')
            ->assertJsonPath('list.0.clientName', 'Claude');
    }

    public function test_list_grants_omits_offline_access_from_scopes(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient('Claude', 'https://claude.ai');
        $this->issueMcpGrant($user, $client, [McpScopes::DRIVE, McpScopes::OFFLINE_ACCESS]);

        $list = $this->withBearer($this->userBearerToken())->getJson('/api/v1/settings/mcp-grants');
        $list->assertOk()
            ->assertJsonPath('list.0.clientOrigin', 'https://claude.ai');
        $this->assertContains(McpScopes::DRIVE, $list->json('list.0.scopes'));
        $this->assertNotContains(McpScopes::OFFLINE_ACCESS, $list->json('list.0.scopes'));
    }

    public function test_list_and_revoke_grants(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient('Claude', 'https://claude.ai');
        $this->issueMcpGrant($user, $client, [McpScopes::DRIVE, McpScopes::MAIL_READ, McpScopes::OFFLINE_ACCESS]);

        $token = $this->userBearerToken();
        $list = $this->withBearer($token)->getJson('/api/v1/settings/mcp-grants');
        $list->assertOk()
            ->assertJsonPath('list.0.clientOrigin', 'https://claude.ai')
            ->assertJsonPath('list.0.clientName', 'Claude');
        $this->assertContains(McpScopes::DRIVE, $list->json('list.0.scopes'));
        $this->assertContains(McpScopes::MAIL_READ, $list->json('list.0.scopes'));
        $this->assertNotContains(McpScopes::OFFLINE_ACCESS, $list->json('list.0.scopes'));

        $clientId = $list->json('list.0.clientId');
        $this->withBearer($token)
            ->deleteJson('/api/v1/settings/mcp-grants/'.$clientId)
            ->assertNoContent();

        $this->withBearer($token)
            ->getJson('/api/v1/settings/mcp-grants')
            ->assertOk()
            ->assertJsonPath('list', [])->assertJsonMissingPath('grants');

        $this->assertSame(
            1,
            McpAuditEvent::query()->where('event_type', McpAuditLogger::GRANT_REVOKED)->count(),
        );
    }

    public function test_list_grants_includes_recent_share_tool_calls(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient('Claude', 'https://claude.ai');
        $other = $this->mcpClient('Other', 'https://other.example');
        $this->issueMcpGrant($user, $client, [McpScopes::DRIVE_WRITE]);
        $clientId = (string) $client->getKey();

        McpAuditEvent::query()->create([
            'event_type' => McpAuditLogger::TOOL_CALL,
            'username' => 'bob',
            'client_id' => $clientId,
            'tool' => 'drive_write',
            'access' => 'write',
            'outcome' => 'ok',
            'target' => '{"action":"write_text"}',
            'created_at' => '2026-10-01 12:00:00',
        ]);
        McpAuditEvent::query()->create([
            'event_type' => McpAuditLogger::TOOL_CALL,
            'username' => 'bob',
            'client_id' => $clientId,
            'tool' => 'drive_share',
            'access' => 'write',
            'outcome' => 'error',
            'target' => '{"action":"set","path":"/users/bob/shared.txt"}',
            'created_at' => '2026-10-02 12:00:00',
        ]);
        McpAuditEvent::query()->create([
            'event_type' => McpAuditLogger::TOOL_CALL,
            'username' => 'bob',
            'client_id' => (string) $other->getKey(),
            'tool' => 'docs_share',
            'access' => 'write',
            'outcome' => 'ok',
            'created_at' => '2026-10-03 12:00:00',
        ]);
        for ($i = 0; $i < 20; $i++) {
            McpAuditEvent::query()->create([
                'event_type' => McpAuditLogger::TOOL_CALL,
                'username' => 'bob',
                'client_id' => $clientId,
                'tool' => 'calendar_share',
                'access' => 'write',
                'outcome' => 'ok',
                'target' => 'cal-'.$i,
                'created_at' => sprintf('2026-10-04 12:%02d:00', $i),
            ]);
        }
        McpAuditEvent::query()->create([
            'event_type' => McpAuditLogger::TOOL_CALL,
            'username' => 'bob',
            'client_id' => $clientId,
            'tool' => 'fake_share',
            'access' => 'write',
            'outcome' => 'ok',
            'target' => 'not-a-share-tool',
            'created_at' => '2026-10-05 12:00:00',
        ]);

        $list = $this->withBearer($this->userBearerToken())->getJson('/api/v1/settings/mcp-grants');
        $list->assertOk();
        $calls = $list->json('list.0.shareCalls');
        $this->assertIsArray($calls);
        $this->assertCount(20, $calls);
        $this->assertSame('calendar_share', $calls[0]['tool']);
        $this->assertSame('ok', $calls[0]['outcome']);
        $this->assertSame('2026-10-04T12:19:00Z', $calls[0]['createdAt']);
        // Every time in the grant is ISO 8601 in UTC with a Z (#3137).
        $this->assertSame('2026-10-05T12:00:00Z', $list->json('list.0.lastUsedAt'));
        $this->assertMatchesRegularExpression('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/', (string) $list->json('list.0.connectedAt'));
        $this->assertSame('cal-19', $calls[0]['target']);
        $tools = array_column($calls, 'tool');
        $this->assertNotContains('drive_write', $tools);
        $this->assertNotContains('docs_share', $tools);
        $this->assertNotContains('drive_share', $tools);
        $this->assertNotContains('fake_share', $tools);
    }

    public function test_consent_page_leaves_drive_share_unchecked(): void
    {
        $html = view('mcp.authorize', [
            'authToken' => 'token',
            'client' => (object) [
                'id' => 'client-1',
                'name' => 'Claude',
                'redirect_uris' => ['https://claude.ai/callback'],
            ],
            'user' => (object) ['username' => 'bob'],
            'scopes' => [
                (object) ['id' => McpScopes::DRIVE_WRITE, 'description' => 'Write'],
                (object) ['id' => 'drive.share', 'description' => 'Share'],
            ],
        ])->render();

        $this->assertMatchesRegularExpression(
            '/<input[^>]*value="drive\.write"[^>]*\bchecked\b/',
            $html,
        );
        $this->assertMatchesRegularExpression(
            '/<input[^>]*value="drive\.share"(?![^>]*\bchecked\b)[^>]*>/',
            $html,
        );
    }

    public function test_consent_page_starts_mail_at_read_with_send_unchecked(): void
    {
        $html = view('mcp.authorize', [
            'authToken' => 'token',
            'client' => (object) [
                'id' => 'client-1',
                'name' => 'Claude',
                'redirect_uris' => ['https://claude.ai/callback'],
            ],
            'user' => (object) ['username' => 'bob'],
            'scopes' => [
                (object) ['id' => McpScopes::MAIL_READ, 'description' => 'Read'],
                (object) ['id' => McpScopes::MAIL_SEND, 'description' => 'Send'],
                (object) ['id' => McpScopes::SHEETS_READ, 'description' => 'Read'],
                (object) ['id' => McpScopes::SHEETS_WRITE, 'description' => 'Write'],
            ],
        ])->render();

        $this->assertMatchesRegularExpression('/<input[^>]*value="mail\.read"[^>]*\bchecked\b/', $html);
        $this->assertMatchesRegularExpression('/<input[^>]*value="mail\.send"(?![^>]*\bchecked\b)[^>]*>/', $html);
        $this->assertMatchesRegularExpression('/<input[^>]*value="sheets\.write"[^>]*\bchecked\b/', $html);
        $this->assertStringContainsString('/app-icons/mail.svg', $html);
        $this->assertStringContainsString('/app-icons/sheets.svg', $html);
    }

    public function test_consent_page_renders_for_a_share_only_request(): void
    {
        $html = view('mcp.authorize', [
            'authToken' => 'token',
            'client' => (object) [
                'id' => 'client-1',
                'name' => 'Claude',
                'redirect_uris' => ['https://claude.ai/callback'],
            ],
            'user' => (object) ['username' => 'bob'],
            'scopes' => [
                (object) ['id' => 'drive.share', 'description' => 'Share'],
            ],
        ])->render();

        $this->assertMatchesRegularExpression(
            '/<input[^>]*value="drive\.share"(?![^>]*\bchecked\b)[^>]*>/',
            $html,
        );
        $this->assertMatchesRegularExpression(
            '/<option value="none" selected>None<\/option>/',
            $html,
        );
    }

    public function test_approve_keeps_drive_share_only_when_checked(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $redirect = 'https://claude.ai/callback';
        $authRequest = new AuthorizationRequest;
        $authRequest->setGrantTypeId('authorization_code');
        $authRequest->setClient(new BridgeClient((string) $client->getKey(), 'Claude', [$redirect], false));
        $authRequest->setUser(new BridgeUser((string) $user->getAuthIdentifier()));
        $authRequest->setRedirectUri($redirect);
        $authRequest->setScopes([new Scope(McpScopes::DRIVE_READ), new Scope('drive.share')]);
        $verifier = 'share-consent-verifier-share-consent-verifier';
        $challenge = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
        $authRequest->setCodeChallenge($challenge);
        $authRequest->setCodeChallengeMethod('S256');

        $authToken = 'approve-share-filter';
        $intent = app(ConsentIntent::class)->issue('bob', (string) $client->getKey());
        $this->actingAs($user, 'web');
        $this->withSession([
            'authRequest' => serialize($authRequest),
            'authToken' => $authToken,
        ])->post('/oauth/authorize', [
            'auth_token' => $authToken,
            'intent' => $intent,
            'client_id' => (string) $client->getKey(),
            'scope' => [McpScopes::DRIVE_READ],
        ])->assertRedirect();

        $stored = Passport::authCode()->newQuery()->where('client_id', $client->getKey())->first();
        $this->assertNotNull($stored);
        $scopes = json_decode((string) $stored->getAttribute('scopes'), true);
        $this->assertSame([McpScopes::DRIVE_READ, McpScopes::OFFLINE_ACCESS], $scopes);
    }

    public function test_approve_drops_unchecked_mail_scope(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $redirect = 'https://claude.ai/callback';
        $authRequest = new AuthorizationRequest;
        $authRequest->setGrantTypeId('authorization_code');
        $authRequest->setClient(new BridgeClient((string) $client->getKey(), 'Claude', [$redirect], false));
        $authRequest->setUser(new BridgeUser((string) $user->getAuthIdentifier()));
        $authRequest->setRedirectUri($redirect);
        $authRequest->setScopes([new Scope(McpScopes::MAIL_READ), new Scope(McpScopes::DRIVE_READ)]);
        $verifier = 'mail-consent-verifier-mail-consent-verifier';
        $challenge = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
        $authRequest->setCodeChallenge($challenge);
        $authRequest->setCodeChallengeMethod('S256');

        $authToken = 'approve-mail-filter';
        $intent = app(ConsentIntent::class)->issue('bob', (string) $client->getKey());
        $this->actingAs($user, 'web');
        $this->withSession([
            'authRequest' => serialize($authRequest),
            'authToken' => $authToken,
        ])->post('/oauth/authorize', [
            'auth_token' => $authToken,
            'intent' => $intent,
            'client_id' => (string) $client->getKey(),
            'scope' => [McpScopes::DRIVE_READ],
        ])->assertRedirect();

        $stored = Passport::authCode()->newQuery()->where('client_id', $client->getKey())->first();
        $this->assertNotNull($stored);
        $scopes = json_decode((string) $stored->getAttribute('scopes'), true);
        $this->assertSame([McpScopes::DRIVE_READ, McpScopes::OFFLINE_ACCESS], $scopes);
    }

    public function test_refresh_tokens_are_kept_without_offline_access_scope(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $accessId = $this->issueMcpGrant($user, $client, [McpScopes::DRIVE]);
        $refreshId = bin2hex(random_bytes(40));
        Passport::refreshToken()->newQuery()->create([
            'id' => $refreshId,
            'access_token_id' => $accessId,
            'revoked' => false,
            'expires_at' => now()->addDays(30),
        ]);

        app(McpOAuthSubscriber::class)->handleRefreshTokenCreated(new RefreshTokenCreated($refreshId, $accessId));
        $this->assertNotNull(Passport::refreshToken()->newQuery()->find($refreshId));
    }

    public function test_access_token_created_is_audited(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $tokenId = $this->issueMcpGrant($user, $client);
        app(McpOAuthSubscriber::class)->handleAccessTokenCreated(new AccessTokenCreated(
            $tokenId,
            (string) $user->getAuthIdentifier(),
            (string) $client->getKey(),
        ));

        $this->assertSame(
            1,
            McpAuditEvent::query()->where('event_type', McpAuditLogger::GRANT_CREATED)->where('username', 'bob')->count(),
        );
    }
}
