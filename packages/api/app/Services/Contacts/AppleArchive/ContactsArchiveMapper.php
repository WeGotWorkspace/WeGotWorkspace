<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

use App\Services\AppleArchive\AppleDatabase;
use App\Services\AppleArchive\AppleSource;
use App\Services\AppleArchive\ArchiveMapper;
use App\Services\AppleArchive\ArchiveProfile;
use App\Services\AppleArchive\MappedItem;
use App\Services\AppleArchive\MapperBatch;
use App\Services\AppleArchive\SourceSummary;
use App\Services\AppleArchive\ZipSafeExtractor;
use App\Services\VObject\VObjectPayloadGuard;
use App\Storage\Local\LocalScratchFiles;

/**
 * Apple Contacts (`AddressBook-v22.abcddb`) -> vCard 3.0, one source database
 * at a time. Contacts first (by primary key), then Apple groups as group cards.
 *
 * Cursor: `c:<last contact pk>` while contacts remain, then `g:<last group pk>`.
 * Photos are fitted into the card's size cap; only the photo is ever reduced.
 */
final class ContactsArchiveMapper implements ArchiveMapper
{
    private const CHILD_TABLES = ['ZABCDEMAILADDRESS', 'ZABCDPHONENUMBER', 'ZABCDPOSTALADDRESS', 'ZABCDURLADDRESS', 'ZABCDRELATEDNAME', 'ZABCDSOCIALPROFILE', 'ZABCDMESSAGINGADDRESS', 'ZABCDCONTACTDATE', 'ZABCDCUSTOMPROPERTY', 'ZABCDUNKNOWNPROPERTY', 'ZABCDCALENDARURI'];

    private readonly int $cardCap;

    private readonly int $groupCap;

    public function __construct(private readonly PhotoFitter $photos = new PhotoFitter, ?int $cardCap = null, ?int $groupCap = null)
    {
        $this->cardCap = $cardCap ?? VObjectPayloadGuard::MAX_VCARD_BYTES;
        // PR #2672 introduces MAX_GROUP_VCARD_BYTES; until it is on main a group card gets the normal cap.
        $this->groupCap = $groupCap ?? (defined(VObjectPayloadGuard::class.'::MAX_GROUP_VCARD_BYTES') ? (int) constant(VObjectPayloadGuard::class.'::MAX_GROUP_VCARD_BYTES') : $this->cardCap);
    }

    public function profile(): ArchiveProfile
    {
        return new ArchiveProfile('AddressBook-v22.abcddb', 'Sources', '.AddressBook-v22_SUPPORT/_EXTERNAL_DATA');
    }

    public function summarize(AppleDatabase $db, AppleSource $source): ?SourceSummary
    {
        $schema = ContactsArchiveSchema::read($db);
        $contacts = $db->int('SELECT count(*) FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->contactEnts).')');
        if ($contacts === 0) {
            return null;
        }
        $groups = $db->int('SELECT count(*) FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->groupEnts).')');

        return new SourceSummary($source->id, self::displayName($source), $contacts, $groups);
    }

    /** The archive does not store account names; the folder id is the stable label. */
    private static function displayName(AppleSource $source): string
    {
        return $source->id === 'root' ? 'On this Mac' : 'Address book '.strtoupper(substr($source->id, 0, 8));
    }

    public function map(AppleDatabase $db, AppleSource $source, ?string $cursor, int $limit): MapperBatch
    {
        $schema = ContactsArchiveSchema::read($db);
        [$phase, $after] = self::parseCursor($cursor);

        return $phase === 'c'
            ? $this->contactsBatch($db, $schema, $source, $after, max(1, $limit))
            : $this->groupsBatch($db, $schema, $source, $after);
    }

    /** @return array{0: string, 1: int} */
    private static function parseCursor(?string $cursor): array
    {
        if ($cursor !== null && preg_match('/^([cg]):(\d+)$/', $cursor, $m) === 1) {
            return [$m[1], (int) $m[2]];
        }

        return ['c', 0];
    }

    private function contactsBatch(AppleDatabase $db, ContactsArchiveSchema $schema, AppleSource $source, int $after, int $limit): MapperBatch
    {
        $rows = $db->rows('SELECT * FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->contactEnts).') AND Z_PK > :after ORDER BY Z_PK LIMIT :n', [':after' => $after, ':n' => $limit]);
        if ($rows === []) {
            return new MapperBatch([], 'g:0');
        }
        $kids = $this->children($db, $schema, array_map(static fn (array $r): int => (int) $r['Z_PK'], $rows));
        $items = [];
        $counters = [];
        foreach ($rows as $row) {
            $pk = (int) $row['Z_PK'];
            $item = $this->contact($row, $kids[$pk] ?? [], $source, $counters);
            if ($item !== null) {
                $items[] = $item;
            }
        }

        return new MapperBatch($items, 'c:'.(int) end($rows)['Z_PK'], $counters);
    }

    /**
     * @param  array<string, mixed>  $row
     * @param  array<string, list<array<string, mixed>>>  $kids
     * @param  array<string, int>  $counters
     */
    private function contact(array $row, array $kids, AppleSource $source, array &$counters): ?MappedItem
    {
        $uid = self::uid((string) ($row['ZUNIQUEID'] ?? ''), $source, (int) $row['Z_PK']);
        $draft = (new ContactCardBuilder($row, $kids, $uid))->build();
        foreach ($draft['unconverted'] as $key => $n) {
            self::bump($counters, 'unconverted.'.$key, $n);
        }
        if ($draft['empty']) {
            self::bump($counters, 'contacts.skipped_empty');

            return null;
        }
        $base = VCardTextWriter::card([...$draft['lines'], 'END:VCARD']);
        $photo = $this->photoBytes($row, $source, $counters);
        $text = $base;
        if ($photo !== null) {
            $fit = $this->photos->fit($photo['bytes'], (int) ($this->cardCap * 0.99) - strlen($base));
            if (isset($fit['error'])) {
                self::bump($counters, 'failed.'.$fit['error']);

                return null;
            }
            $line = 'PHOTO;ENCODING=b;TYPE='.PhotoFitter::vcardType($fit['mime']).':'.base64_encode($fit['bytes']);
            $text = VCardTextWriter::card([...$draft['lines'], $line, 'END:VCARD']);
            self::bump($counters, 'photos.embedded');
            if ($photo['thumbnail']) {
                self::bump($counters, 'photos.from_thumbnail');
            }
            if ($fit['reduced']) {
                self::bump($counters, 'photos.reduced');
            }
        }
        if (strlen($text) > $this->cardCap) {
            self::bump($counters, 'failed.too_large');

            return null;
        }
        self::bump($counters, 'contacts.converted');

        return new MappedItem(MappedItem::CONTACT, $uid, $text);
    }

    /**
     * ZIMAGEDATA: byte 0x01 + image, or 0x02 + uuid of a file in _EXTERNAL_DATA.
     * Contacts that only have a thumbnail (the full image lives remotely) get that.
     *
     * @param  array<string, mixed>  $row
     * @param  array<string, int>  $counters
     * @return array{bytes: string, thumbnail: bool}|null
     */
    private function photoBytes(array $row, AppleSource $source, array &$counters): ?array
    {
        $missing = false;
        foreach (['ZIMAGEDATA' => false, 'ZTHUMBNAILIMAGEDATA' => true] as $column => $thumbnail) {
            $blob = $row[$column] ?? null;
            if (! is_string($blob) || $blob === '') {
                continue;
            }
            $bytes = match ($blob[0]) {
                "\x01" => substr($blob, 1),
                "\x02" => $this->externalFile($source, substr($blob, 1)),
                default => null,
            };
            if ($bytes !== null && $bytes !== '') {
                return ['bytes' => $bytes, 'thumbnail' => $thumbnail];
            }
            $missing = true;
        }
        if ($missing) {
            self::bump($counters, 'photos.missing');
        }

        return null;
    }

    private function externalFile(AppleSource $source, string $reference): ?string
    {
        $name = trim(preg_replace('/[^A-Za-z0-9._-]/', '', rtrim($reference, "\0")) ?? '');
        if ($name === '' || $name[0] === '.') {
            return null;
        }
        $path = $source->supportDir.'/'.$name;
        if ((int) @filesize($path) > ZipSafeExtractor::MAX_SUPPORT_FILE_BYTES) {
            return null;
        }

        return LocalScratchFiles::read($path);
    }

    /**
     * @param  list<int>  $pks
     * @return array<int, array<string, list<array<string, mixed>>>>
     */
    private function children(AppleDatabase $db, ContactsArchiveSchema $schema, array $pks): array
    {
        $in = implode(',', array_map('intval', $pks));
        $kids = [];
        foreach (self::CHILD_TABLES as $table) {
            if (! $schema->hasTable($table)) {
                continue;
            }
            $cols = $db->columns($table);
            $owner = in_array('ZOWNER', $cols, true) ? 'ZOWNER' : (in_array('ZCONTACT', $cols, true) ? 'ZCONTACT' : null);
            if ($owner === null) {
                continue;
            }
            $order = in_array('ZORDERINGINDEX', $cols, true) ? ', ZORDERINGINDEX' : '';
            $sql = $table === 'ZABCDMESSAGINGADDRESS' && $schema->hasTable('ZABCDSERVICE')
                ? 'SELECT m.*, s.ZSERVICENAME AS svc FROM ZABCDMESSAGINGADDRESS m LEFT JOIN ZABCDSERVICE s ON s.Z_PK = m.ZSERVICE WHERE m.ZOWNER IN ('.$in.') ORDER BY m.ZOWNER, m.ZORDERINGINDEX, m.Z_PK'
                : 'SELECT * FROM '.$table.' WHERE '.$owner.' IN ('.$in.') ORDER BY '.$owner.$order.', Z_PK';
            foreach ($db->rows($sql) as $r) {
                $kids[(int) $r[$owner]][$table][] = $r;
            }
        }
        if ($schema->hasTable('ZABCDNOTE')) {
            foreach ($db->rows('SELECT * FROM ZABCDNOTE WHERE ZCONTACT IN ('.$in.') ORDER BY Z_PK') as $r) {
                $kids[(int) $r['ZCONTACT']]['ZABCDNOTE'][] = $r;
            }
        }
        if ($schema->hasTable('ZABCDDATECOMPONENTS')) {
            foreach ($db->rows('SELECT * FROM ZABCDDATECOMPONENTS WHERE ZCONTACT IN ('.$in.')') as $r) {
                $kids[(int) $r['ZCONTACT']]['ZABCDDATECOMPONENTS'][] = $r;
            }
        }

        return $kids;
    }

    private function groupsBatch(AppleDatabase $db, ContactsArchiveSchema $schema, AppleSource $source, int $after): MapperBatch
    {
        $group = $db->row('SELECT Z_PK, ZUNIQUEID, ZNAME FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->groupEnts).') AND Z_PK > :after ORDER BY Z_PK LIMIT 1', [':after' => $after]);
        if ($group === null) {
            $smart = $db->int('SELECT count(*) FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->smartGroupEnts).')');

            return new MapperBatch([], null, $smart > 0 ? ['unconverted.smart_groups' => $smart] : []);
        }
        $members = $this->members($db, $schema, (int) $group['Z_PK'], $source);
        $total = $db->int('SELECT count(*) FROM ZABCDRECORD WHERE Z_ENT IN ('.ContactsArchiveSchema::inList($schema->contactEnts).')');
        $next = 'g:'.(int) $group['Z_PK'];
        if ($members === []) {
            return new MapperBatch([], $next, ['groups.empty' => 1]);
        }
        if ($total >= 2 && count($members) >= $total) {
            return new MapperBatch([], $next, ['groups.skipped_catch_all' => 1]);
        }

        return $this->groupCards($group, $members, $source, $next);
    }

    /** @return list<string> contact uids */
    private function members(AppleDatabase $db, ContactsArchiveSchema $schema, int $groupPk, AppleSource $source): array
    {
        $uids = [];
        foreach ($schema->joins as $join) {
            $sql = 'SELECT r.Z_PK AS pk, r.ZUNIQUEID AS u FROM '.$join['table'].' j JOIN ZABCDRECORD r ON r.Z_PK = j.'.$join['contacts']
                .' WHERE j.'.$join['groups'].' = :g AND r.Z_ENT IN ('.ContactsArchiveSchema::inList($schema->contactEnts).') ORDER BY r.Z_PK';
            foreach ($db->rows($sql, [':g' => $groupPk]) as $r) {
                $uids[(int) $r['pk']] = self::uid((string) ($r['u'] ?? ''), $source, (int) $r['pk']);
            }
        }
        ksort($uids);

        return array_values($uids);
    }

    /**
     * A group is one card; when its member lines would pass the group cap it is
     * split into numbered cards so no member is lost.
     *
     * @param  array<string, mixed>  $group
     * @param  list<string>  $members
     */
    private function groupCards(array $group, array $members, AppleSource $source, string $next): MapperBatch
    {
        $uid = self::uid((string) ($group['ZUNIQUEID'] ?? ''), $source, (int) $group['Z_PK'], 'group');
        $name = trim(VCardTextWriter::clean((string) ($group['ZNAME'] ?? '')));
        $name = $name === '' ? 'Group' : $name;
        $room = (int) ($this->groupCap * 0.98) - 512;
        $items = [];
        $lines = [];
        $bytes = 0;
        foreach ($members as $member) {
            $line = 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:'.VCardTextWriter::lite($member);
            $size = strlen($line) + 2 + (strlen($line) > 75 ? 3 * intdiv(strlen($line), 74) : 0);
            if ($lines !== [] && $bytes + $size > $room) {
                $items[] = self::groupCard($uid, $name, count($items) + 1, $lines);
                $lines = [];
                $bytes = 0;
            }
            $lines[] = $line;
            $bytes += $size;
        }
        $items[] = self::groupCard($uid, $name, count($items) + 1, $lines);
        $counters = ['groups.converted' => 1, 'groups.members' => count($members), 'cards.group' => count($items)];
        if (count($items) > 1) {
            $counters['groups.split_extra_cards'] = count($items) - 1;
        }

        return new MapperBatch($items, $next, $counters);
    }

    /**
     * One group card; part 1 keeps Apple's uid and name, later parts get a derived uid and "(n)".
     *
     * @param  list<string>  $memberLines
     */
    private static function groupCard(string $uid, string $name, int $part, array $memberLines): MappedItem
    {
        $label = $part === 1 ? $name : $name.' ('.$part.')';
        $cardUid = $part === 1 ? $uid : self::derivedUid($uid.'#'.$part);
        $head = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:'.VCardTextWriter::lite($cardUid), 'X-ADDRESSBOOKSERVER-KIND:group', 'FN:'.VCardTextWriter::text($label), 'N:'.VCardTextWriter::text($label).';;;;'];

        return new MappedItem(MappedItem::GROUP, $cardUid, VCardTextWriter::card([...$head, ...$memberLines, 'END:VCARD']));
    }

    /** Apple's id minus the `:ABPerson` / `:ABGroup` suffix; a stable derived one when it is absent or odd. */
    private static function uid(string $apple, AppleSource $source, int $pk, string $kind = 'person'): string
    {
        $uid = preg_replace('/:AB(Person|Group)$/', '', trim($apple)) ?? '';
        if ($uid !== '' && preg_match('/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/', $uid) === 1) {
            return $uid;
        }

        return self::derivedUid($source->id.'/'.$kind.'/'.$pk);
    }

    private static function derivedUid(string $seed): string
    {
        $h = sha1($seed);

        return sprintf('%s-%s-%s-%s-%s', substr($h, 0, 8), substr($h, 8, 4), substr($h, 12, 4), substr($h, 16, 4), substr($h, 20, 12));
    }

    /** @param array<string, int> $counters */
    private static function bump(array &$counters, string $key, int $by = 1): void
    {
        $counters[$key] = ($counters[$key] ?? 0) + $by;
    }
}
