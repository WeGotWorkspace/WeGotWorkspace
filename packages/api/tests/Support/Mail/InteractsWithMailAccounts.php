<?php

declare(strict_types=1);

namespace Tests\Support\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Mail\MailSmtpGateway;
use Illuminate\Http\Response;
use Illuminate\Testing\TestResponse;
use Tests\Support\ImapTestServer;
use Tests\Support\InteractsWithImapTestServer;

/**
 * Connects a WGW user's mail account to the Dovecot test server through the
 * REST endpoint (SMTP faked), and calls JMAP mail methods on it (#401).
 */
trait InteractsWithMailAccounts
{
    use InteractsWithImapTestServer;

    protected FakeMailSmtpGateway $smtp;

    /** @var array<string, string> */
    private array $mailTokens = [];

    /** Connect `$wgwUser`'s personal mail account to Dovecot `$imapUser`; returns the JMAP account id. */
    protected function connectMailAccount(string $wgwUser, string $imapUser, ?string $team = null, bool $realSmtp = false): string
    {
        $server = $this->imapTestServer();
        config(['wgw.imip_allow_private_hosts' => true]);
        $imap = $server->account($imapUser);
        if ($realSmtp) {
            if (! $server->smtpReachable()) {
                if (getenv('WGW_TEST_IMAP_REQUIRED') === '1') {
                    $this->fail('The test SMTP relay is not reachable on port '.$server->smtpPort.'.');
                }
                $this->markTestSkipped('The test SMTP relay is not running (rebuild the dovecot image).');
            }
            $this->app->forgetInstance(MailSmtpGateway::class);
        } else {
            // One fake per test: services built for an earlier connect keep the same instance.
            if (isset($this->smtp)) {
                $this->smtp->password = $imap->password;
            } else {
                $this->smtp = new FakeMailSmtpGateway($imap->password);
            }
            $this->app->instance(MailSmtpGateway::class, $this->smtp);
        }
        $path = $team === null ? '/api/v1/mail/account' : '/api/v1/teams/'.$team.'/mail/account';
        $response = $this->asMailUser($wgwUser)->putJson($path, [
            'name' => $imap->displayName,
            'email' => $imap->address(),
            'imap' => ['host' => $server->connectIp, 'port' => $server->tlsPort, 'security' => 'ssl', 'username' => $imap->login, 'password' => $imap->password],
            'smtp' => ['host' => $server->connectIp, 'port' => $server->smtpPort, 'security' => 'ssl', 'username' => null, 'password' => null],
        ]);
        $this->assertSame(200, $response->status(), 'Connecting failed: '.($response->json('code') ?? $response->status()));

        return (string) $response->json('account.accountId');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    protected function mailJmap(string $wgwUser, array $calls): TestResponse
    {
        return $this->asMailUser($wgwUser)->postJson('/api/v1/jmap', [
            'using' => $this->mailUsing(),
            'methodCalls' => $calls,
        ]);
    }

    /** @return list<string> */
    protected function mailUsing(): array
    {
        return [JmapCapabilities::CORE, JmapCapabilities::MAIL_IETF, JmapCapabilities::SUBMISSION];
    }

    /**
     * One call's response arguments; fails on an error response.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    protected function mailCall(string $wgwUser, string $method, array $args): array
    {
        $response = $this->mailJmap($wgwUser, [[$method, $args, 'c']])->assertOk();
        $first = $response->json('methodResponses.0');
        $this->assertSame($method, $first[0], 'JMAP error: '.json_encode($first[1]));

        return $first[1];
    }

    /** The JMAP id of the folder with $role (or display $name). */
    protected function mailboxId(string $accountId, string $roleOrName): string
    {
        $row = MailMailbox::query()->where('role', $roleOrName)->orWhere('name', $roleOrName)->firstOrFail();

        return 'b'.$row->id;
    }

    /** Let the next query fetch every folder again. */
    protected function makeMailboxesStale(): void
    {
        MailMailbox::query()->update(['synced_at' => null]);
    }

    /** The next answer lists the folders again (a folder made over IMAP since then shows up). */
    protected function makeFolderListStale(): void
    {
        MailAccount::query()->update(['last_fetched_at' => null]);
    }

    /** The next calls sign in again, as another device would. */
    protected function forgetMailTokens(): void
    {
        $this->mailTokens = [];
    }

    protected function asMailUser(string $username): static
    {
        $this->mailTokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->mailTokens[$username]);
    }

    protected function testServer(): ImapTestServer
    {
        return $this->imapTestServer();
    }
}
