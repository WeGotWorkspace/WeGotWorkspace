<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapFolder;
use App\Services\Imap\ImapFolderRoles;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakeImapServer;

final class ImapFolderRolesTest extends TestCase
{
    use ImapTestEndpoint;

    public function test_special_use_flags_give_roles_and_list_asks_for_them(): void
    {
        $server = $this->dovecot();
        $server->list = [
            '(\\HasNoChildren) "/" "INBOX"',
            '(\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"',
            '(\\HasNoChildren \\Trash) "/" "[Gmail]/Bin"',
            '(\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"',
            '(\\HasNoChildren \\Drafts) "/" "[Gmail]/Drafts"',
            '(\\HasNoChildren \\All \\Archive) "/" "[Gmail]/All Mail"',
            '(\\HasNoChildren) "/" "Sent"',
        ];
        $client = $this->loggedIn($server);

        $roles = $this->roles($client->folders(specialUse: true));

        $this->assertSame([
            'INBOX' => 'inbox',
            'Sent' => null,
            '[Gmail]/All Mail' => 'all',
            '[Gmail]/Bin' => 'trash',
            '[Gmail]/Drafts' => 'drafts',
            '[Gmail]/Sent Mail' => 'sent',
            '[Gmail]/Spam' => 'junk',
        ], $roles, 'a flag beats a folder named Sent; the first special-use flag counts');
        $this->assertSame('LIST "" "*" RETURN (SPECIAL-USE)', $server->verbs()[2]);
    }

    public function test_cyrus_advertises_special_use_but_sets_no_flags_so_names_decide(): void
    {
        $server = $this->cyrus();
        $client = $this->loggedIn($server);

        $roles = $this->roles($client->folders(specialUse: true));

        $this->assertSame([
            'INBOX' => 'inbox',
            'INBOX.Archive' => 'archive',
            'INBOX.Clients' => null,
            'INBOX.Clients.Archive' => null,
            'INBOX.Drafts' => 'drafts',
            'INBOX.Junk' => 'junk',
            'INBOX.Sent' => 'sent',
            'INBOX.Trash' => 'trash',
        ], $roles, 'a nested Archive is a user folder');
    }

    public function test_plain_list_without_special_use_still_names_roles(): void
    {
        $server = new FakeImapServer(list: [
            '(\\HasNoChildren) "/" "INBOX"',
            '(\\HasNoChildren) "/" "Sent Items"',
            '(\\HasNoChildren) "/" "DELETED ITEMS"',
            '(\\HasNoChildren) "/" "Spam"',
            '(\\HasNoChildren) "/" "Junk"',
        ]);
        $client = $this->loggedIn($server);

        $roles = $this->roles($client->folders(specialUse: true));

        $this->assertSame(['INBOX' => 'inbox', 'DELETED ITEMS' => 'trash', 'Junk' => 'junk', 'Sent Items' => 'sent', 'Spam' => null], $roles);
        $this->assertSame('LIST "" "*"', $server->verbs()[2], 'no RETURN option without SPECIAL-USE');
    }

    /**
     * @return iterable<string, array{string, ?string, string}>
     */
    public static function names(): iterable
    {
        yield 'sent' => ['Sent', '/', 'sent'];
        yield 'sent messages' => ['Sent Messages', '/', 'sent'];
        yield 'sent items under INBOX' => ['INBOX/Sent Items', '/', 'sent'];
        yield 'dutch sent' => ['Verzonden items', '/', 'sent'];
        yield 'dutch drafts' => ['INBOX.Concepten', '.', 'drafts'];
        yield 'trash' => ['trash', '.', 'trash'];
        yield 'deleted items' => ['Deleted Items', '/', 'trash'];
        yield 'dutch trash' => ['Prullenbak', '/', 'trash'];
        yield 'dutch deleted' => ['Verwijderde items', '/', 'trash'];
        yield 'spam' => ['SPAM', '/', 'junk'];
        yield 'dutch junk' => ['Ongewenste e-mail', '/', 'junk'];
        yield 'archive' => ['Archive', null, 'archive'];
        yield 'dutch archive' => ['Archief', '/', 'archive'];
    }

    #[DataProvider('names')]
    public function test_role_by_name_is_case_insensitive_on_the_last_segment(string $name, ?string $delimiter, string $role): void
    {
        $this->assertSame($role, ImapFolderRoles::fromName(new ImapFolder($name, $delimiter, [])));
    }

    public function test_names_that_only_look_like_roles_get_none(): void
    {
        foreach (['Clients/Sent', 'Sent stuff', 'INBOX/Clients/Trash', 'Archived'] as $name) {
            $this->assertNull(ImapFolderRoles::fromName(new ImapFolder($name, '/', [])), $name);
        }
    }

    /**
     * @param  list<ImapFolder>  $folders
     * @return array<string, ?string>
     */
    private function roles(array $folders): array
    {
        $out = [];
        foreach ($folders as $folder) {
            $out[$folder->name] = $folder->role;
        }

        return $out;
    }
}
