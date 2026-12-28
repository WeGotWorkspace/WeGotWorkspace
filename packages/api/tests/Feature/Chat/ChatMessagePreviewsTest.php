<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Models\LinkPreviewImage;
use App\Services\Calendars\HostIpResolver;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\LinkPreviewTestImages;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Outside link previews on chat messages (#2492, chunk B): `previewIds` on
 * create resolve only from the sender's issued previews and only while the
 * body holds the URL; edits prune, deletes clear, every read shape carries
 * `previews`.
 */
final class ChatMessagePreviewsTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZB';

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
        Storage::fake('wgw_data');
        $this->app->instance(HostIpResolver::class, new FakeHostIpResolver);
        Http::preventStrayRequests();
        Http::fake(function ($request) {
            $url = (string) $request->url();
            if (str_starts_with($url, 'https://short.test/')) {
                return Http::response('', 302, ['Location' => 'https://site.test/landing']);
            }
            if (str_ends_with($url, '/cover.png')) {
                return Http::response(LinkPreviewTestImages::png(600, 315), 200);
            }
            if (str_ends_with($url, '/favicon.ico')) {
                return Http::response(LinkPreviewTestImages::ico(32), 200);
            }
            $path = (string) parse_url($url, PHP_URL_PATH);

            return Http::response(
                '<head><title>Title of '.$path.'</title><meta property="og:image" content="/cover.png"></head>',
                200,
                ['Content-Type' => 'text/html'],
            );
        });

        $this->channelId = (string) $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => 'General', 'kind' => 'channel',
        ])->assertCreated()->json('id');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$this->channelId, [
            'shareWith' => ['bob' => ['mayWriteAll' => true]],
        ])->assertOk();
    }

    public function test_a_sent_preview_reaches_every_reader_and_marks_its_images_used(): void
    {
        Carbon::setTestNow('2026-12-01 10:00:00');
        $preview = $this->issue('alice', 'https://site.test/a');
        Carbon::setTestNow('2026-12-01 10:30:00');

        $created = $this->send('alice', 'AA', 'look at https://site.test/a!', [$preview['id']])->json();

        $this->assertSame([$preview], $created['previews']);
        $this->assertSame(['id', 'url', 'title', 'siteName', 'image', 'icon'], array_keys($created['previews'][0]));
        $this->assertSame('2026-12-01 10:30:00', LinkPreviewImage::query()->findOrFail($preview['image']['id'])->last_used_at->format('Y-m-d H:i:s'));
        $this->assertSame('2026-12-01 10:30:00', LinkPreviewImage::query()->findOrFail($preview['icon']['id'])->last_used_at->format('Y-m-d H:i:s'));

        $listed = $this->asUser('bob')->getJson($this->messagesPath())->assertOk()->json('list.0.previews');
        $this->assertSame([$preview], $listed);
        $this->asUser('bob')->get('/api/v1/link-previews/images/'.$preview['image']['id'])->assertOk();
    }

    public function test_a_message_without_previews_keeps_the_same_round_trip_with_an_empty_list(): void
    {
        $created = $this->send('alice', 'AA', 'hello')->json();

        $this->assertSame([], $created['previews']);
        $this->assertSame([], $this->asUser('bob')->getJson($this->messagesPath())->json('list.0.previews'));
    }

    public function test_forged_foreign_and_malformed_ids_are_dropped_and_the_message_is_still_created(): void
    {
        $bobs = $this->issue('bob', 'https://site.test/a');

        $created = $this->send('alice', 'AA', 'https://site.test/a', [
            $bobs['id'],
            '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            'not-a-ulid',
        ])->json();

        $this->assertSame([], $created['previews']);
        $this->assertSame('https://site.test/a', $created['body']);
    }

    public function test_preview_ids_of_the_wrong_type_never_fail_the_message(): void
    {
        foreach (['AA' => 'not-an-array', 'AB' => [1, ['x'], null], 'AC' => null] as $suffix => $previewIds) {
            $this->asUser('alice')->postJson($this->messagesPath(), [
                'id' => $this->ulid($suffix), 'body' => 'https://site.test/a', 'previewIds' => $previewIds,
            ])->assertCreated()->assertJsonPath('previews', []);
        }
    }

    public function test_an_expired_id_is_dropped(): void
    {
        $preview = $this->issue('alice', 'https://site.test/a');
        $this->travel(61)->minutes();

        $this->assertSame([], $this->send('alice', 'AA', 'https://site.test/a', [$preview['id']])->json('previews'));
    }

    public function test_a_url_not_in_the_body_is_dropped(): void
    {
        $preview = $this->issue('alice', 'https://site.test/a');

        $this->assertSame([], $this->send('alice', 'AA', 'no link here', [$preview['id']])->json('previews'));
    }

    public function test_a_prefix_only_match_is_dropped(): void
    {
        $preview = $this->issue('alice', 'https://site.test');

        $this->assertSame([], $this->send('alice', 'AA', 'see https://site.test/other', [$preview['id']])->json('previews'));
    }

    public function test_the_body_match_is_normalized(): void
    {
        $preview = $this->issue('alice', 'https://Site.test:443/a#top');

        $this->assertCount(1, $this->send('alice', 'AA', '(https://site.test/a)', [$preview['id']])->json('previews'));
    }

    public function test_a_redirected_link_keeps_its_card(): void
    {
        $preview = $this->issue('alice', 'https://short.test/x');

        $this->assertSame('https://short.test/x', $preview['url']);
        $this->assertSame('Title of /landing', $preview['title']);
        $this->assertSame([$preview], $this->send('alice', 'AA', 'https://short.test/x', [$preview['id']])->json('previews'));
    }

    public function test_only_the_first_three_ids_are_read_and_one_url_gives_one_preview(): void
    {
        $previews = [];
        foreach (['a', 'b', 'c', 'd'] as $path) {
            $previews[] = $this->issue('alice', 'https://site.test/'.$path);
        }
        $again = $this->issue('alice', 'https://site.test/a');

        $four = $this->send('alice', 'AA', 'https://site.test/a https://site.test/b https://site.test/c https://site.test/d', array_column($previews, 'id'))->json('previews');
        $twice = $this->send('alice', 'AB', 'https://site.test/a', [$previews[0]['id'], $again['id']])->json('previews');

        $this->assertSame(['https://site.test/a', 'https://site.test/b', 'https://site.test/c'], array_column($four, 'url'));
        $this->assertSame([$previews[0]['id']], array_column($twice, 'id'));
    }

    public function test_an_edit_keeps_previews_whose_url_stays_and_drops_the_rest_without_fetching(): void
    {
        $a = $this->issue('alice', 'https://site.test/a');
        $b = $this->issue('alice', 'https://site.test/b');
        $id = $this->send('alice', 'AA', 'https://site.test/a and https://site.test/b', [$a['id'], $b['id']])->json('id');
        $sent = count(Http::recorded());

        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'only https://site.test/b now, and https://site.test/new'])
            ->assertOk()
            ->assertJsonPath('previews', [$b]);
        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'https://site.test/b typo fixed'])
            ->assertOk()
            ->assertJsonPath('previews', [$b]);
        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'no links'])
            ->assertOk()
            ->assertJsonPath('previews', []);

        $this->assertCount($sent, Http::recorded());
    }

    public function test_an_edit_that_only_drops_a_preview_reaches_the_changes_feed(): void
    {
        $a = $this->issue('alice', 'https://site.test/a');
        $id = $this->send('alice', 'AA', 'https://site.test/a', [$a['id']])->json('id');
        $state = $this->asUser('alice')->getJson('/api/v1/chat/messages/changes?channelId='.$this->channelId)->json('newState');

        $this->asUser('alice')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'gone'])->assertOk();

        $changes = $this->asUser('bob')->getJson('/api/v1/chat/messages/changes?channelId='.$this->channelId.'&since='.$state)->json();
        $this->assertContains($id, $changes['updated']);
    }

    public function test_delete_clears_the_previews(): void
    {
        $a = $this->issue('alice', 'https://site.test/a');
        $id = $this->send('alice', 'AA', 'https://site.test/a', [$a['id']])->json('id');

        $this->asUser('alice')->deleteJson('/api/v1/chat/messages/'.$id)->assertNoContent();

        $this->assertSame([], $this->asUser('bob')->getJson($this->messagesPath())->json('list.0.previews'));
    }

    public function test_jmap_chat_message_get_carries_the_same_previews(): void
    {
        $a = $this->issue('alice', 'https://site.test/a');
        $id = $this->send('alice', 'AA', 'https://site.test/a', [$a['id']])->json('id');
        $plain = $this->send('alice', 'AB', 'plain')->json('id');

        $list = $this->asUser('bob')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [['ChatMessage/get', ['accountId' => 'bob', 'ids' => [$id, $plain]], 'c0']],
        ])->assertOk()->json('methodResponses.0.1.list');

        $byId = array_column($list, 'previews', 'id');
        $this->assertSame([$a], $byId[$id]);
        $this->assertSame([], $byId[$plain]);
    }

    /**
     * @return array<string, mixed>
     */
    private function issue(string $username, string $url): array
    {
        return $this->asUser($username)->postJson('/api/v1/link-previews', ['url' => $url])->assertOk()->json();
    }

    /**
     * @param  list<string>|null  $previewIds
     */
    private function send(string $username, string $suffix, string $body, ?array $previewIds = null): TestResponse
    {
        $payload = ['id' => $this->ulid($suffix), 'body' => $body];
        if ($previewIds !== null) {
            $payload['previewIds'] = $previewIds;
        }

        return $this->asUser($username)->postJson($this->messagesPath(), $payload)->assertCreated();
    }

    private function messagesPath(): string
    {
        return '/api/v1/chat/channels/'.$this->channelId.'/messages';
    }

    private function ulid(string $suffix): string
    {
        return self::ULID_PREFIX.$suffix;
    }

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
