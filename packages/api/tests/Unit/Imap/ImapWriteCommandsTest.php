<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakeImapServer;

final class ImapWriteCommandsTest extends TestCase
{
    use ImapTestEndpoint;

    public function test_store_adds_and_removes_flags_silently(): void
    {
        $server = $this->dovecot();
        $server->messages = [1 => ['flags' => ['\\Seen']], 2 => [], 3 => []];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $client->store('1:2', ImapClient::FLAGS_ADD, ['\\Flagged', '$Label1']);
        $client->store('1', ImapClient::FLAGS_REMOVE, ['\\Seen']);
        $client->store('3', ImapClient::FLAGS_REPLACE, ['\\Answered']);

        $this->assertSame(['\\Flagged', '$Label1'], $server->messages[1]['flags'] ?? null);
        $this->assertSame(['\\Flagged', '$Label1'], $server->messages[2]['flags'] ?? null);
        $this->assertSame(['\\Answered'], $server->messages[3]['flags'] ?? null);
        $this->assertSame([
            'UID STORE 1:2 +FLAGS.SILENT (\\Flagged $Label1)',
            'UID STORE 1 -FLAGS.SILENT (\\Seen)',
            'UID STORE 3 FLAGS.SILENT (\\Answered)',
        ], array_slice($server->verbs(), 3));
    }

    public function test_store_refuses_flags_that_would_break_the_command(): void
    {
        $client = $this->loggedIn($this->dovecot());

        foreach (['\\Seen)', 'a b', '', "x\r\n", 'a"b', 'a{1}'] as $flag) {
            try {
                $client->store('1', ImapClient::FLAGS_ADD, [$flag]);
                $this->fail('flag should be refused: '.$flag);
            } catch (ImapException $exception) {
                $this->assertSame(ImapException::PROTOCOL_ERROR, $exception->errorCode);
            }
        }
        $this->expectException(ImapException::class);
        $client->store('1', '*', ['\\Seen']);
    }

    public function test_move_uses_uid_move_and_reads_copyuid_from_the_untagged_ok(): void
    {
        $server = $this->dovecot();
        $server->messages = [4 => ['headers' => 'a'], 5 => ['headers' => 'b'], 6 => []];
        $server->folders = ['Archive' => ['uidValidity' => 77, 'messages' => [1 => []]]];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $copied = $client->move('4:5', 'Archive');

        $this->assertSame(77, $copied?->uidValidity);
        $this->assertSame([4 => 2, 5 => 3], $copied?->uids);
        $this->assertSame([6], array_keys($server->messages));
        $this->assertSame([1, 2, 3], array_keys($server->messagesIn('Archive')));
        $this->assertSame('UID MOVE 4:5 "Archive"', $server->verbs()[3]);
    }

    public function test_move_falls_back_to_copy_store_and_uid_expunge_with_uidplus(): void
    {
        $server = $this->dovecot();
        $server->capabilities = 'IMAP4rev1 UIDPLUS';
        $server->messages = [4 => [], 5 => ['flags' => ['\\Deleted']]];
        $server->folders = ['Archive' => ['uidValidity' => 77, 'messages' => []]];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $copied = $client->move('4', 'Archive');

        $this->assertSame([4 => 1], $copied?->uids);
        $this->assertSame([5], array_keys($server->messages), 'another \\Deleted message stays');
        $this->assertSame([
            'UID COPY 4 "Archive"',
            'UID STORE 4 +FLAGS.SILENT (\\Deleted)',
            'UID EXPUNGE 4',
        ], array_slice($server->verbs(), 3));
    }

    public function test_move_without_move_or_uidplus_leaves_the_source_marked_deleted(): void
    {
        $server = new FakeImapServer(messages: [4 => [], 5 => ['flags' => ['\\Deleted']]]);
        $server->folders = ['Archive' => ['uidValidity' => 77, 'messages' => []]];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        $this->assertNull($client->move('4', 'Archive'), 'no COPYUID without UIDPLUS');
        $this->assertSame(['\\Deleted'], $server->messages[4]['flags'] ?? null);
        $this->assertSame([4, 5], array_keys($server->messages), 'no folder-wide EXPUNGE');
        $this->assertSame([1], array_keys($server->messagesIn('Archive')));
        $this->assertSame(['UID COPY 4 "Archive"', 'UID STORE 4 +FLAGS.SILENT (\\Deleted)'], array_slice($server->verbs(), 3));
    }

    public function test_copy_to_a_missing_folder_says_trycreate(): void
    {
        $server = $this->dovecot();
        $server->messages = [4 => []];
        $client = $this->loggedIn($server);
        $client->select('INBOX');

        try {
            $client->copy('4', 'Nope');
            $this->fail('copy should fail');
        } catch (ImapException $exception) {
            $this->assertSame(ImapException::COMMAND_FAILED, $exception->errorCode);
            $this->assertSame('TRYCREATE', $exception->responseCode);
        }
    }

    public function test_append_sends_the_message_as_a_literal_with_flags_and_reads_appenduid(): void
    {
        $server = $this->cyrus();
        $client = $this->loggedIn($server);
        $message = "From: a@example.test\r\nSubject: Hi \"there\"\r\n\r\nBody with {5}\r\nand \u{e9}.\r\n";

        $appended = $client->append('INBOX.Sent', $message, ['\\Seen'], new \DateTimeImmutable('2026-12-22 10:05:00', new \DateTimeZone('Europe/Amsterdam')));

        $this->assertSame(1797972426, $appended?->uidValidity);
        $this->assertSame(1, $appended?->uid);
        $this->assertSame([['folder' => 'INBOX.Sent', 'flags' => '\\Seen', 'message' => $message]], $server->appended);
        $this->assertSame('APPEND "INBOX.Sent" (\\Seen) "22-Dec-2026 10:05:00 +0100"', $server->verbs()[1]);
    }

    public function test_append_skips_untagged_updates_before_the_continuation(): void
    {
        $server = $this->dovecot();
        $server->beforeContinuation = "* 3 EXISTS\r\n* 1 RECENT\r\n";
        $client = $this->loggedIn($server);

        $this->assertSame(1, $client->append('INBOX', "Subject: x\r\n\r\ny\r\n")?->uid);
    }

    public function test_bye_before_the_continuation_closes_the_session(): void
    {
        $server = $this->dovecot();
        $server->beforeContinuation = "* BYE Shutting down\r\n";
        $client = $this->loggedIn($server);

        try {
            $client->append('INBOX', "Subject: x\r\n\r\ny\r\n");
            $this->fail('append should fail');
        } catch (ImapException $exception) {
            $this->assertSame(ImapException::CONNECT_FAILED, $exception->errorCode);
        }
    }

    public function test_append_without_uidplus_returns_no_uid(): void
    {
        $server = new FakeImapServer;
        $client = $this->loggedIn($server);

        $this->assertNull($client->append('INBOX', "Subject: x\r\n\r\ny\r\n", ['\\Draft', '\\Seen']));
        $this->assertSame('(\\Draft \\Seen)', substr($server->verbs()[1], strlen('APPEND "INBOX" ')));
    }

    public function test_append_refuses_empty_oversized_and_nul_messages(): void
    {
        $client = $this->loggedIn(new FakeImapServer);

        foreach (['', "a\x00b", str_repeat('x', ImapClient::MAX_APPEND_BYTES + 1)] as $message) {
            try {
                $client->append('INBOX', $message);
                $this->fail('append should be refused');
            } catch (ImapException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_append_refused_before_the_literal_is_sent(): void
    {
        $server = new FakeImapServer;
        $client = $this->loggedIn($server);

        try {
            $client->append('Missing', "Subject: x\r\n\r\ny\r\n");
            $this->fail('append should fail');
        } catch (ImapException $exception) {
            $this->assertSame('TRYCREATE', $exception->responseCode);
        }
    }

    public function test_create_rename_and_delete_folders_with_utf7_names(): void
    {
        $server = $this->dovecot();
        $client = $this->loggedIn($server);

        $client->createFolder("R&D \u{c9}t\u{e9}");
        $client->renameFolder("R&D \u{c9}t\u{e9}", 'Research');
        $client->deleteFolder('Research');

        $this->assertSame([
            'CREATE "R&-D &AMk-t&AOk-"',
            'RENAME "R&-D &AMk-t&AOk-" "Research"',
            'DELETE "Research"',
        ], array_slice($server->verbs(), 1));
        $this->assertSame([], $server->folders);
    }

    public function test_folder_errors_carry_the_server_code(): void
    {
        $server = $this->dovecot();
        $server->folders = ['Work' => ['uidValidity' => 5, 'messages' => []]];
        $client = $this->loggedIn($server);

        foreach ([
            'ALREADYEXISTS' => fn () => $client->createFolder('Work'),
            'NONEXISTENT' => fn () => $client->deleteFolder('Gone'),
        ] as $code => $call) {
            try {
                $call();
                $this->fail('should fail with '.$code);
            } catch (ImapException $exception) {
                $this->assertSame($code, $exception->responseCode);
            }
        }
    }

    public function test_folder_names_with_line_breaks_are_refused(): void
    {
        $client = $this->loggedIn($this->dovecot());

        $this->expectException(ImapException::class);
        $client->createFolder("Work\r\nW9 DELETE INBOX");
    }

    public function test_cyrus_folders_are_created_under_the_personal_namespace(): void
    {
        $server = $this->cyrus();
        $client = $this->loggedIn($server);

        $namespace = $client->namespaces()->personal();
        $client->createFolder($namespace->fullName(['Projects', 'Q1']));

        $this->assertSame('INBOX.', $namespace->prefix);
        $this->assertSame('.', $namespace->delimiter);
        $this->assertArrayHasKey('INBOX.Projects.Q1', $server->folders);
        $this->assertSame(['Projects', 'Q1'], $namespace->segments('INBOX.Projects.Q1'));
        $this->assertSame(['INBOX'], $namespace->segments('INBOX'));
    }
}
