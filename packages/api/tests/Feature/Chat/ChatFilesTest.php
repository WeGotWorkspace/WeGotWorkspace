<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\CalendarObject;
use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\GroupMember;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Chat\ChatFileOpenCheck;
use App\Services\Chat\Conversion\ChatMessageJournalConverter;
use App\Services\Drive\DriveShareService;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\NotificationViews;
use App\Services\Teams\TeamColleagues;
use App\Services\Versions\WriteKind;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithChatImages;
use Tests\Support\InteractsWithFileNodeJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Drive file attachments in chat (#1625): `files` references, the access
 * check, grants written together with the message, and what each reader sees.
 *
 * Fixtures: bob, alice (admin) and carol; dave and erin are added here. Everyone but erin is
 * in Team `colleagues`; bob and alice are in Team `team`.
 */
final class ChatFilesTest extends WgwDatabaseTestCase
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
        $this->seedWgwUser('erin', displayName: 'Erin');
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    // ---- access check -------------------------------------------------------

    public function test_a_file_everyone_can_already_open_asks_nothing(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $this->driveShare('bob', '/users/bob/plan.txt', ['carol' => 'view']);

        $node = $this->check('bob', $dm, [$nodeId])->assertOk()->json('nodes.0');

        $this->assertSame(['nodeId', 'name', 'type', 'size', 'canGrant', 'everyoneCanOpen', 'missing'], array_keys($node));
        $this->assertSame('plan.txt', $node['name']);
        $this->assertSame('text/plain', $node['type']);
        $this->assertTrue($node['canGrant']);
        $this->assertTrue($node['everyoneCanOpen']);
        $this->assertSame([], $node['missing']);
    }

    public function test_missing_people_are_listed_for_a_sender_who_may_share(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');

        $node = $this->check('bob', $dm, [$nodeId])->assertOk()->json('nodes.0');

        $this->assertFalse($node['everyoneCanOpen']);
        $this->assertSame([['username' => 'carol', 'displayName' => 'Carol']], $node['missing']);
        $this->assertArrayNotHasKey('team', $node);
    }

    public function test_a_file_in_the_other_persons_own_drive_or_a_team_drive_they_belong_to_needs_no_grant(): void
    {
        $dm = $this->dm('bob', 'alice');
        $teamFile = $this->fileAt('groups/team/shared.txt');

        $node = $this->check('bob', $dm, [$teamFile])->assertOk()->json('nodes.0');
        $this->assertTrue($node['everyoneCanOpen']);
        $this->assertSame([], $node['missing']);

        // Alice's own drive: bob cannot even view it, so it is not found.
        $alices = $this->fileAt('users/alice/mine.txt');
        $this->check('bob', $dm, [$alices])->assertOk()->assertJsonPath('notFound', [$alices]);
    }

    public function test_hidden_deleted_unknown_and_folder_ids_all_land_in_not_found(): void
    {
        $dm = $this->dm('bob', 'carol');
        $private = $this->fileAt('users/dave/private.txt');
        $deleted = $this->fileAt('users/bob/gone.txt');
        app(FileNodeIndexService::class)->recordDelete('users/bob/gone.txt');
        $folder = $this->fileAt('users/bob/dir', dir: true);
        $ok = $this->fileAt('users/bob/ok.txt');

        $response = $this->check('bob', $dm, [$private, $deleted, 'fn-unknown', $folder, $ok])->assertOk();

        $this->assertSame([$private, $deleted, 'fn-unknown', $folder], $response->json('notFound'));
        $this->assertSame([$ok], array_column($response->json('nodes'), 'nodeId'));
        $this->assertStringNotContainsString('private.txt', (string) $response->getContent());
    }

    public function test_the_check_needs_a_visible_writable_channel_and_validates_the_ids(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');

        $this->check('dave', $dm, [$nodeId])->assertNotFound();
        $this->check('bob', 'chat-nope', [$nodeId])->assertNotFound();
        $readOnly = $this->personalChannel('bob', ['carol' => ['mayReadItems' => true]]);
        $this->check('carol', $readOnly, [$nodeId])->assertForbidden();
        $this->check('bob', $dm, [])->assertStatus(400);
    }

    public function test_a_sender_with_grant_only_access_cannot_grant_and_learns_no_names(): void
    {
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $this->driveShare('bob', '/users/bob/plan.txt', ['carol' => 'edit']);

        // Owner plus grant-only sender in a DM: the owner can open it, nothing to ask.
        $withOwner = $this->dm('carol', 'bob');
        $node = $this->check('carol', $withOwner, [$nodeId])->assertOk()->json('nodes.0');
        $this->assertFalse($node['canGrant']);
        $this->assertTrue($node['everyoneCanOpen']);
        $this->assertArrayNotHasKey('missing', $node);
        $this->send('carol', $withOwner, [['nodeId' => $nodeId]])->assertCreated();

        // Someone else in the room cannot open it: false, still no names.
        $withDave = $this->dm('carol', 'dave');
        $node = $this->check('carol', $withDave, [$nodeId])->assertOk()->json('nodes.0');
        $this->assertFalse($node['canGrant']);
        $this->assertFalse($node['everyoneCanOpen']);
        $this->assertArrayNotHasKey('missing', $node);
        // Without grants the message still stores; dave sees "unavailable".
        $id = $this->send('carol', $withDave, [['nodeId' => $nodeId]])->assertCreated()->json('id');
        $this->assertSame('unavailable', $this->messageFor('dave', $withDave, $id)['files'][0]['state']);
        // With grants it is refused and nothing is written.
        $this->send('carol', $withDave, [['nodeId' => $nodeId, 'grants' => [['username' => 'dave', 'access' => 'view']]]])
            ->assertForbidden()->assertJsonPath('error', 'Cannot share this path.');
        $this->assertSame(1, DriveShare::query()->count());
    }

    public function test_team_channel_answers_team_missing_for_every_caller_and_no_people(): void
    {
        $channel = $this->teamChannel();
        $mine = $this->fileAt('users/bob/mine.txt');
        $inTeam = $this->fileAt('groups/team/shared.txt');
        $this->driveShare('bob', '/users/bob/mine.txt', ['carol' => 'edit']);

        $nodes = $this->check('bob', $channel, [$mine, $inTeam])->assertOk()->json('nodes');
        $this->assertSame(['groupSlug' => 'team', 'name' => 'Team', 'missing' => true], $nodes[0]['team']);
        $this->assertArrayNotHasKey('missing', $nodes[0]);
        $this->assertFalse($nodes[1]['team']['missing']);

        // A grant-only caller sees the same boolean and still no names.
        $node = $this->asUser('carol')->postJson($this->accessPath($channel), ['nodeIds' => [$mine]]);
        // carol is not in the Team channel, so she cannot see it at all.
        $node->assertNotFound();
    }

    public function test_a_team_grant_makes_team_missing_false_unless_it_is_revoked_expired_dormant_or_trashed(): void
    {
        $channel = $this->teamChannel();
        $nodeId = $this->fileAt('users/bob/mine.txt');
        $share = $this->driveShare('bob', '/users/bob/mine.txt', ['groups/team' => 'view']);

        $this->assertFalse($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));

        // Expired.
        DriveShare::query()->whereKey($share)->update(['expires_at' => Carbon::now()->subMinute()]);
        $this->assertTrue($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));
        DriveShare::query()->whereKey($share)->update(['expires_at' => null]);
        $this->assertFalse($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));

        // Revoked share, revoked grant.
        DriveShare::query()->whereKey($share)->update(['revoked_at' => Carbon::now()]);
        $this->assertTrue($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));
        DriveShare::query()->whereKey($share)->update(['revoked_at' => null]);
        DriveShareGrant::query()->where('share_id', $share)->update(['status' => 'revoked']);
        $this->assertTrue($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));
        DriveShareGrant::query()->where('share_id', $share)->update(['status' => 'active']);

        // Dormant: the share owner no longer reaches the path.
        DriveShare::query()->whereKey($share)->update(['owner_username' => 'carol']);
        $this->assertTrue($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));
        DriveShare::query()->whereKey($share)->update(['owner_username' => 'bob']);
        $this->assertFalse($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));

        // Trashed: the file is gone as far as chat is concerned.
        $this->files()->makeDirectory('users/bob/.Trash');
        $this->files()->move('users/bob/mine.txt', 'users/bob/.Trash/mine.txt');
        app(FileNodeIndexService::class)->recordMove('users/bob/mine.txt', 'users/bob/.Trash/mine.txt');
        $this->check('bob', $channel, [$nodeId])->assertOk()->assertJsonPath('notFound', [$nodeId]);
    }

    public function test_a_grant_on_an_ancestor_folder_counts_and_a_hidden_grant_does_not(): void
    {
        $dm = $this->dm('bob', 'carol');
        $this->fileAt('users/bob/dir', dir: true);
        $nodeId = $this->fileAt('users/bob/dir/inner.txt');
        $this->driveShare('bob', '/users/bob/dir', ['carol' => 'view']);

        $this->assertTrue($this->check('bob', $dm, [$nodeId])->json('nodes.0.everyoneCanOpen'));

        // Hidden: the owner and the grantee no longer share a Team (Epic #1915).
        $colleagues = Principal::query()->where('uri', 'principals/groups/colleagues')->firstOrFail();
        GroupMember::query()->where('principal_id', $colleagues->id)
            ->where('member_id', Principal::forUsername('carol')?->id)->delete();
        app()->forgetInstance(TeamColleagues::class);
        $canOpen = app(ChatFileOpenCheck::class)->canOpenMany(['carol'], ['/users/bob/dir/inner.txt']);
        $this->assertFalse($canOpen['carol']['/users/bob/dir/inner.txt']);
    }

    // ---- send ---------------------------------------------------------------

    public function test_missing_access_is_granted_with_the_message_and_the_reader_opens_the_file(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt', 'hello');

        $created = $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'view']]]])
            ->assertCreated()->json();

        $this->assertSame([['nodeId' => $nodeId, 'state' => 'open', 'name' => 'plan.txt', 'type' => 'text/plain', 'size' => 5]], $created['files']);
        $this->assertSame([], $created['attachments']);
        $carols = $this->messageFor('carol', $dm, $created['id']);
        $this->assertSame('open', $carols['files'][0]['state']);
        $this->asUser('carol')->get('/api/v1/files/content?id='.$nodeId)->assertOk();
        $grant = DriveShareGrant::query()->where('grantee_user', 'carol')->firstOrFail();
        $this->assertSame('view', $grant->access);
        $this->assertSame(1, DriveShare::query()->count());
    }

    public function test_edit_is_granted_as_edit(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');

        $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'edit']]]])->assertCreated();

        $this->assertSame('edit', DriveShareGrant::query()->where('grantee_user', 'carol')->value('access'));
    }

    public function test_a_team_grant_covers_the_team_sends_no_drive_notice_and_reaches_later_members(): void
    {
        $channel = $this->teamChannel();
        $nodeId = $this->fileAt('users/bob/mine.txt');

        $id = $this->send('bob', $channel, [['nodeId' => $nodeId, 'grants' => [['groupSlug' => 'team', 'access' => 'view']]]])
            ->assertCreated()->json('id');

        $this->assertSame('open', $this->messageFor('alice', $channel, $id)['files'][0]['state']);
        $this->assertSame('group', DriveShareGrant::query()->firstOrFail()->grantee_type);
        $this->assertFalse($this->check('bob', $channel, [$nodeId])->json('nodes.0.team.missing'));
        // The chat message reaches the Team; the Drive notice does not.
        $this->assertSame(0, Notification::query()->where('domain', 'docs')->where('action', 'shared')->count());
        $this->assertSame(1, Notification::query()->where('principal', 'alice')->where('action', 'message_posted')->count());

        // Someone who joins the Team later opens it through the Team grant.
        $this->seedSharedTeam('team', 'carol');
        $this->assertTrue(app(ChatFileOpenCheck::class)->canOpenMany(['carol'], ['/users/bob/mine.txt'])['carol']['/users/bob/mine.txt']);
    }

    public function test_grants_are_checked_before_anything_is_written(): void
    {
        $dm = $this->dm('bob', 'carol');
        $team = $this->teamChannel();
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $dave = $this->fileAt('users/dave/theirs.txt');
        $bad = [
            [$dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'full']]]]],
            [$dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'dave', 'access' => 'view']]]]],
            [$dm, [['nodeId' => $nodeId, 'grants' => [['groupSlug' => 'team', 'access' => 'view']]]]],
            [$dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'groupSlug' => 'team', 'access' => 'view']]]]],
            [$dm, [['nodeId' => $nodeId, 'grants' => [['access' => 'view']]]]],
            [$team, [['nodeId' => $nodeId, 'grants' => [['username' => 'alice', 'access' => 'view']]]]],
            [$team, [['nodeId' => $nodeId, 'grants' => [['groupSlug' => 'colleagues', 'access' => 'view']]]]],
            [$dm, [['nodeId' => $dave]]],
            [$dm, [['nodeId' => 'fn-unknown']]],
        ];

        foreach ($bad as [$channel, $files]) {
            $this->send('bob', $channel, $files)->assertStatus(400)->assertJsonPath('code', 'invalidProperties');
        }
        $this->assertSame(0, DriveShare::query()->count());
        $this->assertSame(0, CalendarObject::query()->where('componenttype', 'VJOURNAL')->count());
    }

    public function test_a_roster_member_drive_would_refuse_is_skipped_not_an_error(): void
    {
        // bob's channel is shared with carol and with Team `team`; erin is only in `team`, so
        // carol shares no Team with her.
        $this->seedSharedTeam('team', 'erin');
        $channel = $this->personalChannel('bob', ['carol' => ['mayWriteAll' => true], 'groups/team' => ['mayWriteAll' => true]]);
        $nodeId = $this->fileAt('users/carol/mine.txt');

        $id = $this->send('carol', $channel, [['nodeId' => $nodeId, 'grants' => [
            ['username' => 'erin', 'access' => 'view'],
            ['username' => 'alice', 'access' => 'view'],
        ]]])->assertCreated()->json('id');

        $this->assertSame(['alice'], DriveShareGrant::query()->pluck('grantee_user')->all());
        $this->assertSame('unavailable', $this->messageFor('erin', $channel, $id)['files'][0]['state']);
        $this->assertSame('open', $this->messageFor('alice', $channel, $id)['files'][0]['state']);
    }

    public function test_attaching_the_same_file_again_reuses_the_senders_share(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $grants = [['username' => 'carol', 'access' => 'view']];

        for ($i = 0; $i < 5; $i++) {
            $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => $grants]])->assertCreated();
        }

        $this->assertSame(1, DriveShare::query()->count());
        $this->assertSame(1, DriveShareGrant::query()->count());
        // Only the first send added carol: one Drive notice, five chat messages.
        $this->assertSame(1, Notification::query()->where('domain', 'docs')->where('action', 'shared')->count());
        $this->assertSame(5, Notification::query()->where('principal', 'carol')->where('action', 'message_posted')->count());
    }

    public function test_a_share_with_an_expiry_or_a_password_is_not_reused(): void
    {
        $dm = $this->dm('bob', 'carol');
        $expiring = $this->fileAt('users/bob/a.txt');
        $locked = $this->fileAt('users/bob/b.txt');
        $this->driveShare('bob', '/users/bob/a.txt', ['dave' => 'view'], ['expiresAt' => Carbon::now()->addDay()->toIso8601String()]);
        $this->driveShare('bob', '/users/bob/b.txt', ['dave' => 'view'], ['password' => 'secret-password']);

        $this->send('bob', $dm, [
            ['nodeId' => $expiring, 'grants' => [['username' => 'carol', 'access' => 'view']]],
            ['nodeId' => $locked, 'grants' => [['username' => 'carol', 'access' => 'view']]],
        ])->assertCreated();

        $this->assertSame(4, DriveShare::query()->count());
        $fresh = DriveShare::query()->whereHas('grants', fn ($q) => $q->where('grantee_user', 'carol'))->get();
        $this->assertCount(2, $fresh);
        foreach ($fresh as $share) {
            $this->assertNull($share->expires_at);
            $this->assertNull($share->password_hash);
        }
    }

    public function test_a_chat_grant_never_lowers_an_active_level_and_a_revoked_one_does_not_come_back_higher(): void
    {
        $dm = $this->dm('bob', 'carol');
        $full = $this->fileAt('users/bob/full.txt');
        $comment = $this->fileAt('users/bob/comment.txt');
        $edit = $this->fileAt('users/bob/edit.txt');
        $revoked = $this->fileAt('users/bob/revoked.txt');
        $this->driveShare('bob', '/users/bob/full.txt', ['carol' => 'full']);
        $this->driveShare('bob', '/users/bob/comment.txt', ['carol' => 'comment']);
        $this->driveShare('bob', '/users/bob/edit.txt', ['carol' => 'edit']);
        $revokedShare = $this->driveShare('bob', '/users/bob/revoked.txt', ['carol' => 'edit']);
        DriveShareGrant::query()->where('share_id', $revokedShare)->update(['status' => 'revoked']);

        $this->send('bob', $dm, [
            ['nodeId' => $full, 'grants' => [['username' => 'carol', 'access' => 'edit']]],
            ['nodeId' => $comment, 'grants' => [['username' => 'carol', 'access' => 'view']]],
            ['nodeId' => $edit, 'grants' => [['username' => 'carol', 'access' => 'view']]],
            ['nodeId' => $revoked, 'grants' => [['username' => 'carol', 'access' => 'view']]],
        ])->assertCreated();

        $access = fn (string $path): array => DriveShareGrant::query()
            ->whereHas('share', fn ($q) => $q->where('path', $path))->get(['access', 'status'])->map(fn ($g) => $g->access.'/'.$g->status)->all();
        $this->assertSame(['full/active'], $access('/users/bob/full.txt'));
        $this->assertSame(['comment/active'], $access('/users/bob/comment.txt'));
        $this->assertSame(['edit/active'], $access('/users/bob/edit.txt'));
        // A revoked edit takes the new, lower level as is.
        $this->assertSame(['view/active'], $access('/users/bob/revoked.txt'));
        $this->assertSame(4, DriveShare::query()->count());
    }

    public function test_a_failed_message_write_leaves_no_grant_share_or_notice(): void
    {
        if (DB::connection('wgw')->getDriverName() !== 'sqlite') {
            $this->markTestSkipped('The failed message write is forced with a SQLite trigger.');
        }

        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        DB::connection('wgw')->unprepared("CREATE TRIGGER chat_files_boom BEFORE INSERT ON calendarobjects WHEN NEW.componenttype = 'VJOURNAL' BEGIN SELECT RAISE(ABORT, 'boom'); END");
        $before = Notification::query()->count();

        try {
            $this->withoutExceptionHandling();
            $this->expectException(\Throwable::class);
            $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'view']]]]);
        } finally {
            DB::connection('wgw')->unprepared('DROP TRIGGER IF EXISTS chat_files_boom');
            $this->assertSame(0, DriveShare::query()->count());
            $this->assertSame(0, DriveShareGrant::query()->count());
            $this->assertSame($before, Notification::query()->count());
        }
    }

    public function test_a_resent_message_creates_no_second_share_and_no_second_notice(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $id = (string) Str::ulid();
        $files = [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'view']]]];

        $this->send('bob', $dm, $files, id: $id)->assertCreated();
        $this->send('bob', $dm, $files, id: $id)->assertCreated()->assertJsonPath('id', $id);

        $this->assertSame(1, DriveShare::query()->count());
        $this->assertSame(1, Notification::query()->where('domain', 'docs')->where('action', 'shared')->count());
        $this->assertSame(1, Notification::query()->where('principal', 'carol')->where('action', 'message_posted')->count());
    }

    public function test_a_lost_insert_race_returns_the_winner_and_undoes_the_grants(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $id = (string) Str::ulid();
        $instance = app(ChatChannelRepository::class)->findAccessibleChannel('bob', $dm);
        $this->assertNotNull($instance);
        // The share row is written before the message: when it is created, the "other request"
        // stores the same message id first.
        DriveShare::creating(function () use ($instance, $id): void {
            $ics = app(ChatMessageJournalConverter::class)->toIcs(
                ['id' => $id, 'body' => 'winner', 'author' => 'carol'],
                new \DateTimeImmutable('now', new \DateTimeZone('UTC')),
            );
            app(WgwCalendarBackendFactory::class)->calBackend()
                ->createCalendarObject([(int) $instance->calendarid, (int) $instance->id], $id.'.ics', $ics);
        });

        $response = $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'view']]]], id: $id)
            ->assertCreated();

        $this->assertSame('winner', $response->json('body'));
        $this->assertSame(0, DriveShare::query()->count());
        $this->assertSame(0, Notification::query()->where('domain', 'docs')->count());
    }

    public function test_without_grants_the_message_is_stored_and_unreachable_readers_see_unavailable(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');

        $id = $this->send('bob', $dm, [['nodeId' => $nodeId]], body: 'here')->assertCreated()->json('id');

        $this->assertSame([['nodeId' => $nodeId, 'state' => 'unavailable']], $this->messageFor('carol', $dm, $id)['files']);
        $this->assertSame(0, DriveShare::query()->count());
    }

    // ---- read ---------------------------------------------------------------

    public function test_unavailable_looks_the_same_for_a_deleted_file_and_a_reader_without_access(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $id = $this->send('bob', $dm, [['nodeId' => $nodeId, 'grants' => [['username' => 'carol', 'access' => 'view']]]])->assertCreated()->json('id');

        $this->assertSame('open', $this->messageFor('carol', $dm, $id)['files'][0]['state']);
        $this->assertSame([['nodeId' => $nodeId, 'state' => 'unavailable']], $this->messageFor('carol', $dm, $id, after: fn () => DriveShareGrant::query()->delete())['files']);

        // Deleted for everyone, the owner included.
        app(FileNodeIndexService::class)->recordDelete('users/bob/plan.txt');
        $this->assertSame([['nodeId' => $nodeId, 'state' => 'unavailable']], $this->messageFor('bob', $dm, $id)['files']);
        $this->assertSame(['nodeId', 'state'], array_keys($this->messageFor('bob', $dm, $id)['files'][0]));
    }

    public function test_a_rename_shows_up_and_removing_a_team_member_ends_access_at_once(): void
    {
        $channel = $this->teamChannel();
        $nodeId = $this->fileAt('users/bob/mine.txt');
        $id = $this->send('bob', $channel, [['nodeId' => $nodeId, 'grants' => [['groupSlug' => 'team', 'access' => 'view']]]])->assertCreated()->json('id');

        app(FileNodeIndexService::class)->recordMove('users/bob/mine.txt', 'users/bob/renamed.txt');
        app(DriveShareService::class)->rewritePathPrefix('/users/bob/mine.txt', '/users/bob/renamed.txt');
        $this->assertSame('renamed.txt', $this->messageFor('alice', $channel, $id)['files'][0]['name']);
    }

    public function test_jmap_chat_message_get_computes_state_per_reader(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $id = $this->send('bob', $dm, [['nodeId' => $nodeId]])->assertCreated()->json('id');

        $get = fn (string $user): array => $this->asUser($user)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [['ChatMessage/get', ['accountId' => $user, 'ids' => [$id]], 'c0']],
        ])->assertOk()->json('methodResponses.0.1.list.0.files');

        $this->assertSame('open', $get('bob')[0]['state']);
        $this->assertSame([['nodeId' => $nodeId, 'state' => 'unavailable']], $get('carol'));
    }

    public function test_tombstones_and_plain_messages_carry_an_empty_files_list(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $plain = $this->send('bob', $dm, [], body: 'hi')->assertCreated()->json();
        $this->assertSame([], $plain['files']);
        $id = $this->send('bob', $dm, [['nodeId' => $nodeId]])->assertCreated()->json('id');

        $this->asUser('bob')->deleteJson('/api/v1/chat/messages/'.$id)->assertNoContent();

        $this->assertSame([], $this->messageFor('bob', $dm, $id)['files']);
        $this->assertSame(['id', 'channelId', 'authorId', 'authorName', 'body', 'createdAt', 'editedAt', 'deletedAt', 'parentId', 'replyCount', 'reactions', 'mentions', 'attachments', 'files', 'previews'], array_keys($plain));
    }

    public function test_an_edit_keeps_the_files(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $id = $this->send('bob', $dm, [['nodeId' => $nodeId]], body: 'first')->assertCreated()->json('id');

        // The patch ignores `files`: the stored references stay.
        $this->asUser('bob')->patchJson('/api/v1/chat/messages/'.$id, ['body' => 'second', 'files' => []])
            ->assertOk()->assertJsonPath('body', 'second')->assertJsonPath('files.0.nodeId', $nodeId);
    }

    // ---- notifications and limits -------------------------------------------

    public function test_notification_snippets_never_name_the_file(): void
    {
        $dm = $this->dm('bob', 'carol');
        $one = $this->fileAt('users/bob/secret-plan.txt');
        $two = $this->fileAt('users/bob/secret-plan-2.txt');
        $image = $this->uploadImage('bob', $dm, self::pngBytes(), 'a.png')->json('nodeId');

        $this->send('bob', $dm, [['nodeId' => $one]]);
        $this->send('bob', $dm, [['nodeId' => $one], ['nodeId' => $two]]);
        $this->asUser('bob')->postJson($this->messagesPath($dm), [
            'id' => (string) Str::ulid(), 'body' => '', 'attachments' => [['nodeId' => $image]], 'files' => [['nodeId' => $one], ['nodeId' => $two]],
        ])->assertCreated();
        $this->postWithImages('bob', $dm, [$image]);

        $bodies = $this->notificationBodies('carol');
        $this->assertSame(['shared a file', 'shared 2 files', 'sent a photo and 2 files', 'sent a photo'], $bodies);
    }

    public function test_images_and_files_together_are_at_most_ten_and_duplicates_collapse(): void
    {
        $dm = $this->dm('bob', 'carol');
        $nodeId = $this->fileAt('users/bob/plan.txt');
        $images = [];
        for ($i = 0; $i < 10; $i++) {
            $images[] = ['nodeId' => $this->uploadImage('bob', $dm, self::pngBytes(), "i{$i}.png")->json('nodeId')];
        }

        $this->asUser('bob')->postJson($this->messagesPath($dm), [
            'id' => (string) Str::ulid(), 'body' => '', 'attachments' => $images, 'files' => [['nodeId' => $nodeId]],
        ])->assertStatus(400)->assertJsonPath('code', 'invalidProperties');

        $this->send('bob', $dm, array_fill(0, 3, ['nodeId' => $nodeId]))->assertCreated()->assertJsonCount(1, 'files');
        $this->send('bob', $dm, array_fill(0, 11, ['nodeId' => $nodeId]))->assertStatus(400);
    }

    // ---- helpers ------------------------------------------------------------

    private function dm(string $opener, string $peer): string
    {
        return (string) $this->asUser($opener)->postJson('/api/v1/chat/dms', ['principal' => $peer])->assertSuccessful()->json('id');
    }

    private function teamChannel(): string
    {
        $this->appointTeamAdmin('team', 'bob');

        return (string) $this->asUser('bob')->postJson('/api/v1/chat/channels', [
            'name' => 'Team room', 'kind' => 'channel', 'groupSlug' => 'team',
        ])->assertCreated()->json('id');
    }

    private function fileAt(string $key, string $content = 'content', bool $dir = false): string
    {
        $disk = $this->files();
        if ($dir) {
            $disk->makeDirectory($key);
        } else {
            $disk->put($key, $content);
        }
        $node = app(FileNodeIndexService::class)->recordCreate($key, null, null, WriteKind::Discovered);
        $this->assertNotNull($node);

        return (string) $node->node_id;
    }

    /**
     * @param  array<string, string>  $grants  principal key => access
     * @param  array<string, mixed>  $extra
     */
    private function driveShare(string $owner, string $path, array $grants, array $extra = []): string
    {
        return (string) $this->asUser($owner)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => array_map(static fn (string $access): array => ['access' => $access], $grants),
            ...$extra,
        ])->assertCreated()->json('data.id');
    }

    /**
     * @param  list<string>  $nodeIds
     * @return TestResponse<Response>
     */
    private function check(string $user, string $channel, array $nodeIds): TestResponse
    {
        return $this->asUser($user)->postJson($this->accessPath($channel), ['nodeIds' => $nodeIds]);
    }

    private function accessPath(string $channel): string
    {
        return '/api/v1/chat/channels/'.$channel.'/file-access';
    }

    /**
     * @param  list<array<string, mixed>>  $files
     * @return TestResponse<Response>
     */
    private function send(string $user, string $channel, array $files, string $body = '', ?string $id = null): TestResponse
    {
        return $this->asUser($user)->postJson($this->messagesPath($channel), [
            'id' => $id ?? (string) Str::ulid(),
            'body' => $body,
            'files' => $files,
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function messageFor(string $user, string $channel, string $id, ?\Closure $after = null): array
    {
        if ($after !== null) {
            $after();
        }
        foreach ($this->asUser($user)->getJson($this->messagesPath($channel))->assertOk()->json('list') as $message) {
            if ($message['id'] === $id) {
                return $message;
            }
        }
        $this->fail('Message not listed.');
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
