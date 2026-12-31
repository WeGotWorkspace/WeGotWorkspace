<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Models\ApiRefreshToken;
use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\User;
use App\Services\Auth\RefreshCookie;
use App\Services\Guest\GuestIdentities;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Settings\SettingKeys;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Tests\Support\DriveTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840 chunk C-api: a member invites someone from outside by email to a Drive file or
 * folder; the invited person accepts on a public route and becomes a guest with a user grant.
 *
 * Fixture: bob and alice share "team"; alice is its team admin; carol is in no Team.
 */
final class GuestDocumentInviteTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use GuestTestFixtures;
    use SendsFramedCollaboration;

    private const LINK = '~https://wgw\.example\.test/guest/invitation#token=([a-f0-9]{64})~';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        config(['app.url' => 'https://wgw.example.test']);
        $this->appointTeamAdmin('team', 'alice');
        $this->seedPrivateFile('bob', 'plan.md', '# Plan');
        $this->seedGroupFile('budget.md', '# Budget');
        $this->mailOn();
        Mail::fake();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_the_owner_invites_by_email_and_the_invitation_is_mailed(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');

        $response = $this->invite('bob', $shareId, ' Gina@Outside.Example ', 'edit');

        $response->assertCreated()
            ->assertJsonPath('data.email', 'gina@outside.example')
            ->assertJsonPath('data.access', 'edit')
            ->assertJsonPath('data.mailed', true)
            ->assertJsonPath('data.inviteLink', null);
        $this->assertArrayNotHasKey('inviteToken', (array) $response->json('data'));
        $this->assertNotNull($response->json('data.expiresAt'));

        $token = $this->mailedToken('gina@outside.example', 'Bob');
        $grant = DriveShareGrant::query()->sole();
        $this->assertSame(hash('sha256', $token), $grant->invite_token_hash);
        $this->assertSame('pending', $grant->status);
        $this->assertTrue($grant->invite_expires_at?->between(Carbon::now()->addDays(14)->subMinute(), Carbon::now()->addDays(14)->addMinute()));
    }

    public function test_without_mail_the_inviter_gets_the_link_to_pass_on(): void
    {
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_SMTP,
            SettingKeys::MAIL_DELIVERY_SMTP_HOST => '',
        ]);
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');

        $link = (string) $this->invite('bob', $shareId, 'gina@outside.example', 'view')
            ->assertCreated()
            ->assertJsonPath('data.mailed', false)
            ->json('data.inviteLink');

        $this->assertMatchesRegularExpression(self::LINK, $link);
        Mail::assertNothingSent();
        preg_match(self::LINK, $link, $m);
        $this->accept($m[1], 'Gina Outside')->assertOk();
    }

    public function test_without_mail_an_existing_guest_gets_the_share_and_no_link(): void
    {
        $username = $this->guestGina();
        $this->mailOff();
        $shareId = $this->shareOf('alice', '/groups/team/budget.md');

        $response = $this->asUser('alice')->shareJmap('POST', '/api/v1/files/shares/'.$shareId.'/invites', [
            'email' => 'Gina@Outside.Example',
            'access' => 'view',
        ])->assertCreated()
            ->assertJsonPath('data.mailed', false)
            ->assertJsonPath('data.inviteLink', null)
            ->assertJsonPath('data.existingAccount', true);

        $this->assertNoSignInToken($response);
        $grant = DriveShareGrant::query()->where('share_id', $shareId)->sole();
        $this->assertSame('active', $grant->status);
        $this->assertSame('user', $grant->grantee_type);
        $this->assertSame($username, $grant->grantee_user);
        $this->assertNull($grant->invite_token_hash);
        $this->assertNull($grant->displayedInviteToken());
    }

    public function test_a_resend_without_mail_to_an_existing_guest_returns_no_link(): void
    {
        // Pending while mail worked; the address became a guest through another invitation.
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $pendingId = (string) DriveShareGrant::query()->where('share_id', $shareId)->sole()->id;
        $other = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $other, 'gina@outside.example', 'view')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Alice'), 'Gina')->json('username');
        $this->mailOff();

        $response = $this->asUser('bob')->shareJmap('POST', '/api/v1/files/shares/'.$shareId.'/invites/'.$pendingId.'/resend')
            ->assertOk()
            ->assertJsonPath('data.inviteLink', null)
            ->assertJsonPath('data.existingAccount', true);

        $this->assertNoSignInToken($response);
        $grant = DriveShareGrant::query()->findOrFail($pendingId);
        $this->assertSame('active', $grant->status);
        $this->assertSame($username, $grant->grantee_user);
    }

    public function test_a_link_handed_to_the_inviter_never_signs_in_as_a_guest_that_exists_by_then(): void
    {
        $this->mailOff();
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $link = (string) $this->invite('bob', $shareId, 'gina@outside.example', 'view')->json('data.inviteLink');
        preg_match(self::LINK, $link, $m);
        // Gina joins through someone else's mailed invitation first.
        $this->mailOn();
        $other = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $other, 'gina@outside.example', 'view')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Alice'), 'Gina')->assertOk()->json('username');

        $this->accept($m[1], null)
            ->assertStatus(409)
            ->assertJsonPath('code', 'existing_account')
            ->assertJsonMissingPath('access_token')
            ->assertJsonMissingPath('data.access_token');
        $grant = DriveShareGrant::query()->where('share_id', $shareId)->sole();
        $this->assertSame('active', $grant->status);
        $this->assertSame($username, $grant->grantee_user);
        $this->accept($m[1], null)->assertNotFound();
    }

    public function test_a_link_handed_to_the_inviter_for_a_blocked_guest_stays_pending(): void
    {
        $this->mailOff();
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $link = (string) $this->invite('bob', $shareId, 'gina@outside.example', 'view')->json('data.inviteLink');
        preg_match(self::LINK, $link, $m);
        $guest = $this->seedGuest();
        $this->app->make(GuestIdentities::class)->block($guest->username);

        $this->accept($m[1], null)->assertNotFound();
        $this->assertSame('pending', DriveShareGrant::query()->where('share_id', $shareId)->sole()->status);
    }

    public function test_the_migration_marks_legacy_pending_invitations_as_handed(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');
        DriveShareGrant::query()->where('share_id', $shareId)->update(['invite_link_handed' => false]);
        Mail::fake();
        $other = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $other, 'gina@outside.example', 'view')->assertCreated();
        $this->accept($this->mailedToken('gina@outside.example', 'Alice'), 'Gina')->assertOk();

        $migration = require base_path('database/migrations/wgw/2026_12_14_001100_wgw_drive_share_grants_invite_link_handed.php');
        $migration->up();

        $this->assertTrue((bool) DriveShareGrant::query()->where('share_id', $shareId)->sole()->invite_link_handed);
        $this->accept($token, null)->assertStatus(409)->assertJsonPath('code', 'existing_account');
    }

    public function test_a_mailed_invitation_still_signs_an_existing_guest_in(): void
    {
        $this->guestGina();
        $shareId = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $shareId, 'gina@outside.example', 'view')
            ->assertCreated()
            ->assertJsonPath('data.existingAccount', false);

        $this->accept($this->mailedToken('gina@outside.example', 'Alice'), null)->assertOk();
    }

    public function test_full_access_is_never_given_to_an_invited_guest(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');

        $this->invite('bob', $shareId, 'gina@outside.example', 'full')
            ->assertStatus(400)->assertJsonPath('code', 'bad_request');
        $this->patchShare('bob', $shareId, ['gina@outside.example' => ['access' => 'full']])->assertStatus(400);

        $this->assertSame(0, DriveShareGrant::query()->count());
    }

    public function test_a_team_item_needs_a_team_admin_of_the_owning_team(): void
    {
        $bobShare = $this->shareOf('bob', '/groups/team/budget.md');
        $this->invite('bob', $bobShare, 'gina@outside.example', 'view')
            ->assertForbidden()->assertJsonPath('jmapType', 'forbidden')->assertJsonPath('message', 'Only a team admin can invite people from outside to a Team item.');
        $this->patchShare('bob', $bobShare, ['gina@outside.example' => ['access' => 'view']])->assertForbidden();
        $this->assertSame(0, DriveShareGrant::query()->count());

        $aliceShare = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $aliceShare, 'gina@outside.example', 'comment')->assertCreated();
    }

    public function test_accepting_creates_the_guest_turns_the_invite_into_a_grant_and_signs_in(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'edit')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');

        $accepted = $this->accept($token, '  Gina Outside ');

        $accepted->assertOk()
            ->assertJsonPath('role', 'user')
            ->assertJsonPath('share.id', $shareId)
            ->assertJsonPath('share.path', '/users/bob/plan.md');
        $this->assertArrayNotHasKey('refresh_token', (array) $accepted->json());
        $this->assertNotNull($accepted->getCookie(RefreshCookie::NAME, false));

        $identity = GuestIdentity::query()->sole();
        $this->assertSame('gina@outside.example', $identity->email_normalized);
        $this->assertSame('Gina Outside', $identity->display_name);
        $this->assertSame('bob', $identity->invited_by);
        $this->assertSame($identity->username, $accepted->json('username'));
        $this->assertTrue(User::query()->where('username', $identity->username)->sole()->isGuest());

        $grant = DriveShareGrant::query()->sole();
        $this->assertSame('user', $grant->grantee_type);
        $this->assertSame($identity->username, $grant->grantee_user);
        $this->assertSame('active', $grant->status);
        $this->assertNull($grant->invite_token_hash);
        $this->assertNull($grant->invite_token_cipher);

        $bearer = (string) $accepted->json('access_token');
        $this->withBearer($bearer)->get('/api/v1/files/content?path=/users/bob/plan.md')
            ->assertOk();
        $this->withBearer($bearer)->getJson('/api/v1/files/children?path=/users/bob')
            ->assertNotFound();
    }

    /**
     * Moved from the old member-route rows of PublicAccessOwnershipTest: a token opens only the
     * item it was sent for, and a view invitation never writes.
     */
    public function test_a_token_opens_only_its_own_item_and_view_never_writes(): void
    {
        $this->seedPrivateFile('bob', 'other.md', '# Other');
        $planShare = $this->shareOf('bob', '/users/bob/plan.md');
        $otherShare = $this->shareOf('bob', '/users/bob/other.md');
        $this->invite('bob', $planShare, 'first@outside.example', 'view')->assertCreated();
        $this->invite('bob', $otherShare, 'second@outside.example', 'view')->assertCreated();

        $accepted = $this->accept($this->mailedToken('second@outside.example', 'Bob'), 'Second')
            ->assertOk()
            ->assertJsonPath('share.id', $otherShare);
        $bearer = (string) $accepted->json('access_token');
        $this->flushHeaders();

        $this->withBearer($bearer)->get('/api/v1/files/content?path=/users/bob/other.md')->assertOk();
        $this->withBearer($bearer)->get('/api/v1/files/content?path=/users/bob/plan.md')->assertNotFound();
        $this->withBearer($bearer)
            ->putCollaboration('/api/v1/files/collaboration?path='.rawurlencode('/users/bob/other.md'), "# Written\n")
            ->assertForbidden();
        $this->assertSame('pending', DriveShareGrant::query()->where('share_id', $planShare)->sole()->status);
    }

    public function test_a_new_guest_must_choose_a_display_name(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');

        $this->accept($token, '')->assertStatus(400)->assertJsonPath('code', 'display_name_required');
        $this->accept($token, null)->assertStatus(400)->assertJsonPath('code', 'display_name_required');

        $this->assertSame(0, GuestIdentity::query()->count());
        $this->assertSame('pending', DriveShareGrant::query()->sole()->status);
        $this->accept($token, 'Gina')->assertOk();
    }

    public function test_two_owners_inviting_the_same_address_give_one_guest_and_two_grants(): void
    {
        $this->seedPrivateFile('alice', 'notes.md');
        $bobShare = $this->shareOf('bob', '/users/bob/plan.md');
        $aliceShare = $this->shareOf('alice', '/users/alice/notes.md');

        $this->invite('bob', $bobShare, 'gina@outside.example', 'view')->assertCreated();
        $first = $this->accept($this->mailedToken('gina@outside.example', 'Bob'), 'Gina')->assertOk();
        Mail::fake();
        $this->invite('alice', $aliceShare, 'GINA@outside.example', 'edit')->assertCreated();
        // The guest already has a name: the second accept needs none and keeps the first one.
        $second = $this->accept($this->mailedToken('gina@outside.example', 'Alice'), null)->assertOk();

        $this->assertSame($first->json('username'), $second->json('username'));
        $this->assertSame('Gina', GuestIdentity::query()->sole()->display_name);
        $this->assertSame(2, DriveShareGrant::query()->where('grantee_user', $first->json('username'))->where('status', 'active')->count());
    }

    public function test_an_invitation_works_once_and_not_after_it_expires(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');
        $this->accept($token, 'Gina')->assertOk();
        $this->accept($token, 'Gina')->assertNotFound();

        Mail::fake();
        $this->invite('bob', $shareId, 'hugo@outside.example', 'view')->assertCreated();
        $late = $this->mailedToken('hugo@outside.example', 'Bob');
        Carbon::setTestNow(Carbon::now()->addDays(15));
        try {
            $this->accept($late, 'Hugo')->assertStatus(410)->assertJsonPath('code', 'invite_expired');
        } finally {
            Carbon::setTestNow();
        }
        $this->accept(str_repeat('a', 64), 'Nobody')->assertNotFound();
    }

    public function test_a_signed_in_member_accepting_gets_a_guest_not_their_own_account(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'carol@example.com', 'edit')->assertCreated();
        $token = $this->mailedToken('carol@example.com', 'Bob');

        $accepted = $this->withBearer($this->carolBearerToken())
            ->postJson('/api/v1/auth/guest-invitations/accept', ['token' => $token, 'displayName' => 'Carol at home'])
            ->assertOk();

        $this->assertStringStartsWith('gst-', (string) $accepted->json('username'));
        $this->assertSame(0, DriveShareGrant::query()->where('grantee_user', 'carol')->count());
    }

    public function test_a_member_cannot_claim_a_mailed_invitation_through_the_member_route(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'edit')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');

        $this->withBearer($this->carolBearerToken())
            ->postJson('/api/v1/files/share-sessions/accept', ['inviteToken' => $token])
            ->assertStatus(404);

        $grant = DriveShareGrant::query()->sole();
        $this->assertSame('email', $grant->grantee_type);
        $this->assertSame('pending', $grant->status);
        $this->assertNull($grant->grantee_user);
        $this->assertSame(0, DriveShareGrant::query()->where('grantee_user', 'carol')->count());
        $this->accept($token, 'Gina Outside')->assertOk();
    }

    public function test_a_blocked_guest_cannot_accept(): void
    {
        $guest = $this->seedGuest();
        $this->app->make(GuestIdentities::class)->block($guest->username);
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();

        $this->accept($this->mailedToken('gina@outside.example', 'Bob'), null)->assertNotFound();
        $this->assertSame('pending', DriveShareGrant::query()->sole()->status);
    }

    public function test_pending_invitations_are_listed_resent_and_revoked(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $inviteId = (string) $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated()->json('data.id');
        $old = $this->mailedToken('gina@outside.example', 'Bob');

        $this->asUser('bob')->shareJmap('GET', '/api/v1/files/shares/'.$shareId.'/invites')
            ->assertOk()
            ->assertJsonCount(1, 'data')
            ->assertJsonPath('data.0.id', $inviteId)
            ->assertJsonPath('data.0.email', 'gina@outside.example')
            ->assertJsonPath('data.0.access', 'view')
            ->assertJsonPath('data.0.expired', false);
        $this->asUser('alice')->shareJmap('GET', '/api/v1/files/shares/'.$shareId.'/invites')->assertNotFound();

        Mail::fake();
        Carbon::setTestNow(Carbon::now()->addDays(20));
        try {
            $this->asUser('bob')->shareJmap('GET', '/api/v1/files/shares/'.$shareId.'/invites')->assertJsonPath('data.0.expired', true);
            $resent = $this->asUser('bob')->shareJmap('POST', '/api/v1/files/shares/'.$shareId.'/invites/'.$inviteId.'/resend')
                ->assertOk()
                ->assertJsonPath('data.id', $inviteId)
                ->assertJsonPath('data.mailed', true)
                ->assertJsonPath('data.inviteLink', null);
            $this->assertArrayNotHasKey('inviteToken', (array) $resent->json('data'));
            $new = $this->mailedToken('gina@outside.example', 'Bob');
            $this->assertNotSame($old, $new);
            $this->accept($old, 'Gina')->assertNotFound();
        } finally {
            Carbon::setTestNow();
        }

        $this->asUser('bob')->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId.'/invites/'.$inviteId)->assertOk();
        $this->accept($new, 'Gina')->assertNotFound();
        $this->asUser('bob')->shareJmap('GET', '/api/v1/files/shares/'.$shareId.'/invites')->assertJsonCount(0, 'data');
        $this->asUser('bob')->shareJmap('POST', '/api/v1/files/shares/'.$shareId.'/invites/'.$inviteId.'/resend')->assertNotFound();
    }

    public function test_revoking_the_share_revokes_its_pending_invitation(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $token = $this->mailedToken('gina@outside.example', 'Bob');

        $this->asUser('bob')->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertOk();

        $this->assertSame('revoked', DriveShareGrant::query()->sole()->status);
        $this->accept($token, 'Gina')->assertNotFound();
    }

    public function test_losing_the_last_grant_ends_the_guests_sessions(): void
    {
        $this->seedPrivateFile('bob', 'other.md');
        $first = $this->shareOf('bob', '/users/bob/plan.md');
        $second = $this->shareOf('bob', '/users/bob/other.md');
        $this->invite('bob', $first, 'gina@outside.example', 'edit')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Bob'), 'Gina')->json('username');
        Mail::fake();
        $this->invite('bob', $second, 'gina@outside.example', 'view')->assertCreated();
        $this->accept($this->mailedToken('gina@outside.example', 'Bob'), null)->assertOk();
        $live = fn (): int => ApiRefreshToken::query()->where('username', $username)->where('revoked', 0)->count();
        $this->assertSame(2, $live());

        // One grant removed: another is left, so the sessions stay.
        $this->patchShare('bob', $first, [$username => null])->assertOk();
        $this->assertSame(2, $live());

        // The last one goes with its share.
        $this->asUser('bob')->shareJmap('DELETE', '/api/v1/files/shares/'.$second)->assertOk();
        $this->assertSame(0, $live());
    }

    public function test_the_owner_changes_a_guests_access_but_never_to_full(): void
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Bob'), 'Gina')->json('username');

        $this->patchShare('bob', $shareId, [$username => ['access' => 'edit']])
            ->assertOk()->assertJsonPath('data.shareWith.'.$username.'.access', 'edit');
        $this->patchShare('bob', $shareId, [$username => ['access' => 'full']])
            ->assertStatus(400);
        $this->assertSame('edit', DriveShareGrant::query()->sole()->access);

        // A guest without a grant on this share is still an unknown user here.
        $other = $this->seedGuest('hugo@outside.example', 'Hugo');
        $this->patchShare('bob', $shareId, [$other->username => ['access' => 'view']])
            ->assertStatus(400)->assertJsonPath('error', 'Unknown user.');
    }

    /**
     * Changing a guest's access asks the same rule as inviting: on a Team item only a team admin
     * of that Team may do it, so an owner who lost team admin cannot raise a guest.
     */
    public function test_a_former_team_admin_cannot_change_a_guests_access_on_a_team_item(): void
    {
        $shareId = $this->shareOf('alice', '/groups/team/budget.md');
        $this->invite('alice', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Alice'), 'Gina')->json('username');
        $this->flushHeaders();

        $this->app->make(TeamRoles::class)->dismiss('team', 'alice');

        $this->patchShare('alice', $shareId, [$username => ['access' => 'edit']])
            ->assertForbidden()->assertJsonPath('jmapType', 'forbidden')->assertJsonPath('message', 'Only a team admin can invite people from outside to a Team item.');
        $this->assertSame('view', DriveShareGrant::query()->sole()->access);
    }

    /** Gina joins through a mailed invitation from bob; returns her guest username. Mail is reset after. */
    private function guestGina(): string
    {
        $shareId = $this->shareOf('bob', '/users/bob/plan.md');
        $this->invite('bob', $shareId, 'gina@outside.example', 'view')->assertCreated();
        $username = (string) $this->accept($this->mailedToken('gina@outside.example', 'Bob'), 'Gina')->assertOk()->json('username');
        Mail::fake();

        return $username;
    }

    private function mailOff(): void
    {
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_SMTP,
            SettingKeys::MAIL_DELIVERY_SMTP_HOST => '',
        ]);
    }

    /** No sign-in link and no 64-hex token anywhere in the answer. */
    private function assertNoSignInToken(TestResponse $response): void
    {
        $this->assertDoesNotMatchRegularExpression('~[a-f0-9]{64}~', (string) $response->getContent());
        $this->assertStringNotContainsString('guest/invitation', (string) $response->getContent());
    }

    private function mailOn(): void
    {
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
        ]);
    }

    /** @param  array<string, mixed>  $shareWith */
    private function patchShare(string $owner, string $shareId, array $shareWith): TestResponse
    {
        $updatedAt = (string) $this->asUser($owner)->shareJmap('GET', '/api/v1/files/shares/'.$shareId)->assertOk()->json('data.updatedAt');

        return $this->asUser($owner)->shareJmap('PATCH', '/api/v1/files/shares/'.$shareId, ['shareWith' => $shareWith, 'updatedAt' => $updatedAt]);
    }

    private function asUser(string $username): static
    {
        $this->flushHeaders();

        return $this->withBearer($this->issueBearerTokenFor($username));
    }

    private function shareOf(string $owner, string $path): string
    {
        return (string) $this->asUser($owner)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
        ])->assertCreated()->json('data.id');
    }

    private function invite(string $caller, string $shareId, string $email, string $access): TestResponse
    {
        return $this->asUser($caller)->shareJmap('POST', '/api/v1/files/shares/'.$shareId.'/invites', [
            'email' => $email,
            'access' => $access,
        ]);
    }

    private function accept(string $token, ?string $displayName): TestResponse
    {
        $this->flushHeaders();
        $body = ['token' => $token];
        if ($displayName !== null) {
            $body['displayName'] = $displayName;
        }

        return $this->postJson('/api/v1/auth/guest-invitations/accept', $body);
    }

    /** The token from the one invitation mail to $to; the mail names the inviter. */
    private function mailedToken(string $to, string $inviterName): string
    {
        $body = null;
        Mail::assertSent(OutboundMessageMail::class, function (OutboundMessageMail $mail) use ($to, &$body): bool {
            if ($mail->outbound->to !== [$to]) {
                return false;
            }
            $body = $mail->outbound->subject."\n".$mail->outbound->textBody;

            return true;
        });
        $this->assertIsString($body);
        $this->assertStringContainsString($inviterName, $body);
        $this->assertSame(1, preg_match(self::LINK, $body, $m));

        return $m[1];
    }
}
