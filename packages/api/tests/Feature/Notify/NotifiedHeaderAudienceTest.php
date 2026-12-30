<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\Notification;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Notify\NotifiedRecipients;
use Tests\Support\DocsTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `X-Wgw-Notified` names only people the writer may already see (#1662, Epic #2840): a guest
 * learns no member's username, and a member learns no file-share guest's `gst-` name (Project
 * collaborators: see ProjectCollaboratorNotifiedAudienceTest). A colleague is
 * still named, so the writer's tab can wake them.
 *
 * bob owns plan.md and shares it; everyone local shares one Team.
 */
final class NotifiedHeaderAudienceTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use GuestTestFixtures;
    use ThreadsOverJmap;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZD';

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

    public function test_a_colleague_is_still_named(): void
    {
        $this->shareWith('alice');
        $this->comment('alice', $this->issueBearerTokenFor('alice'), 'AA', 'from alice')->assertSucceeded();

        $this->reply('bob', $this->asBobToken(), 'AA', 'AB', 'answer')
            ->assertHeader(NotifiedRecipients::HEADER, 'alice');
        $this->assertSame(1, $this->threadRowsFor('alice'));
    }

    public function test_a_member_replying_to_a_guest_does_not_learn_the_guest_name(): void
    {
        $guest = $this->guestOnShare();
        $this->comment($guest->username, $this->guestBearerToken($guest), 'BA', 'from outside')->assertSucceeded();

        $this->reply('bob', $this->asBobToken(), 'BA', 'BB', 'thanks')
            ->assertHeaderMissing(NotifiedRecipients::HEADER);
        $this->assertSame(1, $this->threadRowsFor($guest->username), 'the guest is still notified');
    }

    public function test_a_guest_replying_learns_no_member_names(): void
    {
        $guest = $this->guestOnShare();
        $token = $this->guestBearerToken($guest);
        $this->comment($guest->username, $token, 'CA', 'from outside')->assertSucceeded();
        $this->reply('bob', $this->asBobToken(), 'CA', 'CB', 'thanks')->assertSucceeded();

        $this->reply($guest->username, $token, 'CA', 'CC', 'and one more')
            ->assertHeaderMissing(NotifiedRecipients::HEADER);
        $this->assertSame(1, $this->threadRowsFor('bob'), 'bob is still notified');
    }

    private function guestOnShare(): GuestIdentity
    {
        $guest = $this->seedGuest();
        $this->shareWith('alice');
        // Accepting an invite turns its grant into exactly this user grant (GuestInvitationAccept).
        $this->assertSame(1, DriveShareGrant::query()->where('grantee_user', 'alice')
            ->update(['grantee_user' => $guest->username]));

        return $guest;
    }

    private function shareWith(string $username): void
    {
        $this->withBearer($this->asBobToken())->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [$username => ['access' => 'comment']],
        ])->assertCreated();
    }

    private function comment(string $account, string $token, string $rootSuffix, string $body): TasksJmapResult
    {
        return $this->threadsAs($account, $token)->createDocThread(self::PATH, [
            'id' => self::ULID_PREFIX.$rootSuffix,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ]);
    }

    private function reply(string $account, string $token, string $rootSuffix, string $suffix, string $body): TasksJmapResult
    {
        return $this->threadsAs($account, $token)->replyDocThread(self::PATH, self::ULID_PREFIX.$rootSuffix, [
            'id' => self::ULID_PREFIX.$suffix,
            'body' => $body,
        ]);
    }

    private function threadRowsFor(string $principal): int
    {
        return Notification::query()
            ->where('principal', $principal)
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count();
    }

    private function asBobToken(): string
    {
        return $this->userBearerToken();
    }
}
