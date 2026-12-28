<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Facades\DB;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Chat notifications keep references, not text (#3034, chunk B1): the row
 * stores the message and channel ids and the author's username; the bell and
 * Web Push word it from the message as it is now, as the reader may see it.
 */
final class ChatNotificationReferencesTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZC';

    private const SENTINEL = 'Sentinel-7f3c';

    /** @var array<string, string> */
    private array $bearerTokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice '.self::SENTINEL);
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('carol', displayName: 'Carol');
        $this->seedSharedTeamForEveryone();
    }

    /**
     * The channel's name is checked by key, not by the sentinel: the channel
     * id is a slug of its name, and that id is the reference.
     */
    public function test_a_chat_row_holds_no_text_from_the_message_the_channel_or_the_author(): void
    {
        $channelId = $this->channel('Planning');
        $this->postMessage($channelId, 'AA', 'hello '.self::SENTINEL.' team', ['bob']);

        $rows = Notification::query()->whereIn('principal', ['bob', 'carol'])->get();
        $this->assertCount(2, $rows);
        foreach ($rows as $row) {
            $this->assertStringNotContainsString(
                strtolower(self::SENTINEL),
                strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
                $row->action.' row for '.$row->principal,
            );
            $this->assertNull($row->body);
            $this->assertIsArray($row->data);
            $this->assertArrayNotHasKey('channelName', $row->data);
            $this->assertArrayNotHasKey('snippet', $row->data);
            $this->assertArrayNotHasKey('actor', $row->data);
            $this->assertSame('alice', $row->data['actorUsername'] ?? null);
            $this->assertIsString($row->data['messageId'] ?? null);
        }
        $this->assertSame('New chat message', $rows->firstWhere('principal', 'carol')?->title);
        $this->assertSame('You were mentioned in chat', $rows->firstWhere('principal', 'bob')?->title);
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $channelId = $this->channel('General');
        $this->postMessage($channelId, 'AB', 'hey @bob please look', ['bob']);
        $this->postMessage($channelId, 'AC', 'hello team');

        $carol = $this->inbox('carol')[0];
        $this->assertSame('Alice '.self::SENTINEL.' sent a message in #general', $carol['title']);
        $this->assertSame('hello team', $carol['body']);
        $this->assertSame('Alice '.self::SENTINEL, $carol['data']['actor']);
        $this->assertSame('alice', $carol['data']['actorUsername']);
        $this->assertSame('General', $carol['data']['channelName']);
        $this->assertSame('hello team', $carol['data']['snippet']);
        $this->assertSame($channelId, $carol['data']['channelUri']);

        $bob = $this->inbox('bob');
        $mention = collect($bob)->firstWhere('action', 'mentioned');
        $this->assertSame('Alice '.self::SENTINEL.' mentioned you in #general', $mention['title']);
        $this->assertSame('hey @bob please look', $mention['body']);
        $this->assertSame(['bob'], $mention['data']['mentions']);

        $push = app(VapidPushService::class)->pushPayload($this->row('carol', 'message_posted'));
        $this->assertSame('Alice '.self::SENTINEL.' sent a message in #general', $push['title']);
        $this->assertSame('hello team', $push['body']);
        $this->assertSame('hello team', $push['data']['snippet'] ?? null);
    }

    public function test_a_direct_message_reads_as_before(): void
    {
        $dmId = (string) $this->asUser('alice')->postJson('/api/v1/chat/dms', ['principal' => 'bob'])
            ->assertOk()->json('id');
        $this->postMessage($dmId, 'AD', 'ping');

        $bob = $this->inbox('bob')[0];
        $this->assertSame('Alice '.self::SENTINEL.' sent you a direct message', $bob['title']);
        $this->assertSame('ping', $bob['body']);
        $this->assertTrue($bob['data']['isDm']);
    }

    public function test_an_edited_message_shows_its_current_text(): void
    {
        $channelId = $this->channel('General');
        $messageId = $this->postMessage($channelId, 'AE', 'first draft');
        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$messageId, ['body' => 'final words'])
            ->assertOk();

        $this->assertSame('final words', $this->inbox('carol')[0]['body']);
    }

    public function test_each_request_reads_the_source_again(): void
    {
        $channelId = $this->channel('General');
        $messageId = $this->postMessage($channelId, 'AJ', 'before');
        $this->assertSame('before', $this->asUser('carol')->getJson('/api/v1/notifications')->json('list.0.body'));

        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$messageId, ['body' => 'after'])->assertOk();

        $this->assertSame('after', $this->asUser('carol')->getJson('/api/v1/notifications')->json('list.0.body'));
        $id = (string) $this->asUser('carol')->getJson('/api/v1/notifications')->json('list.0.id');
        $this->asUser('alice')->deleteJson('/api/v1/chat/messages/'.$messageId)->assertNoContent();
        $this->assertNull($this->asUser('carol')->postJson('/api/v1/notifications/'.$id.'/ack')->assertOk()->json('body'));
    }

    public function test_a_deleted_message_shows_the_neutral_line(): void
    {
        $channelId = $this->channel('General');
        $messageId = $this->postMessage($channelId, 'AF', 'oops');
        $this->asUser('alice')->deleteJson('/api/v1/chat/messages/'.$messageId)->assertNoContent();

        $item = $this->inbox('carol')[0];
        $this->assertSame('New chat message', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);

        $push = app(VapidPushService::class)->pushPayload($this->row('carol', 'message_posted'));
        $this->assertSame('New chat message', $push['title']);
        $this->assertSame('', $push['body']);
        $this->assertNull($push['data']);
    }

    public function test_a_reader_removed_from_the_channel_sees_the_neutral_line(): void
    {
        $channelId = $this->channel('General');
        $this->postMessage($channelId, 'AG', 'secret plans');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$channelId, [
            'shareWith' => ['carol' => null],
        ])->assertOk();

        $item = $this->inbox('carol')[0];
        $this->assertSame('New chat message', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $channelId = $this->channel('General');
        $this->postMessage($channelId, 'AH', 'current text');
        Notification::query()->where('principal', 'carol')->update(['data' => json_encode([
            'actor' => 'Alice', 'actorUsername' => 'alice', 'channelKind' => 'channel',
            'channelName' => 'General', 'channelUri' => $channelId, 'snippet' => 'text from back then',
            'attachmentCount' => 0, 'fileCount' => 0, 'isDm' => false,
        ], JSON_THROW_ON_ERROR)]);

        $item = $this->inbox('carol')[0];
        $this->assertSame('Alice sent a message in #general', $item['title']);
        $this->assertSame('text from back then', $item['body']);
    }

    public function test_an_inbox_about_many_channels_resolves_in_few_queries(): void
    {
        for ($n = 0; $n < 20; $n++) {
            $channelId = $this->channel('Room '.$n);
            $this->postMessage($channelId, sprintf('%02d', $n), 'message '.$n);
        }
        $token = $this->issueBearerTokenFor('carol');
        // The first read also creates the reader's default Team channels.
        $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk();
        $this->app->forgetScopedInstances();

        DB::enableQueryLog();
        $list = $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk()->json('list');
        $queries = count(DB::getQueryLog());
        DB::disableQueryLog();

        $this->assertCount(20, $list);
        $this->assertSame('message 19', $list[0]['body']);
        $this->assertLessThanOrEqual(25, $queries);
    }

    private function channel(string $name): string
    {
        $channelId = (string) $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => $name, 'kind' => 'channel',
        ])->assertCreated()->json('id');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$channelId, [
            'shareWith' => [
                'bob' => ['mayWriteAll' => true],
                'carol' => ['mayWriteAll' => true],
            ],
        ])->assertOk();

        return $channelId;
    }

    /**
     * @param  list<string>  $mentions
     */
    private function postMessage(string $channelId, string $suffix, string $body, array $mentions = []): string
    {
        return (string) $this->asUser('alice')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', [
            'id' => self::ULID_PREFIX.$suffix,
            'body' => $body,
            'mentions' => array_map(static fn (string $id): array => ['id' => $id, 'displayName' => ucfirst($id)], $mentions),
        ])->assertCreated()->json('id');
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    private function row(string $principal, string $action): Notification
    {
        $this->app->forgetScopedInstances();
        $row = Notification::query()->where('principal', $principal)->where('action', $action)->orderByDesc('id')->first();
        $this->assertNotNull($row);

        return $row;
    }

    private function asUser(string $username)
    {
        $this->bearerTokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->bearerTokens[$username]);
    }
}
