<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Models\CalendarReplyMailbox;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Calendars\HostIpResolver;
use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Calendars\Imip\ImipMailboxObjects;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapTransport;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\Cache;
use Tests\Support\Calendars\CalendarExtrasJmapClient;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\Calendars\CalendarJmapResult;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\FakeImapServer;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The reply mailbox (#1589): the `CalendarReplyMailbox` singleton and
 * `CalendarReplyMailbox/test` (JMAP since #3228, formerly
 * `GET|PUT|DELETE /api/v1/calendars/reply-mailbox` and `POST .../test`), and
 * Mailbox/get (vendor urn:wgw:jmap:mail) over the same stored mailbox.
 */
final class CalendarReplyMailboxApiTest extends WgwDatabaseTestCase
{
    use CalendarExtrasOverJmap;
    use CalendarsTestFixtures;

    private string $token = '';

    private FakeImapServer $server;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        Cache::flush();
        $this->token = $this->issueBearerTokenFor('bob');
        $this->server = new FakeImapServer(
            messages: [1 => [
                'headers' => "Authentication-Results: mx.receiver.test; dmarc=pass header.from=example.test\r\nFrom: a@example.test\r\n\r\n",
                'structure' => '("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 1 NIL NIL NIL NIL)',
            ]],
            login: 'bob@example.test',
            password: 'mailbox-pass',
        );
        $this->app->instance(ImapTransport::class, $this->server);
    }

    public function test_nothing_connected_by_default(): void
    {
        $this->mailbox()->setting('CalendarReplyMailbox')
            ->assertSucceeded()
            ->assertExactJson(['mailbox' => null]);
    }

    public function test_connect_stores_settings_and_never_returns_the_password(): void
    {
        $this->allowAnyHost();

        $response = $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $response->assertJsonPath('mailbox.host', 'imap.example.test')
            ->assertJsonPath('mailbox.port', 993)
            ->assertJsonPath('mailbox.username', 'bob@example.test')
            ->assertJsonPath('mailbox.folder', 'INBOX')
            ->assertJsonPath('mailbox.passwordSet', true)
            ->assertJsonPath('mailbox.trustedServer', 'mx.receiver.test')
            ->assertJsonPath('mailbox.senderCheck', 'receiving_server')
            ->assertJsonPath('mailbox.active', true)
            ->assertJsonPath('mailbox.lastError', null);
        $this->assertStringNotContainsString('mailbox-pass', (string) json_encode($response->jmap()));
        $row = CalendarReplyMailbox::query()->find('bob');
        $this->assertSame(1, $row?->uidvalidity, 'reading starts at the connection, not at the first poll');
        $this->assertSame(1, $row?->last_uid);
        $this->assertStringNotContainsString(
            'mailbox-pass',
            (string) json_encode($this->mailbox()->setting('CalendarReplyMailbox')->assertSucceeded()->jmap()),
        );
    }

    public function test_a_mailbox_whose_server_does_not_stamp_mail_is_checked_by_dkim(): void
    {
        $this->allowAnyHost();
        $this->server->messages[1]['headers'] = "From: a@example.test\r\n\r\n";

        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded()
            ->assertJsonPath('mailbox.trustedServer', null)
            ->assertJsonPath('mailbox.senderCheck', 'dkim')
            ->assertJsonPath('mailbox.lastError', null);
    }

    public function test_first_save_needs_a_password(): void
    {
        $this->allowAnyHost();

        $this->putMailbox([])->assertSetError('invalidProperties');
        $this->assertSame(0, CalendarReplyMailbox::query()->count());
    }

    public function test_wrong_password_is_refused_and_nothing_is_stored(): void
    {
        $this->allowAnyHost();

        $this->assertInvalid($this->putMailbox(['password' => 'wrong']), 'auth_failed');
        $this->assertSame(0, CalendarReplyMailbox::query()->count());
    }

    public function test_saving_without_a_password_keeps_the_stored_one(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $this->putMailbox(['folder' => 'INBOX'])->assertSucceeded()->assertJsonPath('mailbox.passwordSet', true);
    }

    public function test_changing_the_host_needs_a_new_password(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();
        $opens = $this->server->opens;

        $this->putMailbox(['host' => 'imap.attacker.example'])->assertSetError('invalidProperties');
        $this->putMailbox(['port' => 1993])->assertSetError('invalidProperties');

        $this->assertSame($opens, $this->server->opens);
    }

    public function test_private_hosts_are_refused_by_default(): void
    {
        config(['wgw.imip_allow_private_hosts' => false]);

        $this->assertInvalid($this->putMailbox(['host' => '127.0.0.1', 'password' => 'mailbox-pass']), 'host_not_allowed');
        $this->assertInvalid($this->putMailbox(['host' => '10.1.2.3', 'password' => 'mailbox-pass']), 'host_not_allowed');
        $this->assertSame(0, $this->server->opens);
    }

    public function test_invalid_fields_are_invalid_properties(): void
    {
        $this->allowAnyHost();

        $this->putMailbox(['security' => 'none', 'password' => 'x'])->assertSetError('invalidProperties');
        $this->putMailbox(['port' => 70000, 'password' => 'x'])->assertSetError('invalidProperties');
        $this->putMailbox(['host' => 'imap example', 'password' => 'x'])->assertSetError('invalidProperties');
        $this->putMailbox(['username' => "a\r\nb", 'password' => 'x'])->assertSetError('invalidProperties');
        $this->assertSame(0, $this->server->opens);
    }

    public function test_logins_from_save_and_test_are_rate_limited(): void
    {
        $this->allowAnyHost();

        for ($i = 0; $i < 10; $i++) {
            $this->assertInvalid($this->putMailbox(['password' => 'wrong']));
        }

        $limited = $this->putMailbox(['password' => 'mailbox-pass'])->assertSetError('rateLimit');
        $this->assertGreaterThan(0, $limited->error()['retryAfter'] ?? 0);
    }

    public function test_test_method_needs_a_mailbox_and_refreshes_it(): void
    {
        $this->allowAnyHost();
        $this->mailbox()->testReplyMailbox()->assertSetError('notFound');

        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();
        CalendarReplyMailbox::query()->update(['enabled' => false, 'last_error_code' => 'auth_failed']);

        $this->mailbox()->testReplyMailbox()
            ->assertSucceeded()
            ->assertJsonPath('mailbox.active', true)
            ->assertJsonPath('mailbox.lastError', null);
    }

    public function test_mailbox_get_lists_the_stored_mailbox_as_jmap_mailboxes(): void
    {
        $this->allowAnyHost();
        $session = $this->withBearer($this->token)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertSame(
            ['maxMailboxDepth' => null, 'maxSizeMailboxName' => 255, 'mayCreateTopLevelMailbox' => false],
            $session->json('accounts.bob.accountCapabilities')[JmapCapabilities::MAIL] ?? null,
        );

        $none = $this->mailboxGet(['ids' => null]);
        $this->assertSame([], $none[1]['list'], 'no mailbox connected: no Mailboxes');

        $this->server->list = ['(\\HasChildren) "/" "INBOX"', '(\\HasNoChildren) "/" "INBOX/Replies"', '(\\Sent) "/" "Sent"'];
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $all = $this->mailboxGet(['ids' => null, 'properties' => ['name', 'parentId', 'role']]);
        $this->assertSame('Mailbox/get', $all[0]);
        $this->assertSame('bob', $all[1]['accountId']);
        $this->assertNotSame('', $all[1]['state']);
        $inboxId = ImipMailboxObjects::id('INBOX');
        $this->assertSame([
            ['id' => $inboxId, 'name' => 'INBOX', 'parentId' => null, 'role' => 'inbox'],
            ['id' => ImipMailboxObjects::id('INBOX/Replies'), 'name' => 'Replies', 'parentId' => $inboxId, 'role' => null],
            ['id' => ImipMailboxObjects::id('Sent'), 'name' => 'Sent', 'parentId' => null, 'role' => 'sent'],
        ], $all[1]['list']);

        $some = $this->mailboxGet(['ids' => [$inboxId, 'Mnope']]);
        $this->assertSame([$inboxId], array_column($some[1]['list'], 'id'));
        $this->assertSame(['Mnope'], $some[1]['notFound']);
    }

    public function test_mailbox_get_is_only_the_callers_own_account(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $response = $this->withBearer($this->issueBearerTokenFor('alice'))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::MAIL],
            'methodCalls' => [['Mailbox/get', ['accountId' => 'bob', 'ids' => null], 'c0']],
        ])->assertOk()->json('methodResponses.0');

        $this->assertSame('error', $response[0]);
        $this->assertSame('accountNotFound', $response[1]['type']);
        $this->assertSame(1, $this->server->opens, 'only bob\'s own save logged in');
    }

    public function test_mailbox_get_counts_as_a_mailbox_login(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();
        for ($i = 0; $i < 9; $i++) {
            $this->assertSame('Mailbox/get', $this->mailboxGet(['ids' => null])[0]);
        }

        $limited = $this->mailboxGet(['ids' => null]);
        $this->assertSame('error', $limited[0]);
        $this->assertSame('serverUnavailable', $limited[1]['type']);
        $this->assertGreaterThan(0, $limited[1]['retryAfter']);
    }

    public function test_mailbox_get_says_why_the_mailbox_cannot_be_opened(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();
        $this->server->password = 'changed-elsewhere';

        $failed = $this->mailboxGet(['ids' => null]);
        $this->assertSame('error', $failed[0]);
        $this->assertSame('serverFail', $failed[1]['type']);
        $this->assertSame('auth_failed', $failed[1]['code']);
    }

    public function test_a_folder_is_chosen_by_mailbox_id(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded()
            ->assertJsonPath('mailbox.folderId', ImipMailboxObjects::id('INBOX'));

        $this->server->list = ['(\\HasNoChildren) "/" "INBOX"', '(\\HasNoChildren) "/" "Calendar replies"'];
        $this->server->folder = 'Calendar replies';
        $this->putMailbox(['folderId' => ImipMailboxObjects::id('Calendar replies')])
            ->assertSucceeded()
            ->assertJsonPath('mailbox.folder', 'Calendar replies')
            ->assertJsonPath('mailbox.folderId', ImipMailboxObjects::id('Calendar replies'));

        $this->assertInvalid($this->putMailbox(['folderId' => 'Mgone']), 'folder_missing');
        $this->putMailbox(['folderId' => 'not an id'])->assertSetError('invalidProperties');
        $this->assertSame('Calendar replies', CalendarReplyMailbox::query()->find('bob')?->folder);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array{0: string, 1: array<string, mixed>}
     */
    private function mailboxGet(array $args): array
    {
        return $this->withBearer($this->token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::MAIL],
            'methodCalls' => [['Mailbox/get', ['accountId' => 'bob', ...$args], 'c0']],
        ])->assertOk()->json('methodResponses.0');
    }

    public function test_disconnect_removes_the_mailbox(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $this->mailbox()->updateSetting('CalendarReplyMailbox', ['mailbox' => null])->assertSucceeded();

        $this->assertSame(0, CalendarReplyMailbox::query()->count());
    }

    public function test_a_users_mailbox_goes_with_the_user(): void
    {
        $this->allowAnyHost();
        $this->putMailbox(['password' => 'mailbox-pass'])->assertSucceeded();

        $this->app->make(AdminUserProvisionerService::class)->delete('bob');

        $this->assertSame(0, CalendarReplyMailbox::query()->count());
    }

    /**
     * Connect or change the mailbox: the old REST `PUT` body under `mailbox`.
     *
     * @param  array<string, mixed>  $overrides
     */
    private function putMailbox(array $overrides): CalendarJmapResult
    {
        return $this->mailbox()->updateSetting('CalendarReplyMailbox', ['mailbox' => $overrides + [
            'host' => 'imap.example.test',
            'security' => 'ssl',
            'username' => 'bob@example.test',
        ]]);
    }

    private function mailbox(): CalendarExtrasJmapClient
    {
        return $this->calendarExtrasAs('bob', $this->token);
    }

    /** REST 400/422: `invalidProperties`, with the REST error code when one is given. */
    private function assertInvalid(CalendarJmapResult $result, ?string $code = null): void
    {
        $result->assertSetError('invalidProperties');
        if ($code !== null) {
            $this->assertSame($code, $result->error()['wgw:code'] ?? null);
        }
    }

    private function allowAnyHost(): void
    {
        $this->app->instance(ImipEndpointResolver::class, new class(new HostIpResolver) extends ImipEndpointResolver
        {
            public function resolve(string $host, int $port, string $security): ImapEndpoint
            {
                return new ImapEndpoint($host, '192.0.2.10', $port, $security);
            }
        });
    }
}
