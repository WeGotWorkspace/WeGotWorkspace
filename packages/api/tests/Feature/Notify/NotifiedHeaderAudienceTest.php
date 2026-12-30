<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\Notification;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Notify\NotifiedRecipients;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DocsTestFixtures;
use Tests\Support\GuestTestFixtures;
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
        $this->comment($this->issueBearerTokenFor('alice'), 'AA', 'from alice')->assertCreated();

        $this->reply($this->asBobToken(), 'AA', 'AB', 'answer')
            ->assertOk()
            ->assertHeader(NotifiedRecipients::HEADER, 'alice');
        $this->assertSame(1, $this->threadRowsFor('alice'));
    }

    public function test_a_member_replying_to_a_guest_does_not_learn_the_guest_name(): void
    {
        $guest = $this->guestOnShare();
        $this->comment($this->guestBearerToken($guest), 'BA', 'from outside')->assertCreated();

        $this->reply($this->asBobToken(), 'BA', 'BB', 'thanks')
            ->assertOk()
            ->assertHeaderMissing(NotifiedRecipients::HEADER);
        $this->assertSame(1, $this->threadRowsFor($guest->username), 'the guest is still notified');
    }

    public function test_a_guest_replying_learns_no_member_names(): void
    {
        $guest = $this->guestOnShare();
        $token = $this->guestBearerToken($guest);
        $this->comment($token, 'CA', 'from outside')->assertCreated();
        $this->reply($this->asBobToken(), 'CA', 'CB', 'thanks')->assertOk();

        $this->reply($token, 'CA', 'CC', 'and one more')
            ->assertOk()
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

    /** @return TestResponse<Response> */
    private function comment(string $token, string $rootSuffix, string $body): TestResponse
    {
        return $this->withBearer($token)->postJson($this->threadUrl(null), [
            'id' => self::ULID_PREFIX.$rootSuffix,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ]);
    }

    /** @return TestResponse<Response> */
    private function reply(string $token, string $rootSuffix, string $suffix, string $body): TestResponse
    {
        return $this->withBearer($token)->postJson($this->threadUrl(self::ULID_PREFIX.$rootSuffix.'/replies'), [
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

    private function threadUrl(?string $suffix): string
    {
        return '/api/v1/files/threads'.($suffix !== null ? '/'.$suffix : '').'?path='.urlencode(self::PATH);
    }

    private function asBobToken(): string
    {
        return $this->userBearerToken();
    }
}
