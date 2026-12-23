<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapAppendUid;
use App\Services\Imap\ImapCopyUid;
use App\Services\Imap\ImapException;
use App\Services\Imap\ImapFetchResponse;
use App\Services\Imap\ImapNamespaces;
use App\Services\Imap\ImapResponse;
use App\Services\Imap\ImapUidSet;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakeImapServer;

final class ImapResponseCodesTest extends TestCase
{
    use ImapTestEndpoint;

    public function test_appenduid_and_copyuid_parse_from_tagged_and_untagged_lines(): void
    {
        $append = ImapAppendUid::from(new ImapResponse([], '[APPENDUID 1797972426 1] Completed'));
        $this->assertSame([1797972426, 1], [$append?->uidValidity, $append?->uid]);

        $copy = ImapCopyUid::from(new ImapResponse(['* OK [COPYUID 1797972427 3:4,9 1:3] Moved', '* 2 EXPUNGE'], 'Done'));
        $this->assertSame(1797972427, $copy?->uidValidity);
        $this->assertSame([3 => 1, 4 => 2, 9 => 3], $copy?->uids);

        $descending = ImapCopyUid::from(new ImapResponse([], '[COPYUID 5 1,2 11:10] Done'));
        $this->assertSame([1 => 11, 2 => 10], $descending?->uids);
    }

    public function test_malformed_or_hostile_codes_give_null(): void
    {
        foreach ([
            '[APPENDUID 0 1] x',
            '[APPENDUID 1 abc] x',
            '[APPENDUID 1] x',
            '[APPENDUID 99999999999 1] x',
        ] as $tagged) {
            $this->assertNull(ImapAppendUid::from(new ImapResponse([], $tagged)), $tagged);
        }
        foreach ([
            '[COPYUID 1 1:3 1:2] uneven',
            '[COPYUID 1 1:* 1:3] star',
            '[COPYUID 1 1:4294967295 1:4294967295] huge',
            '[COPYUID 1 a b] garbage',
        ] as $tagged) {
            $this->assertNull(ImapCopyUid::from(new ImapResponse([], $tagged)), $tagged);
        }
    }

    public function test_uid_sets(): void
    {
        $this->assertSame('1:3,7,9:10', ImapUidSet::fromUids([9, 1, 2, 3, 7, 10, 2]));
        $this->assertSame('5', ImapUidSet::fromUids([5]));
        $this->assertSame('1:*', ImapUidSet::check('1:*'));
        $this->assertSame([3, 2, 1], ImapUidSet::expand('3:1'));
        $this->assertNull(ImapUidSet::expand('1:200001', 200000));

        $this->expectException(ImapException::class);
        ImapUidSet::fromUids([0, 1]);
    }

    public function test_namespace_parses_and_rejects_bad_replies(): void
    {
        $parsed = ImapNamespaces::parse('(("INBOX." ".")) (("user." ".")) (("" "."))');
        $this->assertSame('INBOX.', $parsed?->personal()->prefix);
        $this->assertSame('user.', $parsed?->otherUsers[0]->prefix);
        $this->assertSame('', $parsed?->shared[0]->prefix);

        $flat = ImapNamespaces::parse('(("" NIL)) NIL NIL');
        $this->assertNull($flat?->personal()->delimiter);

        $this->assertNull(ImapNamespaces::parse('NIL NIL'));
        $this->assertNull(ImapNamespaces::parse('(("INBOX." "..")) NIL NIL'));
        $this->assertNull(ImapNamespaces::parse('("INBOX.") NIL NIL'));
        $this->assertSame('', ImapNamespaces::parse('NIL NIL NIL')?->personal('/')->prefix);
    }

    public function test_without_namespace_the_root_delimiter_comes_from_list(): void
    {
        $server = new FakeImapServer;
        $server->namespace = '(("" "."))';
        $client = $this->loggedIn($server);

        $namespace = $client->namespaces()->personal();

        $this->assertSame(['', '.'], [$namespace->prefix, $namespace->delimiter]);
        $this->assertSame(['LOGIN "organizer@example.test" "***"', 'CAPABILITY', 'LIST "" ""'], $server->verbs());
    }

    public function test_namespace_paths_refuse_delimiters_in_names(): void
    {
        $namespace = ImapNamespaces::parse('(("INBOX." ".")) NIL NIL')?->personal();
        $this->assertNotNull($namespace);

        $this->expectException(ImapException::class);
        $namespace->fullName(['a.b']);
    }

    public function test_fetch_lines_without_a_uid_are_skipped(): void
    {
        $items = ImapFetchResponse::items(['* 3 FETCH (FLAGS (\\Seen))', '* 4 FETCH (UID 12 FLAGS (\\Seen) MODSEQ (99))', '* 5 EXISTS']);

        $this->assertNull(ImapFetchResponse::meta($items[0], false));
        $this->assertSame(99, ImapFetchResponse::meta($items[1], false)?->modSeq);
        $this->assertCount(2, $items);
    }

    public function test_capability_atoms_are_bounded(): void
    {
        $server = new FakeImapServer;
        $server->capabilities = 'IMAP4rev1 '.implode(' ', array_map(static fn (int $i): string => 'X'.$i, range(1, 400)));
        $client = $this->loggedIn($server);

        $this->assertCount(256, $client->capabilities());
    }
}
