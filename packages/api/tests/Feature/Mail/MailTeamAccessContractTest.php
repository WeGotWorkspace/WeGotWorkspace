<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Mail\InteractsWithMailAccounts;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Who may use a Team's mailbox over JMAP (#401): its members, and only while
 * they stay members. bob is team admin of t1, dave a plain member, carol is
 * not in t1.
 */
final class MailTeamAccessContractTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use InteractsWithMailAccounts;

    private GroupMember $membership;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        Cache::flush();
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $t1 = $this->seedWgwGroup('principals/groups/t1', 'T1');
        $this->addPrincipalToGroup($t1, $this->principal('bob'));
        $this->membership = $this->addPrincipalToGroup($t1, $this->principal('dave'));
        app(TeamRoles::class)->appoint('t1', 'bob');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_members_use_the_team_mailbox_and_others_do_not(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob', 't1');

        $session = $this->asMailUser('dave')->getJson('/api/v1/jmap/session')->assertOk()->json();
        $this->assertSame('team', $session['accounts'][$accountId]['accountCapabilities']['https://wegotworkspace.org/jmap/mail-account']['kind']);
        $folders = $this->mailCall('dave', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);
        $this->assertNotEmpty($folders['list']);

        $carolSession = $this->asMailUser('carol')->getJson('/api/v1/jmap/session')->assertOk()->json();
        $this->assertArrayNotHasKey($accountId, $carolSession['accounts']);
        $response = $this->mailJmap('carol', [['Mailbox/get', ['accountId' => $accountId, 'ids' => null], 'c']]);
        $this->assertSame('accountNotFound', $response->json('methodResponses.0.1.type'));
        $this->asMailUser('carol')->get('/api/v1/jmap/download/'.$accountId.'/mb-e1/x')->assertStatus(404);
    }

    public function test_a_member_who_leaves_the_team_loses_the_mailbox_at_once(): void
    {
        $accountId = $this->connectMailAccount('bob', 'bob', 't1');
        $this->mailCall('dave', 'Mailbox/get', ['accountId' => $accountId, 'ids' => null]);

        $this->membership->delete();
        Cache::flush();

        $response = $this->mailJmap('dave', [['Mailbox/get', ['accountId' => $accountId, 'ids' => null], 'c']]);
        $this->assertSame('accountNotFound', $response->json('methodResponses.0.1.type'));
        $this->asMailUser('dave')->get('/api/v1/jmap/download/'.$accountId.'/mb-e1/x')->assertStatus(404);
    }

    private function principal(string $username): Principal
    {
        $principal = Principal::forUsername($username);
        $this->assertNotNull($principal);

        return $principal;
    }
}
