<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Dav\Server\AppAddressBook;
use App\Dav\Server\AppAddressBookHome;
use App\Dav\Server\TeamAddressBook;
use App\Dav\Server\WgwCardBackend;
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
