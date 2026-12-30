<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Models\McpSession;
use App\Models\User;
use App\Services\Mcp\ConsentIntent;
use App\Services\Mcp\McpScopes;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\ConfiguresMcp;
use Tests\Support\WgwDatabaseTestCase;

/**
 * An invited guest (Epic #2840) never uses MCP. No password verifies for them, so OAuth sign-in
 * cannot start; `/mcp` also refuses them outright, so a token that exists anyway does not work.
 */
final class McpExternalUserTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->enableMcp();
    }

    public function test_a_guest_with_a_bearer_token_is_refused_on_mcp(): void
    {
        $user = $this->mcpUser('gina');
        $jwt = $this->mcpBearerToken($user, $this->mcpClient(), [McpScopes::SETTINGS]);
        User::query()->where('username', 'gina')->update(['origin' => User::ORIGIN_GUEST]);

        $this->initialize($jwt)->assertForbidden()
            ->assertJsonPath('code', 'forbidden')
            ->assertJsonPath('detail', 'Invited guests cannot use AI connectors.');

        $this->assertSame(0, McpSession::query()->where('user_id', $user->getAuthIdentifier())->count());
    }

    public function test_a_colleague_with_a_bearer_token_still_reaches_mcp(): void
    {
        $user = $this->mcpUser('bob');
        $jwt = $this->mcpBearerToken($user, $this->mcpClient(), [McpScopes::SETTINGS]);

        $this->initialize($jwt)->assertOk()->assertJsonPath('result.serverInfo.name', 'WeGotWorkspace');
    }

    /**
     * A guest and a person from another workspace (a federated Project collaborator, #2841) have no
     * local password: even a stored digest that would match does not sign them in, so neither can
     * start the OAuth flow that issues an MCP token.
     */
    #[DataProvider('nonLocalOrigins')]
    public function test_no_password_signs_in_a_non_local_user_for_mcp(string $origin): void
    {
        User::factory()->named('ann')->withPassword('secret')->create(['origin' => $origin]);
        $intent = app(ConsentIntent::class)->issue('_login', 'session');

        $this->postJson('/oauth/session', ['username' => 'ann', 'password' => 'secret', 'intent' => $intent])
            ->assertUnauthorized()
            ->assertJsonPath('error', 'Those credentials were not recognized.');

        $this->assertGuest('web');
    }

    /** @return array<string, array{string}> */
    public static function nonLocalOrigins(): array
    {
        return ['guest' => [User::ORIGIN_GUEST], 'federated' => [User::ORIGIN_FEDERATED]];
    }

    private function initialize(string $jwt): TestResponse
    {
        return $this->withHeaders([
            'Authorization' => 'Bearer '.$jwt,
            'Accept' => 'application/json, text/event-stream',
        ])->postJson('/mcp', [
            'jsonrpc' => '2.0',
            'id' => 1,
            'method' => 'initialize',
            'params' => [
                'protocolVersion' => '2025-11-25',
                'capabilities' => [],
                'clientInfo' => ['name' => 'test', 'version' => '1'],
            ],
        ]);
    }
}
