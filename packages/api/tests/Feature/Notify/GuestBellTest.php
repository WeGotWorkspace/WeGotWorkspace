<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Notify\ExternalNotifications;
use App\Services\Notify\NotificationInboxMarkers;
use App\Services\Notify\NotificationReferencesRewrite;
use Tests\Support\DocsTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The bell after access ends, and the bell of someone from outside (Epic #2840): replies and
 * mentions on files they can still read, never a storage path, and nothing about a file once
 * its share is gone.
 */
final class GuestBellTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use GuestTestFixtures;
    use ThreadsOverJmap;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZC';

    private const PATH = '/users/bob/docs/plan.md';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_a_removed_commenter_hears_nothing_more_and_loses_the_old_rows(): void
    {
        $shareId = $this->shareWithAliceComment();
        $rootId = $this->ulid('BA');
        $this->commentAs('alice', $this->issueBearerTokenFor('alice'), $rootId, 'from alice');
        $this->replyAsBob($rootId, 'BB', 'first answer');
        $this->assertSame(1, $this->rowsFor('alice'));
        $marker = app(NotificationInboxMarkers::class)->markerFor('alice');

        $updatedAt = $this->asBob()->shareJmap('GET', '/api/v1/files/shares/'.$shareId)->assertOk()->json('data.updatedAt');
        $this->asBob()->shareJmap('PATCH', '/api/v1/files/shares/'.$shareId, [
            'shareWith' => ['alice' => null],
            'updatedAt' => $updatedAt,
        ])->assertOk();
        $this->assertSame(0, $this->rowsFor('alice'), 'old rows leave the bell');
        $this->assertGreaterThan($marker, app(NotificationInboxMarkers::class)->markerFor('alice'), 'an open bell refetches');

        $this->replyAsBob($rootId, 'BC', 'secret plans');
        $this->assertSame(0, $this->rowsFor('alice'), 'no new rows');
    }

    public function test_a_removed_reader_loses_the_mention_row(): void
    {
        $shareId = $this->shareWithAliceComment();
        $this->bobThreads()->createDocThread(self::PATH, [
            'id' => $this->ulid('FA'),
            'kind' => 'comment',
            'body' => 'hey @alice look',
            'anchorText' => 'Plan',
        ])->assertSucceeded();
        $mentions = fn (): int => Notification::query()
            ->where('principal', 'alice')->where('action', 'mentioned')->count();
        $this->assertSame(1, $mentions());

        $updatedAt = $this->asBob()->shareJmap('GET', '/api/v1/files/shares/'.$shareId)->assertOk()->json('data.updatedAt');
        $this->asBob()->shareJmap('PATCH', '/api/v1/files/shares/'.$shareId, [
            'shareWith' => ['alice' => null],
            'updatedAt' => $updatedAt,
        ])->assertOk();

        $this->assertSame(0, $mentions());
    }

    public function test_revoking_the_share_clears_the_rows_about_it(): void
    {
        $shareId = $this->shareWithAliceComment();
        $rootId = $this->ulid('CA');
        $this->commentAs('alice', $this->issueBearerTokenFor('alice'), $rootId, 'from alice');
        $this->replyAsBob($rootId, 'CB', 'answer');
        $this->assertSame(1, $this->rowsFor('alice'));

        $this->asBob()->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertSuccessful();

        $this->assertSame(0, $this->rowsFor('alice'));
    }

    public function test_revoking_a_folder_share_clears_the_rows_about_files_inside(): void
    {
        $shareId = (string) $this->asBob()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/bob/docs',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated()->json('data.id');
        $rootId = $this->ulid('GA');
        $this->commentAs('alice', $this->issueBearerTokenFor('alice'), $rootId, 'from alice');
        $this->replyAsBob($rootId, 'GB', 'answer');
        $this->assertSame(1, $this->rowsFor('alice'));
        $this->assertSame(1, Notification::query()->where('principal', 'alice')->where('action', 'shared')->count());

        $this->asBob()->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertSuccessful();

        $this->assertSame(0, $this->rowsFor('alice'));
        $this->assertSame(0, Notification::query()->where('principal', 'alice')->count());
        $this->assertSame(1, Notification::query()->where('principal', 'bob')->count(), 'the owner keeps his');
    }

    public function test_revoking_the_share_clears_rows_written_before_references_once_migrated(): void
    {
        $shareId = $this->shareWithAliceComment();
        $rootId = $this->ulid('HA');
        $this->commentAs('alice', $this->issueBearerTokenFor('alice'), $rootId, 'from alice');
        $this->replyAsBob($rootId, 'HB', 'answer');
        // A row as it was stored before #3034: the path and the text, no node. The
        // migration of #3034 rewrites it to point at the node, which the sweep follows.
        Notification::query()->where('principal', 'alice')->update(['navigate' => '/docs', 'data' => json_encode([
            'actor' => 'Bob', 'path' => self::PATH, 'fileName' => 'plan.md', 'snippet' => 'answer', 'threadId' => $rootId,
            'messageId' => $rootId, 'kind' => 'comment', 'isReply' => true,
        ], JSON_THROW_ON_ERROR)]);
        app(NotificationReferencesRewrite::class)->run();
        $this->assertNotNull(Notification::query()->where('principal', 'alice')->first()?->data['nodeId'] ?? null);

        $this->asBob()->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertSuccessful();

        $this->assertSame(0, $this->rowsFor('alice'));
    }

    public function test_a_guest_reply_row_carries_no_path(): void
    {
        $guest = $this->guestOnShare();
        $token = $this->guestBearerToken($guest);
        $rootId = $this->ulid('DA');
        $this->commentAs($guest->username, $token, $rootId, 'from outside');
        $this->replyAsBob($rootId, 'DB', 'thanks');

        $rows = $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk()->json('list');
        $this->assertCount(1, $rows);
        $row = $rows[0];
        $this->assertSame('Bob replied on plan.md', $row['title']);
        $this->assertSame('plan.md', $row['data']['fileName'] ?? null);
        $this->assertArrayNotHasKey('path', $row['data']);
        $this->assertNull($row['groupSlug']);
        $this->assertNull($row['projectId']);
        $this->assertStringNotContainsString('bob', (string) $row['navigate']);
        $this->assertStringNotContainsString('file=', (string) $row['navigate']);

        // The stored row keeps the file's node, so revoking still finds it.
        $stored = Notification::query()->where('principal', $guest->username)->firstOrFail();
        $this->assertArrayNotHasKey('path', $stored->data ?? []);
        $node = JmapFileNode::query()->where('storage_key', ltrim(self::PATH, '/'))->whereNull('deleted_at')->firstOrFail();
        $this->assertSame($node->node_id, $stored->data['nodeId'] ?? null);
    }

    public function test_a_colleague_row_keeps_its_path(): void
    {
        $this->shareWithAliceComment();
        $rootId = $this->ulid('EA');
        $this->commentAs('alice', $this->issueBearerTokenFor('alice'), $rootId, 'from alice');
        $this->replyAsBob($rootId, 'EB', 'answer');

        $rows = $this->withBearer($this->issueBearerTokenFor('alice'))
            ->getJson('/api/v1/notifications')->assertOk()->json('list');
        $this->assertSame(self::PATH, $rows[0]['data']['path'] ?? null);
    }

    public function test_a_guest_gets_only_replies_and_mentions(): void
    {
        $guest = $this->guestOnShare();
        $bell = app(ExternalNotifications::class);

        $this->assertTrue($bell->allows($guest->username, 'docs', 'thread_activity'));
        $this->assertTrue($bell->allows($guest->username, 'docs', 'mentioned'));
        $this->assertTrue($bell->allows($guest->username, 'sheets', 'mentioned'));
        // A Project collaborator is mentioned in their Project channel (#2841). A mention reaches
        // only the channel's roster, so a guest on a file share alone is never mentioned.
        $this->assertTrue($bell->allows($guest->username, 'chat', 'mentioned'));
        foreach ([['docs', 'shared'], ['calendar', 'invite'], ['tasks', 'assigned'], ['chat', 'message_posted'], ['meet', 'started']] as [$domain, $action]) {
            $this->assertFalse($bell->allows($guest->username, $domain, $action), $domain.'.'.$action);
            $this->assertTrue($bell->allows('alice', $domain, $action), 'a colleague: '.$domain.'.'.$action);
        }
    }

    private function guestOnShare(): GuestIdentity
    {
        $guest = $this->seedGuest();
        $this->shareWithAliceComment();
        // Accepting an invite turns its grant into exactly this user grant (GuestInvitationAccept).
        $this->assertSame(1, DriveShareGrant::query()->where('grantee_user', 'alice')
            ->update(['grantee_user' => $guest->username]));

        return $guest;
    }

    private function shareWithAliceComment(): string
    {
        return (string) $this->asBob()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated()->json('data.id');
    }

    private function commentAs(string $account, string $token, string $rootId, string $body): void
    {
        $this->threadsAs($account, $token)->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ])->assertSucceeded();
    }

    private function replyAsBob(string $rootId, string $suffix, string $body): void
    {
        $this->bobThreads()->replyDocThread(self::PATH, $rootId, [
            'id' => $this->ulid($suffix),
            'body' => $body,
        ])->assertSucceeded();
    }

    private function rowsFor(string $principal): int
    {
        return Notification::query()
            ->where('principal', $principal)
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count();
    }

    private function ulid(string $suffix): string
    {
        return self::ULID_PREFIX.$suffix;
    }

    private function asBob(): static
    {
        return $this->withBearer($this->userBearerToken());
    }

    private function bobThreads(): ThreadsJmapClient
    {
        return $this->threadsAs('bob', $this->userBearerToken());
    }
}
