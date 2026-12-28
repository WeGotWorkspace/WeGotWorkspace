<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\Principal;
use App\Services\Admin\AdminGroupManagementService;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Calendars\HostIpResolver;
use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapTransport;
use App\Services\Mail\MailSmtpGateway;
use App\Services\Teams\TeamRoles;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Testing\TestResponse;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakeImapServer;
use Tests\Support\Mail\FakeMailSmtpGateway;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `GET|PUT|DELETE /api/v1/mail/account`, `POST .../test`, and the same under
 * `/teams/{teamSlug}` for Team admins (#401 chunk C).
 *
 * bob is team admin of t1; dave is a plain member of t1; carol is not in t1.
 */
final class MailAccountApiTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    /** @var array<string, string> */
    private array $tokens = [];

    private FakeImapServer $imap;

    private FakeMailSmtpGateway $smtp;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        Cache::flush();
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $t1 = $this->seedWgwGroup('principals/groups/t1', 'T1');
        foreach (['bob', 'dave'] as $member) {
            $principal = Principal::forUsername($member);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($t1, $principal);
        }
        app(TeamRoles::class)->appoint('t1', 'bob');

        $this->imap = new FakeImapServer(messages: [], login: 'bob@example.test', password: 'mailbox-pass');
        $this->app->instance(ImapTransport::class, $this->imap);
        $this->smtp = new FakeMailSmtpGateway;
        $this->app->instance(MailSmtpGateway::class, $this->smtp);
        $this->app->instance(ImipEndpointResolver::class, new class(new HostIpResolver) extends ImipEndpointResolver
        {
            public function resolve(string $host, int $port, string $security): ImapEndpoint
            {
                return new ImapEndpoint($host, '192.0.2.10', $port, $security);
            }
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_nothing_connected_by_default(): void
    {
        $this->asUser('bob')->getJson('/api/v1/mail/account')->assertOk()->assertExactJson(['account' => null]);
    }

    public function test_connect_logs_in_to_both_servers_and_never_returns_a_password(): void
    {
        $response = $this->putAccount('bob', 'mail/account', $this->body())->assertOk();

        $response->assertJsonPath('account.kind', 'personal')
            ->assertJsonPath('account.teamSlug', null)
            ->assertJsonPath('account.email', 'bob@example.test')
            ->assertJsonPath('account.imap.port', 993)
            ->assertJsonPath('account.smtp.port', 587)
            ->assertJsonPath('account.smtp.username', null)
            ->assertJsonPath('account.passwordSet', true)
            ->assertJsonPath('account.status', 'ok');
        $this->assertMatchesRegularExpression('/^mail-[a-z0-9]{10}$/', (string) $response->json('account.accountId'));
        $this->assertStringNotContainsString('mailbox-pass', (string) $response->getContent());
        $this->assertSame(1, $this->imap->opens);
        $this->assertSame(1, $this->smtp->logins);
        $row = MailAccount::query()->firstOrFail();
        $this->assertStringNotContainsString('mailbox-pass', $row->imap_password_enc);
        $this->assertStringNotContainsString('imap.example.test', $row->jmap_id);
    }

    public function test_changing_the_imap_host_drops_the_chosen_folder_roles(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        MailAccount::query()->update(['folder_roles' => json_encode(['sent' => 'Verzonden'])]);

        $this->putAccount('bob', 'mail/account', $this->body(['name' => 'Bob B', 'imap' => ['password' => null]]))->assertOk();
        $this->assertNotNull(MailAccount::query()->firstOrFail()->folder_roles);

        $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['host' => 'imap.other.example']]))->assertOk();
        $this->assertNull(MailAccount::query()->firstOrFail()->folder_roles);
    }

    public function test_wrong_imap_password_is_422_and_nothing_is_stored(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['password' => 'wrong']]))
            ->assertStatus(422)->assertJsonPath('code', 'auth_failed');
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_wrong_smtp_password_is_422_and_nothing_is_stored(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body(['smtp' => ['password' => 'other']]))
            ->assertStatus(422)->assertJsonPath('code', 'smtp_auth_failed');
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_first_save_needs_a_password_and_a_later_save_keeps_it(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['password' => null]]))->assertStatus(400);
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $id = MailAccount::query()->value('jmap_id');

        $this->putAccount('bob', 'mail/account', $this->body(['name' => 'Bob B', 'imap' => ['password' => null]]))
            ->assertOk()->assertJsonPath('account.name', 'Bob B')->assertJsonPath('account.accountId', $id);
    }

    public function test_changing_a_host_needs_the_password_again(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $opens = $this->imap->opens;

        $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['host' => 'imap.attacker.example', 'password' => null]]))->assertStatus(400);
        $this->putAccount('bob', 'mail/account', $this->body(['smtp' => ['host' => 'smtp.attacker.example'], 'imap' => ['password' => null]]))->assertStatus(400);
        $this->assertSame($opens, $this->imap->opens);
    }

    public function test_a_stored_smtp_password_never_goes_to_a_new_smtp_host(): void
    {
        $this->smtp->password = 'smtp-pass';
        $this->putAccount('bob', 'mail/account', $this->body(['smtp' => ['password' => 'smtp-pass']]))->assertOk();
        $logins = $this->smtp->logins;

        $moved = $this->body([
            'imap' => ['host' => 'imap.other.example', 'password' => 'mailbox-pass'],
            'smtp' => ['host' => 'smtp.attacker.example'],
        ]);
        unset($moved['smtp']['password']);
        $this->putAccount('bob', 'mail/account', $moved)->assertStatus(400);
        $this->assertSame($logins, $this->smtp->logins);

        $this->putAccount('bob', 'mail/account', $this->body(['smtp' => ['password' => 'smtp-pass']]))->assertOk();
    }

    public function test_deleting_the_user_removes_their_account_and_its_index(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $this->indexSomething();

        app(AdminUserProvisionerService::class)->delete('bob');

        $this->assertSame(0, MailAccount::query()->count());
        $this->assertSame(0, MailMailbox::query()->count());
    }

    public function test_deleting_the_team_removes_its_account_and_its_index(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $this->putAccount('bob', 'teams/t1/mail/account', $this->body())->assertOk();
        $this->indexSomething();

        app(AdminGroupManagementService::class)->delete('t1');

        $this->assertSame(['user'], MailAccount::query()->pluck('owner_type')->all());
        $personal = MailAccount::query()->value('id');
        $this->assertSame([$personal], MailMailbox::query()->distinct()->pluck('account_id')->all());
    }

    public function test_private_hosts_are_refused_by_default(): void
    {
        $this->app->forgetInstance(ImipEndpointResolver::class);
        $this->app->instance(ImipEndpointResolver::class, new ImipEndpointResolver(new HostIpResolver));
        config(['wgw.imip_allow_private_hosts' => false]);

        $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['host' => '127.0.0.1']]))
            ->assertStatus(422)->assertJsonPath('code', 'host_not_allowed');
        $this->assertSame(0, $this->imap->opens);
    }

    public function test_test_marks_a_refused_login_as_needs_attention_and_a_good_one_clears_it(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $this->imap->password = 'changed';

        $this->asUser('bob')->postJson('/api/v1/mail/account/test')->assertStatus(422);
        $this->asUser('bob')->getJson('/api/v1/mail/account')
            ->assertJsonPath('account.status', 'needs_attention')
            ->assertJsonPath('account.lastError', 'auth_failed');

        $this->imap->password = 'mailbox-pass';
        $this->asUser('bob')->postJson('/api/v1/mail/account/test')->assertOk()->assertJsonPath('account.status', 'ok');
    }

    public function test_delete_removes_the_account(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();

        $this->asUser('bob')->deleteJson('/api/v1/mail/account')->assertNoContent();
        $this->assertSame(0, MailAccount::query()->count());
        $this->asUser('bob')->deleteJson('/api/v1/mail/account')->assertNoContent();
    }

    public function test_a_team_admin_reads_tests_and_removes_the_team_mailbox(): void
    {
        $this->putAccount('bob', 'teams/t1/mail/account', $this->body())->assertOk();

        $this->asUser('bob')->getJson('/api/v1/teams/t1/mail/account')->assertOk()
            ->assertJsonPath('account.kind', 'team')->assertJsonPath('account.teamSlug', 't1');
        $this->asUser('bob')->postJson('/api/v1/teams/t1/mail/account/test')->assertOk()
            ->assertJsonPath('account.status', 'ok');
        $this->asUser('bob')->deleteJson('/api/v1/teams/t1/mail/account')->assertNoContent();
        $this->assertSame(0, MailAccount::query()->count());
    }

    public function test_one_personal_account_per_user_and_one_per_team(): void
    {
        $this->putAccount('bob', 'mail/account', $this->body())->assertOk();
        $this->putAccount('bob', 'mail/account', $this->body(['email' => 'b2@example.test']))->assertOk();
        $this->putAccount('bob', 'teams/t1/mail/account', $this->body())->assertOk()->assertJsonPath('account.kind', 'team')
            ->assertJsonPath('account.teamSlug', 't1');
        $this->putAccount('bob', 'teams/t1/mail/account', $this->body(['name' => 'T1 desk']))->assertOk();

        $this->assertSame(2, MailAccount::query()->count());
    }

    public function test_only_a_team_admin_of_that_team_manages_its_account(): void
    {
        foreach (['dave', 'carol'] as $caller) {
            $this->asUser($caller)->getJson('/api/v1/teams/t1/mail/account')->assertStatus(404);
            $this->putAccount($caller, 'teams/t1/mail/account', $this->body())->assertStatus(404);
            $this->asUser($caller)->postJson('/api/v1/teams/t1/mail/account/test')->assertStatus(404);
            $this->asUser($caller)->deleteJson('/api/v1/teams/t1/mail/account')->assertStatus(404);
        }
        $this->assertSame(0, $this->imap->opens);
        $this->putAccount('bob', 'teams/t1/mail/account', $this->body())->assertOk();
        $this->asUser('dave')->deleteJson('/api/v1/teams/t1/mail/account')->assertStatus(404);
        $this->assertSame(1, MailAccount::query()->count());
    }

    public function test_logins_are_rate_limited(): void
    {
        for ($i = 0; $i < 10; $i++) {
            $this->putAccount('bob', 'mail/account', $this->body(['imap' => ['password' => 'wrong']]))->assertStatus(422);
        }
        $this->putAccount('bob', 'mail/account', $this->body())->assertStatus(429)->assertHeader('Retry-After');
    }

    /** One folder row in the index of every stored account. */
    private function indexSomething(): void
    {
        foreach (MailAccount::query()->get() as $account) {
            MailMailbox::query()->create([
                'account_id' => $account->id, 'imap_name' => 'INBOX', 'name_hash' => sha1('INBOX'), 'name' => 'Inbox',
                'role' => 'inbox', 'sort_order' => 0, 'fully_indexed' => false, 'total_emails' => 0, 'unread_emails' => 0,
            ]);
        }
    }

    /**
     * @param  array<string, mixed>  $override
     * @return array<string, mixed>
     */
    private function body(array $override = []): array
    {
        $body = [
            'name' => 'Bob',
            'email' => 'bob@example.test',
            'imap' => ['host' => 'imap.example.test', 'security' => 'ssl', 'username' => 'bob@example.test', 'password' => 'mailbox-pass'],
            'smtp' => ['host' => 'smtp.example.test', 'security' => 'starttls', 'username' => null, 'password' => null],
        ];
        foreach ($override as $key => $value) {
            $body[$key] = is_array($value) ? array_replace($body[$key], $value) : $value;
        }

        return $body;
    }

    /**
     * @param  array<string, mixed>  $body
     * @return TestResponse<Response>
     */
    private function putAccount(string $user, string $path, array $body): TestResponse
    {
        return $this->asUser($user)->putJson('/api/v1/'.$path, $body);
    }

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
