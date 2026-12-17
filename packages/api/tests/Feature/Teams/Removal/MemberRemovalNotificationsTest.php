<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Models\Notification;
use App\Models\PushSubscription;
use App\Services\Notify\VapidPushService;
use App\Services\Notify\WebPushSender;
use Illuminate\Support\Str;
use Tests\Support\RecordingWebPushSender;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: push and bell. C's push subscription is C's own and stays, but nothing about the Team's
 * or the Project's content reaches it after removal, and what the bell kept of that content is
 * gone from C's inbox.
 */
final class MemberRemovalNotificationsTest extends WgwDatabaseTestCase
{
    use ReadsTeamContent;
    use TeamRemovalWorld;

    private const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/fred-phone';

    protected function setUp(): void
    {
        parent::setUp();
        $this->app->instance(WebPushSender::class, new RecordingWebPushSender);
        $this->app->forgetInstance(VapidPushService::class);
    }

    public function test_nothing_about_the_team_reaches_c_after_removal(): void
    {
        $this->seedContentBeforeC();
        $this->addToTeam('fred');
        $this->asUser('fred')->postJson('/api/v1/notifications/push/subscriptions', [
            'endpoint' => self::ENDPOINT, 'keys' => ['p256dh' => 'pub', 'auth' => 'secret'],
        ])->assertCreated();

        $this->postMessage('bob', 'while C is a member');
        $this->assertGreaterThan(0, Notification::query()->where('principal', 'fred')->count(), 'a member is told');
        $this->assertStringContainsString('while C is a member', (string) $this->asUser('fred')->getJson('/api/v1/notifications')->assertOk()->getContent(), 'the bell shows it to a member');

        $kept = [$this->bellRow('fred', null), $this->bellRow('fred', 't2')];

        $this->removeFromTeam('fred');
        $this->assertSame(2, Notification::query()->whereIn('id', $kept)->count(), 'rows about no Team or another Team stay');
        $own = Notification::query()->where('principal', 'fred')->count();
        $this->sender()->sent = [];

        $this->postMessage('bob', 'after C left');
        app(VapidPushService::class)->sweepDue();

        $this->assertSame($own, Notification::query()->where('principal', 'fred')->count(), 'no new notification for C');
        $this->assertNotContains(self::ENDPOINT, array_map(static fn (array $row): string => $row['endpoint'], $this->sender()->sent), 'no push to C');
        $this->assertSame(1, PushSubscription::query()->where('principal', 'fred')->count(), "C's own subscription stays");
        $this->assertStringNotContainsString('while C is a member', (string) $this->asUser('fred')->getJson('/api/v1/notifications')->getContent(), 'the bell no longer shows what C was told about the Team');
        $this->assertStringNotContainsString('after C left', (string) $this->asUser('fred')->getJson('/api/v1/notifications')->getContent());
    }

    private function postMessage(string $user, string $text): void
    {
        $this->asUser($user)->postJson('/api/v1/chat/channels/'.$this->resource('channelId').'/messages', [
            'id' => (string) Str::ulid(), 'body' => $text,
        ])->assertCreated();
    }

    private function bellRow(string $principal, ?string $groupSlug): string
    {
        return (string) Notification::query()->create([
            'id' => (string) Str::ulid(), 'principal' => $principal, 'event_id' => (string) Str::ulid(),
            'domain' => 'chat', 'action' => 'message_posted', 'title' => 'Hello', 'body' => null,
            'navigate' => '/meet', 'tag' => null, 'dedupe_key' => 'k:'.Str::random(8),
            'group_slug' => $groupSlug, 'created_at' => now(),
        ])->id;
    }

    private function sender(): RecordingWebPushSender
    {
        $sender = app(WebPushSender::class);
        $this->assertInstanceOf(RecordingWebPushSender::class, $sender);

        return $sender;
    }
}
