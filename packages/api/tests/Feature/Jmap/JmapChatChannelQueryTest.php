<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * ChatChannel/query (#3218, paging rule #3134): the channels ChatChannel/get
 * reads, one page at a time with `position`/`limit` in and `total` out.
 * Access answers are pinned in ChatOwnershipTest and JmapChatSetGuestTest.
 */
final class JmapChatChannelQueryTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('carol', displayName: 'Carol');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    public function test_pages_every_channel_in_name_order_with_the_total(): void
    {
        foreach (['delta', 'Alpha', 'charlie', 'Bravo', 'echo', '9', '10'] as $name) {
            $this->createChannel('alice', $name);
        }
        $all = $this->ok('alice', 'ChatChannel/get', ['ids' => null])['list'];
        // Text order, not numeric: "10" before "9".
        usort($all, static fn (array $a, array $b): int => strcmp(mb_strtolower($a['name']), mb_strtolower($b['name'])) ?: strcmp($a['id'], $b['id']));
        $expected = array_column($all, 'id');
        $this->assertGreaterThanOrEqual(5, count($expected));

        $listed = [];
        $queryState = null;
        for ($position = 0; $position < count($expected); $position += 2) {
            $page = $this->ok('alice', 'ChatChannel/query', ['position' => $position, 'limit' => 2]);
            $this->assertSame(count($expected), $page['total']);
            $this->assertSame($position, $page['position']);
            $this->assertSame(2, $page['limit']);
            $this->assertFalse($page['canCalculateChanges']);
            $this->assertLessThanOrEqual(2, count($page['ids']));
            $queryState ??= $page['queryState'];
            $this->assertSame($queryState, $page['queryState'], 'the listing did not change between pages');
            array_push($listed, ...$page['ids']);
        }
        $this->assertSame($expected, $listed);
        $names = array_column($all, 'name');
        $this->assertLessThan(array_search('9', $names, true), array_search('10', $names, true));

        $past = $this->ok('alice', 'ChatChannel/query', ['position' => count($expected) + 3, 'limit' => 2]);
        $this->assertSame([[], count($expected)], [$past['ids'], $past['total']]);
    }

    public function test_one_request_reads_a_page_and_its_channels_by_reference(): void
    {
        foreach (['one', 'two', 'three'] as $name) {
            $this->createChannel('alice', $name);
        }
        $response = $this->jmap('alice', [
            ['ChatChannel/query', ['accountId' => 'alice', 'position' => 0, 'limit' => 2], 'q'],
            ['ChatChannel/get', ['accountId' => 'alice', '#ids' => ['resultOf' => 'q', 'name' => 'ChatChannel/query', 'path' => '/ids']], 'g'],
            ['ChatChannel/query', ['accountId' => 'alice', 'position' => -1, 'limit' => 5], 'last'],
        ])->assertOk();

        $ids = $response->json('methodResponses.0.1.ids');
        $this->assertCount(2, $ids);
        $this->assertSame($ids, array_column($response->json('methodResponses.1.1.list'), 'id'));
        $total = $response->json('methodResponses.0.1.total');
        // RFC 8620 §5.5: a negative position counts from the end.
        $this->assertSame($total - 1, $response->json('methodResponses.2.1.position'));
        $this->assertCount(1, $response->json('methodResponses.2.1.ids'));
    }

    public function test_query_state_moves_with_the_listing_not_with_messages(): void
    {
        $channelId = $this->createChannel('alice', 'Busy');
        $before = $this->ok('alice', 'ChatChannel/query', [])['queryState'];
        $channelState = $this->ok('alice', 'ChatChannel/get', ['ids' => []])['state'];

        $this->asUser('alice')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', [
            'id' => '01J6Y6M0R2V9GKJ4W1T8Q3ZBAA', 'body' => 'hello',
        ])->assertCreated();
        $this->assertNotSame($channelState, $this->ok('alice', 'ChatChannel/get', ['ids' => []])['state']);
        $this->assertSame($before, $this->ok('alice', 'ChatChannel/query', [])['queryState'], 'a message does not shift any page');

        $this->createChannel('alice', 'Another');
        $this->assertNotSame($before, $this->ok('alice', 'ChatChannel/query', [])['queryState']);
    }

    public function test_filters_on_kind_and_room(): void
    {
        $channelId = $this->createChannel('alice', 'Planning');
        $meeting = $this->asUser('alice')
            ->postJson('/api/v1/chat/channels', ['name' => 'Standup', 'kind' => 'meeting'])
            ->assertCreated()->json();
        $dm = $this->asUser('alice')->postJson('/api/v1/chat/dms', ['principal' => 'bob'])->json('id');

        $kinds = [];
        foreach (['channel', 'meeting', 'dm'] as $kind) {
            $page = $this->ok('alice', 'ChatChannel/query', ['filter' => ['kind' => $kind]]);
            $this->assertSame(count($page['ids']), $page['total']);
            $kinds[$kind] = $page['ids'];
        }
        $this->assertContains($channelId, $kinds['channel']);
        $this->assertSame([$meeting['id']], $kinds['meeting']);
        $this->assertSame([$dm], $kinds['dm']);
        $this->assertSame([], array_intersect($kinds['channel'], $kinds['dm'], $kinds['meeting']));

        // The invite link resolves a room code, a channel id or a public id to one channel.
        $room = fn (string $value): array => $this->ok('alice', 'ChatChannel/query', ['filter' => ['room' => $value], 'limit' => 1])['ids'];
        $this->assertSame([$meeting['id']], $room(strtoupper((string) $meeting['guestRoomCode'])));
        $this->assertSame([$channelId], $room($channelId));
        $this->assertSame([$channelId], $room(substr($channelId, strlen('chat-'))));
        $this->assertSame([], $room('no-such-room'));
        // Combined conditions all apply.
        $this->assertSame([], $this->ok('alice', 'ChatChannel/query', ['filter' => ['room' => $channelId, 'kind' => 'dm']])['ids']);
    }

    public function test_rejects_sort_bad_filters_bad_windows_and_query_changes(): void
    {
        $response = $this->jmap('alice', [
            ['ChatChannel/query', ['accountId' => 'alice', 'sort' => [['property' => 'name']]], 'c0'],
            ['ChatChannel/query', ['accountId' => 'alice', 'filter' => ['inChannel' => 'x']], 'c1'],
            ['ChatChannel/query', ['accountId' => 'alice', 'filter' => ['kind' => 'group']], 'c2'],
            ['ChatChannel/query', ['accountId' => 'alice', 'filter' => ['room' => ' ']], 'c3'],
            ['ChatChannel/query', ['accountId' => 'alice', 'limit' => 0], 'c4'],
            ['ChatChannel/query', ['accountId' => 'alice', 'position' => '1'], 'c5'],
            ['ChatChannel/queryChanges', ['accountId' => 'alice', 'sinceQueryState' => 'q0'], 'c6'],
        ])->assertOk();

        $types = ['unsupportedSort', 'unsupportedFilter', 'invalidArguments', 'invalidArguments', 'invalidArguments', 'invalidArguments', 'cannotCalculateChanges'];
        foreach ($types as $index => $type) {
            $response->assertJsonPath("methodResponses.{$index}.0", 'error');
            $response->assertJsonPath("methodResponses.{$index}.1.type", $type);
        }
        $this->assertStringContainsString('ordered by name, then id', (string) $response->json('methodResponses.0.1.description'));
    }

    public function test_lists_and_counts_only_what_get_reads(): void
    {
        $private = $this->createChannel('alice', 'Private');
        $page = $this->ok('carol', 'ChatChannel/query', ['position' => 0, 'limit' => 50]);
        $readable = array_column($this->ok('carol', 'ChatChannel/get', ['ids' => null])['list'], 'id');

        $this->assertEqualsCanonicalizing($readable, $page['ids']);
        $this->assertSame(count($readable), $page['total']);
        $this->assertNotContains($private, $page['ids']);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function ok(string $username, string $method, array $args): array
    {
        $response = $this->jmap($username, [[$method, ['accountId' => $username, ...$args], 'c0']])->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        /** @var array<string, mixed> */
        return $response->json('methodResponses.0.1');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmap(string $username, array $methodCalls): TestResponse
    {
        return $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => $methodCalls,
        ]);
    }

    private function createChannel(string $username, string $name): string
    {
        return (string) $this->asUser($username)
            ->postJson('/api/v1/chat/channels', ['name' => $name, 'kind' => 'channel'])
            ->assertCreated()
            ->json('id');
    }

    private function asUser(string $username): self
    {
        return $this->withBearer($this->issueBearerTokenFor($username));
    }
}
