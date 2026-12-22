<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Services\Calendars\Imip\ImapClient;
use App\Services\Calendars\Imip\ImapEndpoint;
use App\Services\Calendars\Imip\ImapFolder;
use App\Services\Calendars\Imip\ImapSocketTransport;
use App\Services\Calendars\Imip\MailHeaders;
use PHPUnit\Framework\TestCase;
use Tests\Support\ImapTestAccount;
use Tests\Support\ImapTestSeed;
use Tests\Support\ImapTestServer;
use Tests\Support\InteractsWithImapTestServer;

/**
 * Logs in to the Dovecot test server, lists folders and reads the seeded
 * thread with the IMAP client. Skips without the server (see
 * {@see InteractsWithImapTestServer}). When the client moves (Epic #401
 * chunk B), only the imports and {@see connect()} change.
 */
final class ImapTestServerSmokeTest extends TestCase
{
    use InteractsWithImapTestServer;

    private ?ImapClient $client = null;

    protected function tearDown(): void
    {
        $this->client?->logout();
        $this->client = null;
        parent::tearDown();
    }

    public function test_lists_the_seeded_folders_with_special_use(): void
    {
        $server = $this->imapTestServer();
        $client = $this->connect($server, $server->account('alice'), ImapEndpoint::SECURITY_SSL);

        $folders = [];
        foreach ($client->folders() as $folder) {
            $folders[$folder->name] = $folder;
        }

        $this->assertEqualsCanonicalizing(array_keys(ImapTestSeed::UIDVALIDITY), array_keys($folders));
        foreach ($folders as $name => $folder) {
            $this->assertSame(ImapTestSeed::DELIMITER, $folder->delimiter, $name);
        }
        foreach (ImapTestSeed::SPECIAL_USE as $name => $attribute) {
            $this->assertContains($attribute, $folders[$name]->flags, $name);
        }
        $this->assertContains('\\haschildren', $folders['Projects']->flags);
    }

    public function test_reads_the_thread_across_inbox_and_sent(): void
    {
        $server = $this->imapTestServer();
        $account = $server->account('alice');
        $client = $this->connect($server, $account, ImapEndpoint::SECURITY_SSL);
        $first = ImapTestSeed::threadMessageId($account, 1);
        $answer = ImapTestSeed::threadMessageId($account, 2);
        $reply = ImapTestSeed::threadMessageId($account, 3);

        $inbox = $client->examine('INBOX');
        $this->assertSame(ImapTestSeed::UIDVALIDITY['INBOX'], $inbox['uidvalidity']);
        $this->assertSame(ImapTestSeed::EXISTS['INBOX'], $inbox['exists']);
        $this->assertSame(ImapTestSeed::EXISTS['INBOX'], $client->highestUid($inbox['exists'], $inbox['uidnext']));

        $headers = $this->headers($client, ImapTestSeed::INBOX_THREAD_FIRST);
        $this->assertSame($first, $headers->first('Message-ID'));

        $headers = $this->headers($client, ImapTestSeed::INBOX_THREAD_REPLY);
        $this->assertSame($reply, $headers->first('Message-ID'));
        $this->assertSame($answer, $headers->first('In-Reply-To'));
        $this->assertSame($first.' '.$answer, $headers->first('References'));

        $summaries = $client->summaries([ImapTestSeed::INBOX_LARGE]);
        $this->assertGreaterThan(ImapTestSeed::LARGE_MIN_BYTES, $summaries[ImapTestSeed::INBOX_LARGE]->size);

        $sent = $client->examine('Sent');
        $this->assertSame(ImapTestSeed::UIDVALIDITY['Sent'], $sent['uidvalidity']);
        $headers = $this->headers($client, ImapTestSeed::SENT_THREAD_ANSWER);
        $this->assertSame($answer, $headers->first('Message-ID'));
        $this->assertSame($first, $headers->first('In-Reply-To'));
        $this->assertSame($account->address(), $this->address($headers->first('From')));
    }

    public function test_starttls_login_for_the_second_user(): void
    {
        $server = $this->imapTestServer();
        $client = $this->connect($server, $server->account('bob'), ImapEndpoint::SECURITY_STARTTLS);

        $nested = $client->examine('Projects/Clients');

        $this->assertSame(ImapTestSeed::UIDVALIDITY['Projects/Clients'], $nested['uidvalidity']);
        $this->assertSame(ImapTestSeed::EXISTS['Projects/Clients'], $nested['exists']);
        $this->assertNotEmpty(array_filter(
            $client->folders(),
            static fn (ImapFolder $folder): bool => $folder->name === 'Archive',
        ));
    }

    private function connect(ImapTestServer $server, ImapTestAccount $account, string $security): ImapClient
    {
        $endpoint = new ImapEndpoint(
            host: ImapTestServer::CERTIFICATE_HOST,
            connectIp: $server->connectIp,
            port: $security === ImapEndpoint::SECURITY_SSL ? $server->tlsPort : $server->starttlsPort,
            security: $security,
            verifyCertificate: false,
        );
        $this->client = new ImapClient(new ImapSocketTransport);
        $this->client->connect($endpoint, $account->login, $account->password);

        return $this->client;
    }

    private function headers(ImapClient $client, int $uid): MailHeaders
    {
        $raw = $client->message($uid);
        $this->assertIsString($raw);
        $end = strpos($raw, "\r\n\r\n");
        $this->assertIsInt($end, 'The seed must be stored with CRLF line ends.');

        return MailHeaders::parse(substr($raw, 0, $end));
    }

    private function address(?string $from): ?string
    {
        return $from !== null && preg_match('/<([^>]+)>/', $from, $match) === 1 ? $match[1] : $from;
    }
}
