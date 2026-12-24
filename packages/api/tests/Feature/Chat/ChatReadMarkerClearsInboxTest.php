<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Models\ChatReadMarker;
use App\Models\Notification;
use App\Models\NotificationMarker;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\SeedsInboxNotifications;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `PUT /chat/channels/{id}/read-marker` with `notificationIds` (#2986): the
 * read-marker post that a viewer sends anyway also marks the inbox rows it
 * names read. A chat message then costs the reader one post instead of the
 * marker plus `POST /notifications/ack` plus `POST /notifications/local-ack`.
 */
final class ChatReadMarkerClearsInboxTest extends WgwDatabaseTestCase
{
    use SeedsInboxNotifications;
    use SeedsWgwIdentity;

    private const MESSAGE_ID = '01J6Y6M0R2V9GKJ4W1T8Q3ZBAA';

    private string $channelId;

    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedSharedTeamForEveryone();

        $this->channelId = (string) $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => 'General', 'kind' => 'channel',
        ])->assertCreated()->json('id');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$this->channelId, [
            'shareWith' => ['bob' => ['mayWriteAll' => true]],
        ])->assertOk();
    }

    public function test_the_marker_marks_the_named_rows_read_and_local_acked(): void
    {
        $rows = [$this->seedNotification('alice', 'one'), $this->seedNotification('alice', 'two')];
        $before = $this->marker('alice');

        $this->asUser('alice')
            ->putJson($this->markerPath(), $this->body(['notificationIds' => $rows]))
            ->assertOk()
            ->assertJsonPath('ok', true);

        foreach ($rows as $id) {
            $this->assertNotNull(Notification::query()->find($id)?->read_at);
            // A read row needs no push either, so the local-ack goes with it.
            $this->assertNotNull($this->localDelivery($id)->acked_at);
        }
        // Other tabs and devices hear about the read through the `Notification` state.
        $this->assertSame($before + 1, $this->marker('alice'));
        $this->assertSame(1, ChatReadMarker::query()->where('username', 'alice')->count());
    }

    public function test_the_marker_never_marks_another_users_row(): void
    {
        $own = $this->seedNotification('alice', 'mine');
        $bobs = $this->seedNotification('bob', 'his');
        $bobsMarker = $this->marker('bob');

        $this->asUser('alice')
            ->putJson($this->markerPath(), $this->body([
                'notificationIds' => [$own, $bobs, '01UNKNOWNNOTIFICATIONID000'],
            ]))
            ->assertOk();

        $this->assertNotNull(Notification::query()->find($own)?->read_at);
        $this->assertNull(Notification::query()->find($bobs)?->read_at);
        $this->assertNull($this->localDelivery($bobs)->acked_at);
        $this->assertSame($bobsMarker, $this->marker('bob'));
    }

    public function test_a_marker_without_ids_leaves_the_inbox_alone(): void
    {
        $row = $this->seedNotification('alice', 'one');
        $before = $this->marker('alice');

        $this->asUser('alice')->putJson($this->markerPath(), $this->body())->assertOk();

        $this->assertNull(Notification::query()->find($row)?->read_at);
        $this->assertSame($before, $this->marker('alice'));
    }

    public function test_a_refused_marker_marks_nothing(): void
    {
        $this->seedWgwUser('carol', displayName: 'Carol');
        $row = $this->seedNotification('carol', 'one');

        // Carol is not in the channel: no marker, and her named row stays unread.
        $this->asUser('carol')
            ->putJson($this->markerPath(), $this->body(['notificationIds' => [$row]]))
            ->assertNotFound();

        $this->assertNull(Notification::query()->find($row)?->read_at);
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function invalidIdLists(): iterable
    {
        yield 'not a list' => [['notificationIds' => 'abc']];
        yield 'duplicate ids' => [['notificationIds' => ['abc', 'abc']]];
        yield 'over the cap' => [['notificationIds' => array_map(static fn (int $i): string => 'id'.$i, range(1, 101))]];
        yield 'not a string' => [['notificationIds' => [12]]];
    }

    /**
     * @param  array<string, mixed>  $extra
     */
    #[DataProvider('invalidIdLists')]
    public function test_refuses_a_malformed_id_list(array $extra): void
    {
        $this->asUser('alice')
            ->putJson($this->markerPath(), $this->body($extra))
            ->assertStatus(400);

        $this->assertSame(0, ChatReadMarker::query()->where('username', 'alice')->count());
    }

    /**
     * @param  array<string, mixed>  $extra
     * @return array<string, mixed>
     */
    private function body(array $extra = []): array
    {
        return [
            'lastReadTs' => '2026-12-22T10:00:00Z',
            'lastReadUid' => self::MESSAGE_ID,
            ...$extra,
        ];
    }

    private function markerPath(): string
    {
        return '/api/v1/chat/channels/'.$this->channelId.'/read-marker';
    }

    private function marker(string $principal): int
    {
        return (int) NotificationMarker::query()->where('principal', $principal)->value('marker');
    }

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
