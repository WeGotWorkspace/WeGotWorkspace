<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapException;
use App\Services\Imap\ImapUidSet;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakeImapServer;

final class ImapSyncCommandsTest extends TestCase
{
    use ImapTestEndpoint;

    public function test_select_with_condstore_reports_the_folder_state(): void
    {
        $server = $this->dovecot();
        $server->messages = [4 => [], 9 => []];
        $server->uidValidity = 1434620090;
        $server->highestModSeq = 397400;
        $client = $this->loggedIn($server);

        $status = $client->select('INBOX');

        $this->assertSame(1434620090, $status->uidValidity);
        $this->assertSame(10, $status->uidNext);
        $this->assertSame(2, $status->exists);
        $this->assertSame(397400, $status->highestModSeq);
        $this->assertFalse($status->readOnly);
        $this->assertSame('SELECT "INBOX" (CONDSTORE)', $server->verbs()[2]);
    }

    public function test_examine_is_read_only_and_nomodseq_gives_no_modseq(): void
    {
        $server = $this->dovecot();
        $server->noModSeq = true;
        $client = $this->loggedIn($server);

        $status = $client->select('INBOX', readOnly: true);

        $this->assertTrue($status->readOnly);
        $this->assertNull($status->highestModSeq);
        $this->assertSame('EXAMINE "INBOX" (CONDSTORE)', $server->verbs()[2]);
    }

    public function test_select_without_condstore_sends_no_parameter(): void
    {
        $server = new FakeImapServer;
        $client = $this->loggedIn($server);

        $this->assertNull($client->select('INBOX')->highestModSeq);
        $this->assertSame('SELECT "INBOX"', $server->verbs()[2]);
    }

    public function test_select_of_a_missing_folder(): void
    {
        $client = $this->loggedIn($this->dovecot());

        $this->expectExceptionObject(new ImapException(ImapException::FOLDER_MISSING, 'The mail server answered NO.'));
        $client->select('Nope');
    }

    public function test_fetch_meta_reads_flags_date_size_modseq_and_headers(): void
    {
        $server = $this->dovecot();
        $server->messages = [
            7 => [
                'size' => 2048,
                'flags' => ['\\Seen', '$Forwarded'],
                'internalDate' => ' 7-Jul-2026 02:44:25 -0700',
                'modseq' => 120,
                'headers' => "Message-ID: <a@example.test>\r\nReferences: <b@example.test>\r\n\tc@example.test\r\n\r\n",
            ],
        ];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $result = $client->fetchMeta('1:*', ['message-id', 'REFERENCES']);
        $meta = $result->messages[7];

        $this->assertSame(['\\Seen', '$Forwarded'], $meta->flags);
        $this->assertTrue($meta->hasFlag('\\seen'));
        $this->assertSame('2026-07-07T09:44:25+00:00', $meta->internalDate?->setTimezone(new \DateTimeZone('UTC'))->format('c'));
        $this->assertSame(2048, $meta->size);
        $this->assertSame(120, $meta->modSeq);
        $this->assertSame('<a@example.test>', $meta->headers?->first('message-id'));
        $this->assertSame('<b@example.test> c@example.test', $meta->headers?->first('references'));
        $this->assertSame(
            'UID FETCH 1:* (UID FLAGS INTERNALDATE RFC822.SIZE MODSEQ BODY.PEEK[HEADER.FIELDS (MESSAGE-ID REFERENCES)])',
            $server->verbs()[3],
        );
    }

    public function test_fetch_meta_changed_since_returns_only_changed_messages(): void
    {
        $server = $this->dovecot();
        $server->messages = [1 => ['modseq' => 50], 2 => ['modseq' => 150, 'flags' => ['\\Flagged']], 3 => ['modseq' => 99]];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $result = $client->fetchMeta('1:*', changedSince: 99);

        $this->assertSame([2], array_keys($result->messages));
        $this->assertNull($result->messages[2]->headers);
        $this->assertSame([], $result->vanished);
        $this->assertSame('UID FETCH 1:* (UID FLAGS INTERNALDATE RFC822.SIZE MODSEQ) (CHANGEDSINCE 99)', $server->verbs()[3]);
    }

    public function test_fetch_meta_with_qresync_reports_vanished_uids(): void
    {
        $server = $this->dovecot();
        $server->messages = [5 => ['modseq' => 200]];
        $server->vanished = [1, 2, 3];
        $client = $this->loggedIn($server);
        $client->enableQresync();
        $client->select('INBOX');

        $result = $client->fetchMeta(ImapUidSet::fromUids([1, 2, 3, 5]), changedSince: 100, vanished: true);

        $this->assertSame([1, 2, 3], $result->vanished);
        $this->assertSame([5], array_keys($result->messages));
        $this->assertStringEndsWith('(CHANGEDSINCE 100 VANISHED)', $server->verbs()[4]);
    }

    public function test_vanished_without_qresync_is_refused_before_sending(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $this->expectExceptionMessage('VANISHED needs QRESYNC enabled.');
        $client->fetchMeta('1:*', changedSince: 1, vanished: true);
    }

    public function test_vanished_without_changed_since_is_refused(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);
        $client->enableQresync();
        $client->select('INBOX');

        $this->expectExceptionMessage('VANISHED needs CHANGEDSINCE.');
        $client->fetchMeta('1:*', vanished: true);
    }

    public function test_a_nomodseq_folder_on_a_condstore_server_is_fetched_without_modseq(): void
    {
        $server = $this->dovecot();
        $server->noModSeq = true;
        $server->messages = [3 => ['flags' => ['\\Seen']]];
        $client = $this->loggedIn($server);
        $this->assertNull($client->select('INBOX')->highestModSeq);

        $meta = $client->fetchMeta('1:*')->messages[3];

        $this->assertSame(['\\Seen'], $meta->flags);
        $this->assertNull($meta->modSeq);
        $this->assertSame('UID FETCH 1:* (UID FLAGS INTERNALDATE RFC822.SIZE)', $server->verbs()[3]);
    }

    public function test_changed_since_on_a_nomodseq_folder_is_refused_before_sending(): void
    {
        $server = $this->dovecot();
        $server->noModSeq = true;
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        try {
            $client->fetchMeta('1:*', changedSince: 5);
            $this->fail('CHANGEDSINCE should be refused');
        } catch (ImapException $exception) {
            $this->assertSame(ImapException::PROTOCOL_ERROR, $exception->errorCode);
        }
        $this->assertCount(3, $server->verbs(), 'nothing sent after SELECT');
    }

    public function test_a_failed_select_forgets_the_previous_folder_modseq(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);
        $client->select('INBOX');
        try {
            $client->select('Nope');
        } catch (ImapException) {
            // expected
        }

        $this->expectException(ImapException::class);
        $client->fetchMeta('1:*', changedSince: 1);
    }

    public function test_a_hostile_vanished_range_is_bounded(): void
    {
        $server = $this->dovecot();
        $server->vanished = ['1:4294967295'];
        $client = $this->loggedIn($server);
        $client->enableQresync();
        $client->select('INBOX');

        $this->expectExceptionMessage('too many or invalid vanished UIDs');
        $client->fetchMeta('1:*', changedSince: 1, vanished: true);
    }

    public function test_an_unreadable_internal_date_is_null(): void
    {
        $server = $this->dovecot();
        $server->messages = [3 => ['internalDate' => 'not a date']];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $this->assertNull($client->fetchMeta('3')->messages[3]->internalDate);
    }

    public function test_header_fields_and_uid_sets_are_checked(): void
    {
        $client = $this->loggedIn($this->dovecot());

        foreach ([['1:*', ['X-BAD FIELD']], ['1 2', []], ['0:*', []], ['1,,2', []]] as [$set, $fields]) {
            try {
                $client->fetchMeta($set, $fields);
                $this->fail('should be refused: '.$set);
            } catch (ImapException $exception) {
                $this->assertSame(ImapException::PROTOCOL_ERROR, $exception->errorCode);
            }
        }
        $this->expectException(ImapException::class);
        $client->fetchMeta('1:*', array_map(static fn (int $i): string => 'X-H'.$i, range(1, 33)));
    }
}
