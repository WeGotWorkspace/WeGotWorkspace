<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Http\Controllers\Api\V1\Notify\NotificationsController;
use Tests\Support\SeedsInboxNotifications;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The REST inbox routes stay for older clients and the outside sign-in probe,
 * but say they are deprecated: the web app uses JMAP (urn:wgw:jmap:notifications).
 */
final class NotificationRestDeprecationTest extends WgwDatabaseTestCase
{
    use SeedsInboxNotifications;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
    }

    public function test_every_inbox_route_answers_with_a_deprecation_header(): void
    {
        $id = $this->seedNotification('alice', 'one');
        $token = $this->issueBearerTokenFor('alice');

        $responses = [
            $this->withBearer($token)->getJson('/api/v1/notifications?unread=1')->assertOk(),
            $this->withBearer($token)->postJson('/api/v1/notifications/local-ack', ['ids' => [$id]])->assertNoContent(),
            $this->withBearer($token)->postJson('/api/v1/notifications/'.$id.'/local-ack')->assertNoContent(),
            $this->withBearer($token)->postJson('/api/v1/notifications/ack', ['ids' => [$id]])->assertNoContent(),
            $this->withBearer($token)->postJson('/api/v1/notifications/'.$id.'/ack')->assertOk(),
        ];

        foreach ($responses as $response) {
            $response->assertHeader('Deprecation', '@'.NotificationsController::DEPRECATED_AT);
            $response->assertHeader('Link', '</api/v1/jmap>; rel="successor-version"');
        }
    }
}
