<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\JmapFileNode;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithChatImages;
use Tests\Support\InteractsWithFileNodeJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * ChatMessage/set and ChatChannel/set: every chat write the app sends, with
 * the checks of the REST writes they replace and the state moves push reads.
 *
 * Fixtures: bob, alice (admin) and carol; dave is an outsider. Everyone but
 * dave is in `colleagues`.
 */
final class JmapChatSetTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithChatImages;
    use InteractsWithFileNodeJmap;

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

    public function test_create_stores_the_message_moves_both_members_states_and_replays(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWrite' => true]]);
        $bobState = $this->messageState('bob');
        $carolChannels = $this->channelState('carol');
        $id = (string) Str::ulid();

        $set = $this->messageSet('bob', ['create' => ['m1' => [
            'channelId' => $channelId, 'id' => $id, 'body' => 'hello **world**',
        ]]]);
        $this->assertSame($bobState, $set['oldState']);
        $this->assertNotSame($set['oldState'], $set['newState']);
        $this->assertSame($id, $set['created']['m1']['id']);
        $this->assertSame($channelId, $set['created']['m1']['channelId']);
        $this->assertSame('hello **world**', $set['created']['m1']['body']);
        $this->assertSame('bob', $set['created']['m1']['authorId']);

        // The writer's message state and the other member's channel state both move:
        // the push stream rings for carol on the same token REST moved.
        $this->assertContains($id, $this->messageChanges('bob', $bobState)['created']);
        $this->assertContains($channelId, $this->jmapOk('carol', 'ChatChannel/changes', ['sinceState' => $carolChannels])['updated']);

        // A replay answers the stored message; nothing new is written.
        $replay = $this->messageSet('bob', ['create' => ['again' => [
            'channelId' => $channelId, 'id' => $id, 'body' => 'hello **world**',
        ]]]);
        $this->assertSame($id, $replay['created']['again']['id']);
        $this->assertSame($replay['oldState'], $replay['newState']);
        $this->assertCount(1, $this->asUser('bob')->getJson($this->messagesPath($channelId))->json('list'));
    }

    public function test_edit_reaction_and_destroy_are_author_rules_as_on_rest(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWrite' => true]]);
        $id = (string) Str::ulid();
        $this->messageSet('bob', ['create' => ['m1' => ['channelId' => $channelId, 'id' => $id, 'body' => 'first']]]);
        $state = $this->messageState('bob');

        $edit = $this->messageSet('bob', ['update' => [$id => ['body' => 'edited']]]);
        $this->assertSame('edited', $edit['updated'][$id]['body']);
        $this->assertNotNull($edit['updated'][$id]['editedAt']);

        // Anyone in the channel may react; a toggle twice takes it back.
        $react = $this->messageSet('carol', ['update' => [$id => ['toggleReaction' => '👍']]]);
        $this->assertSame([['emoji' => '👍', 'authors' => ['carol']]], $react['updated'][$id]['reactions']);
        $this->assertContains($id, $this->messageChanges('bob', $state)['updated']);
        $unreact = $this->messageSet('carol', ['update' => [$id => ['toggleReaction' => '👍']]]);
        $this->assertSame([], $unreact['updated'][$id]['reactions']);

        // Only the author edits or deletes.
        $this->assertSame('forbidden', $this->messageSet('carol', ['update' => [$id => ['body' => 'mine now']]])['notUpdated'][$id]['type']);
        $this->assertSame('forbidden', $this->messageSet('carol', ['destroy' => [$id]])['notDestroyed'][$id]['type']);

        $destroy = $this->messageSet('bob', ['destroy' => [$id]]);
        $this->assertSame([$id], $destroy['destroyed']);
        // A tombstone: the id keeps answering /get, deleted and empty.
        $got = $this->jmapOk('bob', 'ChatMessage/get', ['ids' => [$id]])['list'][0];
        $this->assertNotNull($got['deletedAt']);
        $this->assertSame('', $got['body']);
        $this->assertSame('invalidProperties', $this->messageSet('bob', ['update' => [$id => ['body' => 'back']]])['notUpdated'][$id]['type']);
    }

    public function test_a_non_member_cannot_write_into_or_learn_about_a_channel(): void
    {
        $channelId = $this->personalChannel('bob');
        $id = (string) Str::ulid();
        $this->messageSet('bob', ['create' => ['m1' => ['channelId' => $channelId, 'id' => $id, 'body' => 'private']]]);

        $set = $this->messageSet('dave', [
            'create' => ['m1' => ['channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => 'let me in']],
            'update' => [$id => ['toggleReaction' => '👀']],
            'destroy' => [$id],
        ]);
        $this->assertSame('notFound', $set['notCreated']['m1']['type']);
        $this->assertSame('notFound', $set['notUpdated'][$id]['type']);
        $this->assertSame('notFound', $set['notDestroyed'][$id]['type']);

        $channels = $this->channelSet('dave', [
            'update' => [$channelId => ['name' => 'Mine', 'readMarker' => ['lastReadTs' => '2026-12-28T10:00:00Z', 'lastReadUid' => $id]]],
            'destroy' => [$channelId],
        ]);
        $this->assertSame('notFound', $channels['notUpdated'][$channelId]['type']);
        $this->assertSame('notFound', $channels['notDestroyed'][$channelId]['type']);
        $this->assertSame([], $this->asUser('bob')->getJson($this->messagesPath($channelId))->json('list.0.reactions'));
    }

    public function test_create_checks_properties_like_the_rest_body(): void
    {
        $channelId = $this->personalChannel('bob');

        $set = $this->messageSet('bob', ['create' => [
            'noChannel' => ['id' => (string) Str::ulid(), 'body' => 'x'],
            'noBody' => ['channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => '   '],
            'noId' => ['channelId' => $channelId, 'body' => 'x'],
        ], 'update' => [
            'whatever' => ['authorId' => 'alice'],
        ]]);
        $this->assertSame(['channelId'], $set['notCreated']['noChannel']['properties']);
        $this->assertSame('invalidProperties', $set['notCreated']['noBody']['type']);
        $this->assertSame(['id'], $set['notCreated']['noId']['properties']);
        $this->assertSame(['authorId'], $set['notUpdated']['whatever']['properties']);
    }

    public function test_an_image_goes_up_as_a_blob_and_lands_in_the_channel_folder_once(): void
    {
        $channelId = $this->personalChannel('bob', ['carol' => ['mayWrite' => true]]);
        $blobId = $this->uploadBlob('carol', self::pngBytes(), 'image/png');
        $id = (string) Str::ulid();
        $create = ['channelId' => $channelId, 'id' => $id, 'body' => '', 'attachments' => [['blobId' => $blobId, 'name' => 'dot.png']]];

        $message = $this->messageSet('carol', ['create' => ['m1' => $create]])['created']['m1'];
        $this->assertCount(1, $message['attachments']);
        $nodeId = (string) $message['attachments'][0]['nodeId'];
        $this->assertSame('image/png', $message['attachments'][0]['type']);
        $this->assertNotNull($this->node($nodeId));
        $stored = JmapFileNode::query()->whereNull('deleted_at')->count();

        // Bob reads it from the channel, as with the REST upload.
        $this->asUser('bob')->get('/api/v1/files/content?id='.rawurlencode($nodeId))->assertOk();

        // A replay of the send does not store the image a second time.
        $this->assertSame($id, $this->messageSet('carol', ['create' => ['m1' => $create]])['created']['m1']['id']);
        $this->assertSame($stored, JmapFileNode::query()->whereNull('deleted_at')->count());

        // Someone else's blob is not the caller's upload.
        $foreign = $this->messageSet('bob', ['create' => ['m2' => [
            'channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => '', 'attachments' => [['blobId' => $blobId]],
        ]]]);
        $this->assertSame(['blobId'], $foreign['notCreated']['m2']['properties']);
    }

    public function test_channel_create_rename_read_marker_and_destroy(): void
    {
        $state = $this->channelState('bob');
        $channel = $this->channelSet('bob', ['create' => ['c1' => ['kind' => 'channel', 'name' => 'Launch', 'topic' => 'Ship it']]])['created']['c1'];
        $this->assertSame('Launch', $channel['name']);
        $this->assertSame('Ship it', $channel['topic']);
        $channelId = (string) $channel['id'];
        $this->assertContains($channelId, $this->jmapOk('bob', 'ChatChannel/changes', ['sinceState' => $state])['created']);

        $this->channelSet('bob', ['update' => [$channelId => ['shareWith' => ['carol' => ['mayWrite' => true]]]]]);
        $id = (string) Str::ulid();
        $this->messageSet('bob', ['create' => ['m1' => ['channelId' => $channelId, 'id' => $id, 'body' => 'for carol']]]);
        $this->assertSame(1, $this->channelOf('carol', $channelId)['unreadCount']);

        $read = $this->channelSet('carol', ['update' => [$channelId => ['readMarker' => [
            'lastReadTs' => gmdate('Y-m-d\TH:i:s\Z', time() + 60), 'lastReadUid' => $id,
        ]]]]);
        $this->assertSame(0, $read['updated'][$channelId]['unreadCount']);
        // The read marker is carol's own: no channel token moves for it.
        $this->assertSame($read['oldState'], $read['newState']);

        // A sharee renames only their own view; the owner topic stays.
        $this->assertSame('forbidden', $this->channelSet('carol', ['update' => [$channelId => ['topic' => 'Hijack']]])['notUpdated'][$channelId]['type']);
        $renamed = $this->channelSet('bob', ['update' => [$channelId => ['name' => 'Launch v2']]]);
        $this->assertSame('Launch v2', $renamed['updated'][$channelId]['name']);

        $this->assertSame([$channelId], $this->channelSet('bob', ['destroy' => [$channelId]])['destroyed']);
        $this->assertContains($channelId, $this->jmapOk('carol', 'ChatChannel/changes', ['sinceState' => $read['newState']])['destroyed']);
    }

    public function test_a_dm_is_found_or_created_from_either_side_and_stays_immutable(): void
    {
        $fromBob = $this->channelSet('bob', ['create' => ['dm' => ['kind' => 'dm', 'principal' => 'carol']]])['created']['dm'];
        $this->assertSame('dm', $fromBob['kind']);
        $fromCarol = $this->channelSet('carol', ['create' => ['dm' => ['kind' => 'dm', 'principal' => 'bob']]])['created']['dm'];
        $this->assertSame($fromBob['id'], $fromCarol['id']);

        $channelId = (string) $fromBob['id'];
        $this->assertArrayHasKey($channelId, $this->channelSet('bob', ['update' => [$channelId => ['name' => 'Renamed']]])['notUpdated']);
        $this->assertArrayHasKey($channelId, $this->channelSet('bob', ['destroy' => [$channelId]])['notDestroyed']);

        // An unknown person and oneself are refused on `principal`.
        $outsider = $this->channelSet('bob', ['create' => ['x' => ['kind' => 'dm', 'principal' => 'nobody'], 'me' => ['kind' => 'dm', 'principal' => 'bob']]]);
        $this->assertSame(['principal'], $outsider['notCreated']['x']['properties']);
        $this->assertSame(['principal'], $outsider['notCreated']['me']['properties']);
    }

    public function test_every_object_after_the_first_costs_one_rest_request(): void
    {
        $channelId = $this->personalChannel('bob');
        $key = md5(WgwApiRateLimiters::API.'user:bob');
        RateLimiter::clear($key);
        // The request itself spends the last hit; its first object rides on it.
        for ($i = 1; $i < WgwApiRateLimiters::API_REQUESTS_PER_MINUTE; $i++) {
            RateLimiter::hit($key, 60);
        }

        $set = $this->messageSet('bob', ['create' => [
            'first' => ['channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => 'one'],
            'second' => ['channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => 'two'],
        ]]);
        $this->assertArrayHasKey('first', $set['created']);
        $this->assertSame('rateLimit', $set['notCreated']['second']['type']);
        RateLimiter::clear($key);
    }

    public function test_the_write_budget_runs_across_the_set_calls_of_one_request(): void
    {
        $channelId = $this->personalChannel('bob');
        $key = md5(WgwApiRateLimiters::API.'user:bob');
        RateLimiter::clear($key);
        for ($i = 1; $i < WgwApiRateLimiters::API_REQUESTS_PER_MINUTE; $i++) {
            RateLimiter::hit($key, 60);
        }

        $create = fn (string $call): array => ['ChatMessage/set', ['accountId' => 'bob', 'create' => [
            $call => ['channelId' => $channelId, 'id' => (string) Str::ulid(), 'body' => $call],
        ]], $call];
        $response = $this->asUser('bob')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [$create('a'), $create('b')],
        ])->assertOk();

        $this->assertArrayHasKey('a', $response->json('methodResponses.0.1.created'));
        $this->assertSame('rateLimit', $response->json('methodResponses.1.1.notCreated.b.type'));
        RateLimiter::clear($key);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function messageSet(string $username, array $args): array
    {
        return $this->jmapOk($username, 'ChatMessage/set', $args);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function channelSet(string $username, array $args): array
    {
        return $this->jmapOk($username, 'ChatChannel/set', $args);
    }

    private function messageState(string $username): string
    {
        return (string) $this->jmapOk($username, 'ChatMessage/get', ['ids' => []])['state'];
    }

    private function channelState(string $username): string
    {
        return (string) $this->jmapOk($username, 'ChatChannel/get', ['ids' => []])['state'];
    }

    /**
     * @return array<string, mixed>
     */
    private function messageChanges(string $username, string $since): array
    {
        return $this->jmapOk($username, 'ChatMessage/changes', ['sinceState' => $since]);
    }

    /**
     * @return array<string, mixed>
     */
    private function channelOf(string $username, string $channelId): array
    {
        return $this->jmapOk($username, 'ChatChannel/get', ['ids' => [$channelId]])['list'][0];
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmapOk(string $username, string $method, array $args): array
    {
        $response = $this->jmap($username, $method, $args)->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        /** @var array<string, mixed> */
        return $response->json('methodResponses.0.1');
    }

    /**
     * @param  array<string, mixed>  $args
     * @return TestResponse<Response>
     */
    private function jmap(string $username, string $method, array $args): TestResponse
    {
        return $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [[$method, ['accountId' => $username, ...$args], 'c0']],
        ]);
    }
}
