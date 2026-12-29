<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Http\Middleware\MarkChatRestDeprecated;
use Illuminate\Testing\TestResponse;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #3218: the app reads and writes chat over JMAP. The REST routes it left say
 * so on every answer (RFC 9745) and name the JMAP endpoint; the two it still
 * calls (dm-people, file-access) do not.
 */
final class ChatRestDeprecationTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
    }

    public function test_reads_and_writes_the_app_left_are_marked_deprecated(): void
    {
        $channelId = $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => 'General',
            'kind' => 'channel',
        ])->assertCreated()->tap($this->assertDeprecated(...))->json('id');

        foreach ([
            '/api/v1/chat/channels',
            '/api/v1/chat/channels/changes',
            '/api/v1/chat/channels/'.$channelId,
            '/api/v1/chat/channels/'.$channelId.'/messages',
            '/api/v1/chat/messages/changes?channelId='.$channelId,
        ] as $path) {
            $this->assertDeprecated($this->asUser('alice')->getJson($path)->assertOk());
        }
    }

    public function test_routes_the_app_still_calls_are_not_marked(): void
    {
        $response = $this->asUser('alice')->getJson('/api/v1/chat/dm-people')->assertOk();
        $this->assertFalse($response->headers->has('Deprecation'));
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($this->issueBearerTokenFor($username));
    }

    private function assertDeprecated(TestResponse $response): void
    {
        $this->assertSame('@'.MarkChatRestDeprecated::DEPRECATED_AT, $response->headers->get('Deprecation'));
        $this->assertStringContainsString('</api/v1/jmap>; rel="successor-version"', (string) $response->headers->get('Link'));
    }
}
