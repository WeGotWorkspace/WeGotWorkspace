<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\NotificationViews;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithChatImages;
use Tests\Support\InteractsWithFileNodeJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Chat images (#2495): upload into the channel's hidden folder, ATTACH round
 * trip, read access from the channel, cleanup and notification snippet.
 *
 * Fixtures: bob, alice (admin) and carol; dave is an outsider. Everyone is in
 * `colleagues`; bob and alice are in Team `team`.
 */
final class ChatImagesTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithChatImages;
    use InteractsWithFileNodeJmap;

    /** 1x1 GIF. */
    private const GIF_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_sharee_uploads_into_the_owner_prefix(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);

        $image = $this->uploadImage('carol', $channelId, self::pngBytes(), 'holiday/../beach.png')
            ->assertCreated()->json();

        $this->assertSame('holiday..beach.png', $image['name']);
        $this->assertSame('image/png', $image['type']);
        $this->assertSame(strlen(self::pngBytes()), $image['size']);
        $this->assertSame(['nodeId', 'name', 'type', 'size'], array_keys($image));
        $key = 'users/bob/.attachments/'.$channelId.'/'.$image['nodeId'].'.png';
        $this->assertTrue($this->files()->fileExists($key));
        $this->assertSame($key, (string) $this->node($image['nodeId'])?->storage_key);
        // The uploaded blob was copied, never moved: the caller keeps it.
        $this->assertSame(0, JmapFileNode::query()->where('storage_key', 'like', '%/upload-%')->whereNull('deleted_at')->count());
    }

    public function test_upload_without_a_name_defaults_and_gif_is_accepted(): void
    {
        $channelId = $this->personalChannel('bob');

        $this->uploadImage('bob', $channelId, base64_decode(self::GIF_BASE64), null)
            ->assertCreated()
            ->assertJsonPath('name', 'image.gif')
            ->assertJsonPath('type', 'image/gif');
    }

    public function test_upload_refuses_non_images_svg_and_foreign_blobs(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);

        // The declared upload type is ignored: the bytes decide.
        $this->uploadImage('bob', $channelId, 'just text', 'a.png', 'image/png')
            ->assertStatus(400)->assertJsonPath('code', 'invalidProperties');
        $svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
        $this->uploadImage('bob', $channelId, $svg, 'a.svg', 'image/svg+xml')
            ->assertStatus(400)->assertJsonPath('code', 'invalidProperties');

        // A blob from another account is unknown, even with a valid id.
        $bobsBlob = $this->uploadBlob('bob', self::pngBytes());
        $this->asUser('carol')->postJson($this->imagesPath($channelId), ['blobId' => $bobsBlob])
            ->assertStatus(400)->assertJsonPath('code', 'invalidProperties');
        $this->asUser('bob')->postJson($this->imagesPath($channelId), ['blobId' => 'jb-unknown'])
            ->assertStatus(400);

        $this->assertFalse($this->files()->directoryExists('users/bob/.attachments/'.$channelId)
            && $this->files()->files('users/bob/.attachments/'.$channelId) !== []);
    }

    public function test_upload_needs_write_access_and_a_visible_channel(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayReadItems' => true]]);

        $this->uploadImage('carol', $channelId, self::pngBytes(), 'a.png')->assertStatus(403);
        $this->uploadImage('dave', $channelId, self::pngBytes(), 'a.png')->assertStatus(404);
        $this->uploadImage('dave', 'chat-does-not-exist', self::pngBytes(), 'a.png')->assertStatus(404);
    }

    public function test_message_with_images_and_empty_body_round_trips_on_rest_and_jmap(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);
        $first = $this->uploadImage('carol', $channelId, self::pngBytes(), 'one.png')->json();
        $second = $this->uploadImage('carol', $channelId, base64_decode(self::GIF_BASE64), 'two.gif')->json();

        $id = (string) Str::ulid();
        $created = $this->asUser('carol')->postJson($this->messagesPath($channelId), [
            'id' => $id,
            'body' => '',
            'attachments' => [
                ['nodeId' => $first['nodeId'], 'name' => $first['name']],
                ['nodeId' => $second['nodeId'], 'name' => $second['name']],
                ['nodeId' => $first['nodeId']],
            ],
        ])->assertCreated()->json();

        $this->assertSame('', $created['body']);
        $this->assertSame([$first, $second], $created['attachments']);

        $list = $this->asUser('bob')->getJson($this->messagesPath($channelId))->assertOk()->json('list');
        $this->assertSame([$first, $second], $list[0]['attachments']);

        $jmap = $this->asUser('bob')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [['ChatMessage/get', ['accountId' => 'bob', 'ids' => [$id]], 'c0']],
        ])->assertOk()->json('methodResponses.0.1.list');
        $this->assertSame([$first, $second], $jmap[0]['attachments']);

        // An idempotent retry returns the stored message, attachments included.
        $this->asUser('carol')->postJson($this->messagesPath($channelId), [
            'id' => $id, 'body' => 'retry', 'attachments' => [['nodeId' => $first['nodeId']]],
        ])->assertCreated()->assertJsonPath('attachments', [$first, $second]);

        // An edit keeps the attachments; a plain message has none.
        $this->asUser('carol')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'caption'])
            ->assertOk()->assertJsonPath('attachments', [$first, $second])->assertJsonPath('body', 'caption');
        $this->asUser('bob')->postJson($this->messagesPath($channelId), ['id' => (string) Str::ulid(), 'body' => 'plain'])
            ->assertCreated()->assertJsonPath('attachments', []);
    }

    public function test_body_without_text_or_images_and_foreign_images_are_rejected(): void
    {
        $channelId = $this->personalChannel('bob');
        $other = $this->personalChannel('bob', [], 'Other');
        $foreign = $this->uploadImage('bob', $other, self::pngBytes(), 'x.png')->json('nodeId');

        $this->asUser('bob')->postJson($this->messagesPath($channelId), ['id' => (string) Str::ulid(), 'body' => ''])
            ->assertStatus(400);
        $this->asUser('bob')->postJson($this->messagesPath($channelId), ['id' => (string) Str::ulid(), 'body' => '   ', 'attachments' => []])
            ->assertStatus(400);
        $this->asUser('bob')->postJson($this->messagesPath($channelId), [
            'id' => (string) Str::ulid(), 'body' => '', 'attachments' => [['nodeId' => $foreign]],
        ])->assertStatus(400)->assertJsonPath('code', 'invalidProperties');

        // A regular Drive file is never a chat image, not even the caller's own.
        $docId = $this->createFileNode('bob', 'notes.png', self::pngBytes());
        $this->asUser('bob')->postJson($this->messagesPath($channelId), [
            'id' => (string) Str::ulid(), 'body' => 'x', 'attachments' => [['nodeId' => $docId]],
        ])->assertStatus(400)->assertJsonPath('code', 'invalidProperties');

        $tooMany = array_fill(0, 11, ['nodeId' => $foreign]);
        $this->asUser('bob')->postJson($this->messagesPath($channelId), [
            'id' => (string) Str::ulid(), 'body' => 'x', 'attachments' => $tooMany,
        ])->assertStatus(400);
    }

    public function test_readers_of_the_channel_can_fetch_images_and_nobody_else(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayReadItems' => true]]);
        $nodeId = $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->json('nodeId');

        $this->content('bob', $nodeId)->assertOk();
        $this->content('carol', $nodeId)->assertOk();
        $this->content('dave', $nodeId)->assertNotFound();
        $this->content('alice', $nodeId)->assertNotFound();

        // Removing the share ends access at once.
        $this->asUser('bob')->patchJson('/api/v1/chat/channels/'.$channelId, ['shareWith' => ['carol' => null]])->assertOk();
        $this->content('carol', $nodeId)->assertNotFound();
    }

    public function test_dm_peer_reads_and_writes_images_in_the_openers_prefix(): void
    {
        $dmId = (string) $this->asUser('bob')->postJson('/api/v1/chat/dms', ['principal' => 'carol'])
            ->assertSuccessful()->json('id');

        $image = $this->uploadImage('carol', $dmId, self::pngBytes(), 'a.png')->assertCreated()->json();

        $this->assertNotNull($this->node($image['nodeId']));
        $this->assertStringStartsWith('users/bob/.attachments/'.$dmId.'/', (string) $this->node($image['nodeId'])->storage_key);
        $this->content('bob', $image['nodeId'])->assertOk();
        $this->content('carol', $image['nodeId'])->assertOk();
        $this->content('dave', $image['nodeId'])->assertNotFound();
    }

    public function test_team_channel_images_live_in_the_team_prefix(): void
    {
        $this->appointTeamAdmin('team', 'bob');
        $channelId = (string) $this->asUser('bob')->postJson('/api/v1/chat/channels', [
            'name' => 'Team room', 'kind' => 'channel', 'groupSlug' => 'team',
        ])->assertCreated()->json('id');

        $nodeId = $this->uploadImage('alice', $channelId, self::pngBytes(), 'a.png')->assertCreated()->json('nodeId');

        $this->assertStringStartsWith('groups/team/.attachments/'.$channelId.'/', (string) $this->node($nodeId)?->storage_key);
        $this->content('alice', $nodeId)->assertOk();
        $this->content('carol', $nodeId)->assertNotFound();
    }

    public function test_a_path_under_another_prefix_does_not_inherit_channel_access(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayReadItems' => true]]);
        // dave's own folder named after bob's channel: carol can read bob's
        // channel, but not dave's Drive.
        $this->files()->makeDirectory('users/dave/.attachments/'.$channelId);
        $this->files()->put('users/dave/.attachments/'.$channelId.'/x.png', self::pngBytes());

        $this->asUser('carol')->getJson('/api/v1/files/content?path='.rawurlencode('/users/dave/.attachments/'.$channelId.'/x.png'))
            ->assertStatus(404);
    }

    public function test_file_node_set_cannot_write_into_chat_image_folders(): void
    {
        $channelId = $this->personalChannel('bob');
        $nodeId = $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->json('nodeId');
        $folder = JmapFileNode::query()->where('storage_key', 'users/bob/.attachments/'.$channelId)->whereNull('deleted_at')->firstOrFail();
        $root = JmapFileNode::query()->where('storage_key', 'users/bob/.attachments')->whereNull('deleted_at')->firstOrFail();
        $blobId = $this->uploadBlob('bob', self::pngBytes());

        $response = $this->fileNodeJmap([
            ['FileNode/set', ['accountId' => 'bob', 'create' => [
                'into' => ['parentId' => $folder->node_id, 'name' => 'evil.svg', 'blobId' => $blobId],
                'dir' => ['parentId' => $root->node_id, 'name' => 'chat-forged', 'nodeType' => 'directory'],
            ], 'update' => [
                $nodeId => ['name' => 'renamed.png'],
            ], 'destroy' => [$nodeId]], 'c0'],
        ], $this->token('bob'))->assertOk();

        $this->assertSame('forbidden', $response->json('methodResponses.0.1.notCreated.into.type'));
        $this->assertSame('forbidden', $response->json('methodResponses.0.1.notCreated.dir.type'));
        $this->assertSame('forbidden', $response->json('methodResponses.0.1.notUpdated.'.$nodeId.'.type'));
        $this->assertSame('forbidden', $response->json('methodResponses.0.1.notDestroyed.'.$nodeId.'.type'));
        $this->assertNotNull($this->node($nodeId));
    }

    public function test_message_delete_removes_its_images(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);
        $kept = $this->uploadImage('carol', $channelId, self::pngBytes(), 'kept.png')->json('nodeId');
        $gone = $this->uploadImage('carol', $channelId, self::pngBytes(), 'gone.png')->json('nodeId');
        $this->postWithImages('carol', $channelId, [$kept]);
        $id = $this->postWithImages('carol', $channelId, [$gone]);
        $goneKey = (string) $this->node($gone)?->storage_key;

        $this->asUser('carol')->deleteJson('/api/v1/chat/messages/'.$id)->assertNoContent();

        $this->assertNull($this->node($gone));
        $this->assertFalse($this->files()->fileExists($goneKey));
        $this->assertNotNull($this->node($kept));

        // An image another live message still shows stays.
        $shared = $this->uploadImage('carol', $channelId, self::pngBytes(), 'shared.png')->json('nodeId');
        $this->postWithImages('carol', $channelId, [$shared]);
        $second = $this->postWithImages('carol', $channelId, [$shared]);
        $this->asUser('carol')->deleteJson('/api/v1/chat/messages/'.$second)->assertNoContent();
        $this->assertNotNull($this->node($shared));
        $list = $this->asUser('bob')->getJson($this->messagesPath($channelId))->assertOk()->json('list');
        $tombstone = array_values(array_filter($list, static fn (array $message): bool => $message['id'] === $id))[0];
        $this->assertSame([], $tombstone['attachments']);
        $this->assertNotNull($tombstone['deletedAt']);
    }

    public function test_channel_delete_removes_the_folder_and_a_sharee_dismissal_keeps_it(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);
        $nodeId = $this->uploadImage('carol', $channelId, self::pngBytes(), 'a.png')->json('nodeId');
        $folderKey = 'users/bob/.attachments/'.$channelId;

        $this->asUser('carol')->deleteJson('/api/v1/chat/channels/'.$channelId)->assertNoContent();
        $this->assertTrue($this->files()->directoryExists($folderKey));
        $this->assertNotNull($this->node($nodeId));

        $this->asUser('bob')->deleteJson('/api/v1/chat/channels/'.$channelId)->assertNoContent();
        $this->assertFalse($this->files()->directoryExists($folderKey));
        $this->assertNull($this->node($nodeId));
    }

    public function test_moving_a_channel_into_a_team_moves_its_images(): void
    {
        $this->appointTeamAdmin('team', 'bob');
        $channelId = $this->personalChannel('bob');
        $nodeId = $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->json('nodeId');

        $this->asUser('bob')->patchJson('/api/v1/chat/channels/'.$channelId, ['groupSlug' => 'team'])->assertOk();

        $this->assertSame('groups/team/.attachments/'.$channelId.'/'.$nodeId.'.png', (string) $this->node($nodeId)?->storage_key);
        $this->content('alice', $nodeId)->assertOk();
        $this->asUser('bob')->postJson($this->messagesPath($channelId), [
            'id' => (string) Str::ulid(), 'body' => '', 'attachments' => [['nodeId' => $nodeId]],
        ])->assertCreated();
    }

    public function test_notification_snippet_counts_photos_when_the_body_is_empty(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true]]);
        $one = $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->json('nodeId');
        $two = $this->uploadImage('bob', $channelId, base64_decode(self::GIF_BASE64), 'b.gif')->json('nodeId');

        $this->postWithImages('bob', $channelId, [$one]);
        $this->postWithImages('bob', $channelId, [$one, $two]);

        $bodies = $this->notificationBodies('carol');
        $this->assertSame(['sent a photo', 'sent 2 photos'], $bodies);
    }

    // ---- helpers ------------------------------------------------------------

    private function createFileNode(string $username, string $name, string $bytes): string
    {
        $blobId = $this->uploadBlob($username, $bytes);
        $root = JmapFileNode::query()->where('storage_key', 'users/'.$username)->whereNull('deleted_at')->first();
        if ($root === null) {
            $this->fileNodeGetAll($username, $this->token($username));
            $root = JmapFileNode::query()->where('storage_key', 'users/'.$username)->whereNull('deleted_at')->firstOrFail();
        }

        return (string) $this->fileNodeJmap([
            ['FileNode/set', ['accountId' => $username, 'create' => [
                'f' => ['parentId' => $root->node_id, 'name' => $name, 'blobId' => $blobId],
            ]], 'c0'],
        ], $this->token($username))->assertOk()->json('methodResponses.0.1.created.f.id');
    }

    /** @return TestResponse<Response> */
    private function content(string $username, string $nodeId): TestResponse
    {
        return $this->asUser($username)->get('/api/v1/files/content?id='.rawurlencode($nodeId));
    }

    /**
     * What the bell shows as each chat row's body, oldest first: rows keep
     * references and are worded when read (#3034).
     *
     * @return list<string|null>
     */
    private function notificationBodies(string $principal): array
    {
        $rows = Notification::query()->where('principal', $principal)->where('action', 'message_posted')->orderBy('id')->get();
        $views = app(NotificationViews::class);
        $views->prime($rows);

        return array_values($rows->map(fn (Notification $row): ?string => $views->of($row)->body)->all());
    }
}
