<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Models\FederationInvite;
use App\Models\Partner;
use App\Models\Principal;
use App\Models\User;
use App\Services\Federation\Host\FederatedIdentityAcceptance;
use App\Services\Federation\Host\FederationInvites;
use App\Services\Federation\Host\PartnerService;
use App\Services\Settings\GroupDirectoryService;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakePartnerDiscovery;
use Tests\Support\FederationHostFixtures;
use Tests\Support\InteractsWithAdminJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T14: invitation theft or guess. Plus the lifecycle of an invitation and its Teams.
 */
final class FederationInviteTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use FederationHostFixtures;
    use InteractsWithAdminJmap;

    private const INVITATION = 'FederationInvitation';

    private Partner $partner;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->setUpFederationHost();
        $this->partner = $this->approvedPartner();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    private function invites(): FederationInvites
    {
        return $this->app->make(FederationInvites::class);
    }

    private function acceptance(): FederatedIdentityAcceptance
    {
        return $this->app->make(FederatedIdentityAcceptance::class);
    }

    private function assertRefused(callable $attempt, string $message = ''): void
    {
        try {
            $attempt();
            $this->fail('Expected the invitation to be refused. '.$message);
        } catch (ApiHttpException $e) {
            $this->assertSame(FederatedIdentityAcceptance::REFUSED, $e->errorCode(), $message);
            $this->assertSame(403, $e->getStatusCode());
        }
    }

    public function test_token_is_256_bits_shown_once_and_only_its_hash_is_stored(): void
    {
        $created = $this->adminCreate($this->adminBearerToken(), self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => ' Anna ']);
        $this->assertSame(['anna', 'anna@home.example', (string) $this->partner->id], [$created['homeUsername'], $created['homeAddress'], $created['partnerId']]);
        $token = (string) $created['token'];

        $this->assertSame(43, strlen($token), '32 random bytes as base64url');
        $this->assertMatchesRegularExpression('/^[A-Za-z0-9_-]{43}$/', $token);
        $this->assertStringEndsWith('/federation/invite/'.$token, (string) $created['link']);

        $row = FederationInvite::query()->firstOrFail();
        $this->assertSame(hash('sha256', $token), $row->token_hash);
        $this->assertStringNotContainsString($token, (string) json_encode($row->getAttributes()));
        $this->assertEqualsWithDelta(14 * 86400, $row->expires_at->timestamp - time(), 5);
        $this->assertSame('anna', $row->home_username);

        // The token is not in any later read.
        $list = $this->adminList($this->adminBearerToken(), self::INVITATION, ['partnerId' => (string) $this->partner->id]);
        $this->assertCount(1, $list);
        $this->assertStringNotContainsString($token, (string) json_encode($list));
    }

    public function test_acceptance_needs_the_token_and_the_matching_username(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $token = $created['token'];

        // A valid token with the wrong username, and the right username with a wrong token.
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $token, 'sub-1', 'mallory', 'Mallory'), 'wrong username');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $token, 'sub-1', 'anna2', 'X'), 'near-miss username');
        // Change the first character to one it is not, so the wrong token never equals the real one.
        $wrongToken = ($token[0] === 'x' ? 'y' : 'x').substr($token, 1);
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $wrongToken, 'sub-1', 'anna', 'Anna'), 'wrong token');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, '', 'sub-1', 'anna', 'Anna'), 'no token');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $token, '', 'anna', 'Anna'), 'no subject');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $token, str_repeat('s', 256), 'anna', 'Anna'), 'subject over 255 bytes');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $token, 'sub-1', '../anna', 'Anna'), 'username outside the rule');
        $this->assertSame(0, FederatedIdentity::query()->count());

        // None of those spent the token: the rightful person can still use it.
        $identity = $this->acceptance()->accept($this->partner, $token, 'sub-1', 'ANNA', 'Anna');
        $this->assertSame('active', $identity->state);
        $this->assertSame('anna@home.example', $identity->home_address);
        $this->assertSame('sub-1', $identity->subject);
    }

    public function test_email_never_matches_an_invitation(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');

        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna@home.example', 'Anna'));
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna@example.test', 'Anna'));
    }

    public function test_a_token_works_once(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', 'Anna');

        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-2', 'anna', 'Anna'), 'replayed by another subject');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', 'Anna'), 'replayed by the same subject');
        $this->assertSame(1, FederatedIdentity::query()->count());
        $this->assertSame('accepted', FederationInvite::query()->firstOrFail()->state);
        $this->assertNull(FederationInvite::query()->firstOrFail()->pending_username);
    }

    public function test_an_expired_token_is_refused_and_can_be_replaced(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        FederationInvite::query()->update(['expires_at' => now()->subSecond()]);

        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', 'Anna'));

        // The lapsed invitation does not hold the person's slot: a new one replaces it.
        $fresh = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $this->assertNotSame($created['token'], $fresh['token']);
        $this->assertSame(1, FederationInvite::query()->where('state', 'pending')->count());
        $this->assertSame(1, FederationInvite::query()->where('state', 'revoked')->count());
    }

    public function test_a_token_of_one_partner_does_not_work_at_another(): void
    {
        $other = $this->approvedPartner('https://other.example');
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');

        $this->assertRefused(fn () => $this->acceptance()->accept($other, $created['token'], 'sub-1', 'anna', 'Anna'));
        $this->assertSame(0, FederatedIdentity::query()->count());
    }

    public function test_an_invitation_of_a_suspended_or_removed_partner_is_void(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $service = $this->app->make(PartnerService::class);

        $service->suspend($this->partner->id);
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner->refresh(), $created['token'], 'sub-1', 'anna', 'Anna'), 'suspended');

        $service->approve($this->partner->id, $this->partner->issuer, 'alice');
        $service->remove($this->partner->id);
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner->refresh(), $created['token'], 'sub-1', 'anna', 'Anna'), 'removed');
        $this->assertSame('revoked', FederationInvite::query()->firstOrFail()->state);
    }

    public function test_a_stale_approved_partner_object_cannot_accept_after_a_suspend(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $stale = Partner::query()->findOrFail($this->partner->id);
        $this->assertTrue($stale->isApproved());

        $this->app->make(PartnerService::class)->suspend($this->partner->id);

        $this->assertRefused(fn () => $this->acceptance()->accept($stale, $created['token'], 'sub-1', 'anna', 'Anna'), 'stale partner');
        $this->assertSame(0, FederatedIdentity::query()->count());
        $this->assertSame(FederationInvite::PENDING, FederationInvite::query()->firstOrFail()->state);
    }

    public function test_a_pending_partner_cannot_invite(): void
    {
        $this->discovery->serve('https://new.example', FakePartnerDiscovery::documentFor('https://new.example'));
        $pending = $this->app->make(PartnerService::class)->add('https://new.example', 'metadata_document', null, null, 'alice');

        $refused = $this->adminCreateRefused($this->adminBearerToken(), self::INVITATION, ['partnerId' => (string) $pending->id, 'homeUsername' => 'anna']);
        $this->assertSame(['forbidden', 'partner_not_approved'], [$refused['type'], $refused['code']]);
    }

    public function test_invitation_refusals_for_the_admin(): void
    {
        $token = $this->adminBearerToken();
        $partnerId = (string) $this->partner->id;
        $refused = fn (array $object): array => $this->adminCreateRefused($token, self::INVITATION, ['partnerId' => $partnerId, ...$object]);

        $this->assertSame(['invalidProperties', 'invalid_home_username'], [$refused(['homeUsername' => 'bad name'])['type'], $refused(['homeUsername' => 'bad name'])['code']]);
        $this->assertSame('invalidProperties', $refused(['homeUsername' => 'anna@home.example'])['type']);
        $this->assertSame('unknown_team', $refused(['homeUsername' => 'anna', 'teams' => ['no-such-team']])['code']);
        $this->assertSame(['homeUsername'], $refused([])['properties']);
        $this->assertSame(['teams'], $refused(['homeUsername' => 'anna', 'teams' => 'design'])['properties']);
        $this->assertSame(['token'], $refused(['homeUsername' => 'anna', 'token' => 'mine'])['properties']);

        $this->adminCreate($token, self::INVITATION, ['partnerId' => $partnerId, 'homeUsername' => 'anna']);
        $this->assertSame(['forbidden', 'invite_exists'], [$refused(['homeUsername' => 'ANNA'])['type'], $refused(['homeUsername' => 'ANNA'])['code']]);
        $this->assertSame('notFound', $this->adminCreateRefused($token, self::INVITATION, ['partnerId' => '99999', 'homeUsername' => 'zed'])['type']);
    }

    public function test_a_person_with_active_access_cannot_be_invited_again(): void
    {
        $this->federatedPerson($this->partner, 'anna', 'sub-anna');

        $this->assertSame('identity_active', $this->adminCreateRefused($this->adminBearerToken(), self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => 'anna'])['code']);
    }

    public function test_the_same_username_at_two_partners_does_not_clash(): void
    {
        $other = $this->approvedPartner('https://other.example');
        $a = $this->federatedPerson($this->partner, 'anna', 'sub-a');
        $b = $this->federatedPerson($other, 'anna', 'sub-b');

        $this->assertNotSame($a->username, $b->username);
    }

    public function test_acceptance_joins_exactly_the_invited_teams(): void
    {
        $this->seedWgwGroup('principals/groups/design', 'Design');
        $this->seedWgwGroup('principals/groups/finance', 'Finance');

        $created = $this->invites()->create($this->partner, 'anna', ['design', 'design'], 'alice');
        $identity = $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', 'Anna');

        $teams = app(GroupDirectoryService::class)->groupsForUser($identity->username);
        $this->assertSame(['principals/groups/design'], array_column($teams, 'id'));
        $user = $this->federatedUser($identity);
        $this->assertFalse($user->is_admin, 'never an org admin');
    }

    public function test_choosing_teams_does_not_rotate_the_link_but_reissue_does(): void
    {
        $this->seedWgwGroup('principals/groups/design', 'Design');
        $token = $this->adminBearerToken();
        $created = $this->adminCreate($token, self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => 'anna']);
        $id = (string) $created['id'];
        $hash = FederationInvite::query()->findOrFail((int) $id)->token_hash;
        $expires = FederationInvite::query()->findOrFail((int) $id)->expires_at->timestamp;

        $this->assertNull($this->adminUpdate($token, self::INVITATION, $id, ['teams' => ['design']]));
        $this->assertSame(['design'], $this->adminList($token, self::INVITATION)[0]['teams']);
        $this->assertSame('unknown_team', $this->adminUpdateRefused($token, self::INVITATION, $id, ['teams' => ['nope']])['code']);
        $this->assertSame(['reissue'], $this->adminUpdateRefused($token, self::INVITATION, $id, ['reissue' => 'yes'])['properties']);
        $this->assertSame($hash, FederationInvite::query()->findOrFail((int) $id)->token_hash, 'a Teams change leaves the token alone');

        // An expired invitation leaves the list, and a reissue brings it back.
        FederationInvite::query()->where('id', (int) $id)->update(['expires_at' => now()->subDay()]);
        $state = (string) $this->adminCall($token, 'FederationInvitation/get', ['ids' => []])['state'];
        $this->assertSame([], $this->adminList($token, self::INVITATION));
        $reissued = (array) $this->adminUpdate($token, self::INVITATION, $id, ['reissue' => true]);
        $this->assertSame([$id], $this->adminCall($token, 'FederationInvitation/changes', ['sinceState' => $state])['created']);
        $row = FederationInvite::query()->findOrFail((int) $id);
        $this->assertNotSame($hash, $row->token_hash);
        $this->assertNotSame((string) $created['token'], (string) $reissued['token']);
        $this->assertStringEndsWith('/federation/invite/'.$reissued['token'], (string) $reissued['link']);
        $this->assertSame($row->expires_at->toIso8601String(), $reissued['expiresAt']);
        $this->assertGreaterThan($expires - 5, $row->expires_at->timestamp, 'the expiry moves with the token');

        // The old link is dead, the new one works.
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, (string) $created['token'], 'sub-1', 'anna', 'Anna'));
        $this->acceptance()->accept($this->partner, (string) $reissued['token'], 'sub-1', 'anna', 'Anna');
    }

    public function test_a_refused_reissue_keeps_the_old_teams(): void
    {
        $this->seedWgwGroup('principals/groups/design', 'Design');
        $token = $this->adminBearerToken();
        $created = $this->adminCreate($token, self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => 'anna']);
        $id = (string) $created['id'];
        $this->app->make(PartnerService::class)->suspend($this->partner->id);

        $refused = $this->adminUpdateRefused($token, self::INVITATION, $id, ['teams' => ['design'], 'reissue' => true]);
        $this->assertSame('partner_not_approved', $refused['code']);
        $invite = FederationInvite::query()->findOrFail((int) $id);
        $this->assertSame([], json_decode((string) $invite->team_slugs, true), 'the Teams change is rolled back');
    }

    public function test_revoke_and_closed_invitations(): void
    {
        $token = $this->adminBearerToken();
        $created = $this->adminCreate($token, self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => 'anna']);
        $id = (string) $created['id'];

        $this->adminDestroy($token, self::INVITATION, $id);
        $this->assertSame([], $this->adminList($token, self::INVITATION));
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, (string) $created['token'], 'sub-1', 'anna', 'Anna'));
        $this->assertSame('invite_closed', $this->adminDestroyRefused($token, self::INVITATION, $id)['code']);
        $this->assertSame('invite_closed', $this->adminUpdateRefused($token, self::INVITATION, $id, ['reissue' => true])['code']);
        $this->assertSame('invite_closed', $this->adminUpdateRefused($token, self::INVITATION, $id, ['teams' => []])['code']);
        $this->assertSame('notFound', $this->adminDestroyRefused($token, self::INVITATION, '99999')['type']);
        $this->assertSame('notFound', $this->adminDestroyRefused($token, self::INVITATION, 'abc')['type']);

        // The person can be invited again after a revoke.
        $this->adminCreate($token, self::INVITATION, ['partnerId' => (string) $this->partner->id, 'homeUsername' => 'anna']);
    }

    public function test_a_blocked_person_stays_blocked_whatever_a_new_invitation_says(): void
    {
        $person = $this->federatedPerson($this->partner, 'anna', 'sub-anna');
        $this->adminUpdate($this->adminBearerToken(), 'FederationIdentity', (string) $person->id, ['state' => 'blocked']);

        // A token minted before the block (or by a path that skipped the admin check) still does nothing.
        $created = FederationInvite::query()->create([
            'partner_id' => $this->partner->id,
            'home_username' => 'anna',
            'pending_username' => 'anna',
            'team_slugs' => '[]',
            'token_hash' => FederationInvites::hashToken('stale-token'),
            'state' => 'pending',
            'created_by' => 'alice',
            'created_at' => now(),
            'expires_at' => now()->addDay(),
        ]);
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, 'stale-token', 'sub-anna', 'anna', 'Anna'), 'same subject');
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, 'stale-token', 'sub-new', 'anna', 'Anna'), 'new subject, same home address');
        $this->assertSame('pending', $created->refresh()->state, 'a refused acceptance leaves the invitation as it was');
        $this->assertSame('blocked', $person->refresh()->state);
        $this->assertSame(1, FederatedIdentity::query()->count());
    }

    public function test_a_failed_acceptance_commits_nothing(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $this->federatedPerson($this->partner, 'zed', 'sub-1');
        $users = User::query()->count();

        // The subject already has a row at this partner: refused, and nothing is left behind.
        $this->assertRefused(fn () => $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', 'Anna'));
        $this->assertSame($users, User::query()->count());
        $this->assertSame('pending', FederationInvite::query()->where('home_username', 'anna')->firstOrFail()->state);
    }

    public function test_display_name_from_the_home_is_cleaned(): void
    {
        $created = $this->invites()->create($this->partner, 'anna', [], 'alice');
        $identity = $this->acceptance()->accept($this->partner, $created['token'], 'sub-1', 'anna', "  <b>An\x00na</b>\n".str_repeat('x', 400));

        $name = (string) Principal::forUsername($identity->username)?->displayname;
        $this->assertLessThanOrEqual(255, strlen($name));
        $this->assertDoesNotMatchRegularExpression('/[\x00-\x1f]/', $name);
        $this->assertSame('anna', FederatedIdentityAcceptance::cleanDisplayName('   ', 'anna'));
    }
}
