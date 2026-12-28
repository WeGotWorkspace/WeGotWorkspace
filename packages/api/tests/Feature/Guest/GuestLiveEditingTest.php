<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Models\CollabPeer;
use App\Models\FileVersion;
use App\Services\Collab\CollabTicketCodec;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Settings\SettingKeys;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Tests\Support\DriveTestFixtures;
use Tests\Support\RoomTestHelper;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840 chunk D: an invited guest (`gst-`, role `user`) edits a shared document live with the
 * access of their grant. They go through the same join, ticket and save checks as a member;
 * only the anonymous share-session role `guest` stays refused.
 */
final class GuestLiveEditingTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use SendsFramedCollaboration;

    private const DOC_PATH = '/users/bob/workspace/plan.md';

    private string $shareId = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        config(['app.url' => 'https://wgw.example.test']);
        $this->createDriveDirectory('/users/bob', 'workspace');
        $this->createDriveFile($this->userBearerToken(), '/users/bob/workspace', 'plan.md');
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.test:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        Mail::fake();
        $this->shareId = (string) $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::DOC_PATH,
            'kind' => 'member',
        ])->assertCreated()->json('data.id');
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_an_invited_editor_joins_with_a_write_ticket_and_saves(): void
    {
        [$username, $bearer] = $this->invitedGuest('gina@outside.example', 'Gina Outside', 'edit');

        $joined = $this->join($bearer, 'Gina Outside')->assertOk();
        $ticket = CollabTicketCodec::decodePayload((string) $joined->json('ticket'));
        $this->assertNotNull($ticket);
        $this->assertSame($username, $ticket['user']);
        $this->assertSame('write', $ticket['access']);

        $this->save($bearer, "# Plan\n\nEdited by Gina\n")->assertOk();
        $this->assertStringContainsString('Edited by Gina', (string) $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/files/collaboration?path='.urlencode(self::DOC_PATH))->assertOk()->getContent());
    }

    public function test_an_invited_viewer_gets_a_read_ticket_and_cannot_save(): void
    {
        [, $bearer] = $this->invitedGuest('hugo@outside.example', 'Hugo', 'view');

        $ticket = CollabTicketCodec::decodePayload((string) $this->join($bearer, 'Hugo')->assertOk()->json('ticket'));
        $this->assertNotNull($ticket);
        $this->assertSame('read', $ticket['access']);

        $this->save($bearer, "# Plan\n\nHugo was here\n")->assertForbidden();
    }

    public function test_after_the_grant_is_removed_the_guest_leaves_the_roster(): void
    {
        [$username, $bearer] = $this->invitedGuest('gina@outside.example', 'Gina Outside', 'edit');
        $guestPeer = $this->join($bearer, 'Gina Outside')->assertOk()->json('peerId');
        $bobPeer = $this->join($this->userBearerToken(), 'Bob')->assertOk()->json('peerId');
        $this->assertContains($username, $this->rosterUsers($bobPeer));

        $updatedAt = (string) $this->withBearer($this->userBearerToken())->shareJmap('GET', '/api/v1/files/shares/'.$this->shareId)->json('data.updatedAt');
        $this->withBearer($this->userBearerToken())->shareJmap('PATCH', '/api/v1/files/shares/'.$this->shareId, [
            'shareWith' => [$username => null],
            'updatedAt' => $updatedAt,
        ])->assertOk();

        // Within one poll: the guest's own poll is refused (their last grant is gone, so their
        // session ended: 401), and the owner's roster drops them.
        $this->assertContains($this->poll($bearer, (string) $guestPeer)->getStatusCode(), [401, 403]);
        $this->assertNotContains($username, $this->rosterUsers((string) $bobPeer));
        $this->assertFalse(CollabPeer::query()->where('owner_user', 'u:'.$username)->exists());
    }

    public function test_revoking_the_whole_share_drops_the_guest_from_the_room(): void
    {
        [$username, $bearer] = $this->invitedGuest('gina@outside.example', 'Gina Outside', 'edit');
        $guestPeer = (string) $this->join($bearer, 'Gina Outside')->assertOk()->json('peerId');
        $bobPeer = (string) $this->join($this->userBearerToken(), 'Bob')->assertOk()->json('peerId');
        $this->assertContains($username, $this->rosterUsers($bobPeer));

        $this->flushHeaders();
        $this->withBearer($this->userBearerToken())->shareJmap('DELETE', '/api/v1/files/shares/'.$this->shareId)->assertOk();

        // The share was the guest's only grant: the session ended, the peer left every room.
        $this->assertSame(401, $this->poll($bearer, $guestPeer)->getStatusCode());
        $this->assertNotContains($username, $this->rosterUsers($bobPeer));
        $this->assertFalse(CollabPeer::query()->where('owner_user', 'u:'.$username)->exists());
        $this->assertSame(401, $this->save($bearer, "# Plan\n\nafter revoke\n")->getStatusCode());
        $this->assertSame(401, $this->join($bearer, 'Gina Outside')->getStatusCode());
    }

    public function test_revoking_one_share_drops_the_guest_from_its_room_and_keeps_the_other(): void
    {
        $this->createDriveFile($this->userBearerToken(), '/users/bob/workspace', 'other.md');
        $this->flushHeaders();
        $otherShare = (string) $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/bob/workspace/other.md',
            'kind' => 'member',
        ])->assertCreated()->json('data.id');
        [$username, $bearer] = $this->invitedGuest('gina@outside.example', 'Gina Outside', 'edit');
        $this->flushHeaders();
        $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares/'.$otherShare.'/invites', [
            'email' => 'gina@outside.example',
            'access' => 'view',
        ])->assertCreated();
        $token = null;
        Mail::assertSent(OutboundMessageMail::class, function (OutboundMessageMail $mail) use (&$token): bool {
            preg_match('~#token=([a-f0-9]{64})~', $mail->outbound->textBody, $m);
            $token = $m[1] ?? $token;

            return true;
        });
        $this->flushHeaders();
        $this->postJson('/api/v1/auth/guest-invitations/accept', ['token' => $token])->assertOk()->assertJsonPath('username', $username);

        $guestPeer = (string) $this->join($bearer, 'Gina Outside')->assertOk()->json('peerId');
        $bobPeer = (string) $this->join($this->userBearerToken(), 'Bob')->assertOk()->json('peerId');

        $this->flushHeaders();
        $this->withBearer($this->userBearerToken())->shareJmap('DELETE', '/api/v1/files/shares/'.$this->shareId)->assertOk();

        // The session stays (another grant is live), so the guest is refused like a member
        // (403) and leaves this room on that poll; the other file still opens.
        $this->assertSame(403, $this->poll($bearer, $guestPeer)->getStatusCode());
        $this->assertNotContains($username, $this->rosterUsers($bobPeer));
        $this->assertContains($this->save($bearer, "# Plan\n\nafter revoke\n")->getStatusCode(), [403, 404]);
        $this->flushHeaders();
        $this->withBearer($bearer)->get('/api/v1/files/content?path='.urlencode('/users/bob/workspace/other.md'))->assertOk();
    }

    public function test_version_history_names_the_guest(): void
    {
        [$username, $bearer] = $this->invitedGuest('gina@outside.example', 'Gina Outside', 'edit');
        $this->save($bearer, "# Plan\n\nEdited by Gina\n")->assertOk();

        $version = FileVersion::query()->latest('opened_at')->first();
        $this->assertNotNull($version, 'the save recorded a version');
        $this->assertContains($username, [...($version->saved_by ?? []), ...($version->edited_by ?? [])]);

        app(FileNodeAccountSupport::class)->ensureAccountIndexed('bob');
        $node = app(FileNodeIndexService::class)->liveByKey(ltrim(self::DOC_PATH, '/'));
        $this->assertNotNull($node);
        $nodeId = (string) $node->node_id;
        $versions = (array) $this->withBearer($this->userBearerToken())->getJson('/api/v1/files/versions?nodeId='.$nodeId)->assertOk()->json('data.versions');
        // savedBy and editedBy are display names: the guest shows as the name they gave on accept.
        $names = array_merge(...array_map(static fn (array $v): array => [...$v['savedBy'], ...$v['editedBy']], $versions));
        $this->assertContains('Gina Outside', $names);
    }

    /** @return array{0: string, 1: string} username and bearer of the accepted guest */
    private function invitedGuest(string $email, string $name, string $access): array
    {
        Mail::fake();
        $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares/'.$this->shareId.'/invites', [
            'email' => $email,
            'access' => $access,
        ])->assertCreated();
        $token = null;
        Mail::assertSent(OutboundMessageMail::class, function (OutboundMessageMail $mail) use (&$token): bool {
            preg_match('~#token=([a-f0-9]{64})~', $mail->outbound->textBody, $m);
            $token = $m[1] ?? null;

            return true;
        });
        $this->assertIsString($token);
        $this->flushHeaders();
        $accepted = $this->postJson('/api/v1/auth/guest-invitations/accept', ['token' => $token, 'displayName' => $name])->assertOk();

        return [(string) $accepted->json('username'), (string) $accepted->json('access_token')];
    }

    private function roomId(): string
    {
        return RoomTestHelper::fileRoomId(self::DOC_PATH);
    }

    private function join(string $bearer, string $name): TestResponse
    {
        $this->flushHeaders();

        return $this->withBearer($bearer)->postJson('/api/v1/rooms/'.$this->roomId().'/participants', ['name' => $name]);
    }

    private function poll(string $bearer, string $peerId): TestResponse
    {
        $this->flushHeaders();

        return $this->withBearer($bearer)->getJson('/api/v1/rooms/'.$this->roomId().'/events?peerId='.$peerId.'&since=0');
    }

    /** @return list<string> */
    private function rosterUsers(string $bobPeer): array
    {
        $peers = (array) $this->poll($this->userBearerToken(), $bobPeer)->assertOk()->json('peers');

        return array_values(array_map(static fn (array $peer): string => (string) ($peer['user'] ?? ''), $peers));
    }

    private function save(string $bearer, string $markdown): TestResponse
    {
        $this->flushHeaders();

        return $this->withBearer($bearer)->putCollaboration('/api/v1/files/collaboration?path='.urlencode(self::DOC_PATH), $markdown);
    }
}
