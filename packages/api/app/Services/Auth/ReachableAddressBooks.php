<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Dav\Server\AppAddressBook;
use App\Dav\Server\AppAddressBookHome;
use App\Dav\Server\TeamAddressBook;
use App\Dav\Server\WgwCardBackend;
use App\Services\Contacts\AddressBookCollectionUris;
use Illuminate\Support\Facades\DB;

/**
 * The address books a person reaches through their own DAV home: their own and
 * their Teams' (#2158). An app password scoped to one of them names it by id (#2511).
 */
final class ReachableAddressBooks
{
    public function reaches(string $username, string $addressBookId): bool
    {
        return $this->homeName($username, $addressBookId) !== null;
    }

    /**
     * The address book's database id for a book the person reaches, or null. `$collection` is
     * the id the web app uses (`default`, `group-{slug}`, `shared-{n}`) or the database id itself.
     */
    public function resolve(string $username, string $collection): ?string
    {
        $username = strtolower(trim($username));
        $teamSlug = AddressBookCollectionUris::parseGroupApiId($collection);
        $sharedId = AddressBookCollectionUris::parseSharedApiId($collection);
        $query = DB::connection('wgw')->table('addressbooks');
        if ($collection === AddressBookCollectionUris::PERSONAL_DEFAULT) {
            $id = $query->where('principaluri', 'principals/'.$username)->where('uri', AddressBookCollectionUris::CALDAV_URI)->value('id');
        } elseif ($teamSlug !== null) {
            $id = $query->where('principaluri', 'principals/groups/'.$teamSlug)->where('uri', AddressBookCollectionUris::CALDAV_URI)->value('id');
        } elseif ($sharedId !== null) {
            $id = $sharedId;
        } elseif (ctype_digit($collection)) {
            $id = (int) $collection;
        } else {
            return null;
        }

        return $id !== null && $this->reaches($username, (string) $id) ? (string) $id : null;
    }

    /**
     * The address book's own name (a Team book carries the Team's name), or null when it is gone.
     */
    public function displayName(string $addressBookId): ?string
    {
        $name = DB::connection('wgw')->table('addressbooks')->where('id', (int) $addressBookId)->value('displayname');

        return is_string($name) && $name !== '' ? $name : null;
    }

    /**
     * The name the book has in that person's home, or null when they no longer reach it.
     */
    public function homeName(string $username, string $addressBookId): ?string
    {
        $home = new AppAddressBookHome(
            new WgwCardBackend(DB::connection('wgw')->getPdo()),
            'principals/'.strtolower(trim($username)),
        );
        foreach ($home->getChildren() as $book) {
            if ($book instanceof AppAddressBook || $book instanceof TeamAddressBook) {
                if ($book->addressBookId() === $addressBookId) {
                    return $book->getName();
                }
            }
        }

        return null;
    }
}
