<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

use App\Services\AppleArchive\AppleArchiveException;
use App\Services\AppleArchive\AppleDatabase;

/**
 * Core Data numbers its entities per database, and the number of a table
 * changes between sources (a real archive has both Contact = 21 and
 * Contact = 22). Entities are therefore resolved by name from Z_PRIMARYKEY,
 * never hard-coded.
 */
final class ContactsArchiveSchema
{
    /**
     * @param  list<int>  $contactEnts
     * @param  list<int>  $groupEnts
     * @param  list<int>  $smartGroupEnts
     * @param  list<array{table: string, contacts: string, groups: string}>  $joins
     * @param  array<string, true>  $tables
     */
    private function __construct(
        public readonly array $contactEnts,
        public readonly array $groupEnts,
        public readonly array $smartGroupEnts,
        public readonly array $joins,
        private readonly array $tables,
    ) {}

    public static function read(AppleDatabase $db): self
    {
        $tables = [];
        foreach ($db->column("SELECT name FROM sqlite_master WHERE type = 'table'") as $name) {
            $tables[(string) $name] = true;
        }
        if (! isset($tables['ZABCDRECORD'], $tables['Z_PRIMARYKEY'])) {
            throw new AppleArchiveException(AppleArchiveException::UNSUPPORTED_SCHEMA, 'This archive was made by a version of Contacts this import does not know (no v22 address book tables).');
        }
        $ents = ['contacts' => [], 'groups' => [], 'smart' => []];
        foreach ($db->rows('SELECT Z_ENT, Z_NAME FROM Z_PRIMARYKEY') as $row) {
            $bucket = match ($row['Z_NAME']) {
                'ABCDContact', 'ABCDSubscribedContact' => 'contacts',
                'ABCDGroup', 'ABCDSubscribedGroup' => 'groups',
                'ABCDSmartGroup' => 'smart',
                default => null,
            };
            if ($bucket !== null) {
                $ents[$bucket][] = (int) $row['Z_ENT'];
            }
        }
        if ($ents['contacts'] === []) {
            throw new AppleArchiveException(AppleArchiveException::UNSUPPORTED_SCHEMA, 'This archive was made by a version of Contacts this import does not know (no contact entity).');
        }

        return new self($ents['contacts'], $ents['groups'], $ents['smart'], self::joins($db, $tables), $tables);
    }

    /**
     * @param  array<string, true>  $tables
     * @return list<array{table: string, contacts: string, groups: string}>
     */
    private static function joins(AppleDatabase $db, array $tables): array
    {
        $joins = [];
        foreach (array_keys($tables) as $table) {
            if (preg_match('/^Z_\d+PARENTGROUPS$/', $table) !== 1) {
                continue;
            }
            $contacts = null;
            $groups = null;
            foreach ($db->columns($table) as $name) {
                if (preg_match('/^Z_\d+CONTACTS$/', $name) === 1) {
                    $contacts = $name;
                } elseif (preg_match('/^Z_\d+PARENTGROUPS\d*$/', $name) === 1) {
                    $groups = $name;
                }
            }
            if ($contacts !== null && $groups !== null) {
                $joins[] = ['table' => $table, 'contacts' => $contacts, 'groups' => $groups];
            }
        }

        return $joins;
    }

    public function hasTable(string $table): bool
    {
        return isset($this->tables[$table]);
    }

    /** @param list<int> $ents */
    public static function inList(array $ents): string
    {
        return $ents === [] ? 'NULL' : implode(',', array_map('intval', $ents));
    }
}
