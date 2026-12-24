<?php

declare(strict_types=1);

namespace Tests\Support\AppleArchive;

/**
 * Builds a small synthetic Apple Contacts database (Core Data shape, v22) and
 * zips it like Contacts.app does. No real data: every value is made up.
 *
 * `$shift` renumbers the entities (a real archive has both Contact = 21 and
 * Contact = 22 depending on the source).
 */
final class AbbuFixture
{
    public readonly \PDO $db;

    private int $pk = 0;

    public readonly int $contactEnt;

    public readonly int $groupEnt;

    private readonly string $joinTable;

    private readonly string $joinContacts;

    private readonly string $joinGroups;

    public function __construct(public readonly string $path, int $shift = 0, bool $wal = false)
    {
        @mkdir(dirname($path), 0700, true);
        $this->db = new \PDO('sqlite:'.$path);
        $this->db->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        if ($wal) {
            $this->db->exec('PRAGMA journal_mode=WAL');
            $this->db->exec('PRAGMA wal_autocheckpoint=0');
        }
        $this->contactEnt = 22 - $shift;
        $this->groupEnt = 19 - $shift;
        $this->joinTable = 'Z_'.$this->contactEnt.'PARENTGROUPS';
        $this->joinContacts = 'Z_'.$this->contactEnt.'CONTACTS';
        $this->joinGroups = 'Z_'.$this->groupEnt.'PARENTGROUPS1';
        $this->schema($shift);
    }

    private function schema(int $shift): void
    {
        $owned = 'Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZOWNER INTEGER, ZORDERINGINDEX INTEGER';
        foreach ([
            'ZABCDEMAILADDRESS' => 'ZADDRESS TEXT, ZLABEL TEXT',
            'ZABCDPHONENUMBER' => 'ZFULLNUMBER TEXT, ZLABEL TEXT',
            'ZABCDPOSTALADDRESS' => 'ZSTREET TEXT, ZCITY TEXT, ZSTATE TEXT, ZZIPCODE TEXT, ZCOUNTRYNAME TEXT, ZCOUNTRYCODE TEXT, ZSUBLOCALITY TEXT, ZREGION TEXT, ZLABEL TEXT',
            'ZABCDURLADDRESS' => 'ZURL TEXT, ZLABEL TEXT',
            'ZABCDRELATEDNAME' => 'ZNAME TEXT, ZLABEL TEXT',
            'ZABCDSOCIALPROFILE' => 'ZURLSTRING TEXT, ZUSERNAME TEXT, ZUSERIDENTIFIER TEXT, ZSERVICENAME TEXT, ZLABEL TEXT',
            'ZABCDMESSAGINGADDRESS' => 'ZADDRESS TEXT, ZSERVICE INTEGER, ZBUNDLEIDENTIFIERSSTRING TEXT, ZLABEL TEXT',
            'ZABCDCONTACTDATE' => 'ZDATE FLOAT, ZDATEYEARLESS FLOAT, ZLABEL TEXT',
            'ZABCDUNKNOWNPROPERTY' => 'ZDATA BLOB',
        ] as $table => $cols) {
            $this->db->exec("CREATE TABLE $table ($owned, $cols)");
        }
        $this->db->exec('CREATE TABLE ZABCDSERVICE (Z_PK INTEGER PRIMARY KEY, ZSERVICENAME TEXT)');
        $this->db->exec('INSERT INTO ZABCDSERVICE (Z_PK, ZSERVICENAME) VALUES (4, \'Skype\')');
        $this->db->exec('CREATE TABLE ZABCDNOTE (Z_PK INTEGER PRIMARY KEY, ZCONTACT INTEGER, ZTEXT TEXT)');
        $this->db->exec('CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME TEXT)');
        foreach (['ABCDGroup' => 18 + 1, 'ABCDSubscribedGroup' => 20, 'ABCDSmartGroup' => 21, 'ABCDContact' => 22, 'ABCDSubscribedContact' => 23] as $name => $ent) {
            $this->db->prepare('INSERT INTO Z_PRIMARYKEY VALUES (?, ?)')->execute([$ent - $shift, $name]);
        }
        $this->db->exec('CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZUNIQUEID TEXT, ZFIRSTNAME TEXT, ZMIDDLENAME TEXT, ZLASTNAME TEXT, ZTITLE TEXT, ZSUFFIX TEXT, ZNICKNAME TEXT, ZORGANIZATION TEXT, ZDEPARTMENT TEXT, ZJOBTITLE TEXT, ZMAIDENNAME TEXT, ZPHONETICFIRSTNAME TEXT, ZPHONETICMIDDLENAME TEXT, ZPHONETICLASTNAME TEXT, ZPHONETICORGANIZATION TEXT, ZBIRTHDAY FLOAT, ZBIRTHDAYYEARLESS FLOAT, ZMODIFICATIONDATE FLOAT, ZIMAGEDATA BLOB, ZTHUMBNAILIMAGEDATA BLOB, ZMEMOJIMETADATA BLOB, ZNAME TEXT)');
        $this->db->exec("CREATE TABLE {$this->joinTable} ({$this->joinContacts} INTEGER, {$this->joinGroups} INTEGER)");
    }

    /**
     * @param  array<string, mixed>  $cols  ZABCDRECORD columns (without Z_PK, Z_ENT)
     * @param  array<string, list<array<string, mixed>>>  $kids  child rows by table
     */
    public function contact(array $cols, array $kids = [], ?int $pk = null): int
    {
        $pk ??= ++$this->pk;
        $this->pk = max($this->pk, $pk);
        $cols += ['ZUNIQUEID' => sprintf('00000000-0000-4000-8000-%012d:ABPerson', $pk)];
        $this->insert('ZABCDRECORD', ['Z_PK' => $pk, 'Z_ENT' => $this->contactEnt] + $cols);
        foreach ($kids as $table => $rows) {
            foreach ($rows as $i => $row) {
                $owner = $table === 'ZABCDNOTE' ? ['ZCONTACT' => $pk] : ['ZOWNER' => $pk, 'ZORDERINGINDEX' => $i];
                $this->insert($table, $owner + $row);
            }
        }

        return $pk;
    }

    /** @param list<int> $memberPks */
    public function group(string $name, array $memberPks, ?string $uid = null): int
    {
        $pk = ++$this->pk;
        $this->insert('ZABCDRECORD', ['Z_PK' => $pk, 'Z_ENT' => $this->groupEnt, 'ZNAME' => $name, 'ZUNIQUEID' => $uid ?? sprintf('11111111-1111-4111-8111-%012d:ABGroup', $pk)]);
        $stmt = $this->db->prepare("INSERT INTO {$this->joinTable} ({$this->joinContacts}, {$this->joinGroups}) VALUES (?, ?)");
        $this->db->beginTransaction();
        foreach ($memberPks as $member) {
            $stmt->execute([$member, $pk]);
        }
        $this->db->commit();

        return $pk;
    }

    /** @param array<string, mixed> $row */
    private function insert(string $table, array $row): void
    {
        $names = implode(',', array_keys($row));
        $stmt = $this->db->prepare("INSERT INTO $table ($names) VALUES (".implode(',', array_fill(0, count($row), '?')).')');
        $i = 1;
        foreach ($row as $value) {
            $stmt->bindValue($i++, $value, is_string($value) && preg_match('//u', $value) !== 1 ? \PDO::PARAM_LOB : (is_int($value) ? \PDO::PARAM_INT : \PDO::PARAM_STR));
        }
        $stmt->execute();
    }

    /** Photo blob as Contacts stores it: 0x01 + image bytes. */
    public static function inlinePhoto(string $bytes): string
    {
        return "\x01".$bytes;
    }

    /** Reference to an external photo file: 0x02 + uuid. */
    public static function externalPhoto(string $uuid): string
    {
        return "\x02".$uuid;
    }

    /** A real, decodable JPEG of the given size (random colour blocks, so it does not compress away). */
    public static function jpeg(int $width, int $height, int $quality = 95, int $block = 12): string
    {
        $image = imagecreatetruecolor(max(1, $width), max(1, $height));
        mt_srand(7);
        for ($y = 0; $y < $height; $y += $block) {
            for ($x = 0; $x < $width; $x += $block) {
                $c = imagecolorallocate($image, mt_rand(0, 255), mt_rand(0, 255), mt_rand(0, 255));
                imagefilledrectangle($image, $x, $y, $x + $block - 1, $y + $block - 1, (int) $c);
            }
        }
        ob_start();
        imagejpeg($image, null, $quality);

        return (string) ob_get_clean();
    }

    /**
     * Zips folders as Contacts.app does. `$files` maps path inside the archive
     * to either a file on disk or literal bytes (prefix `bytes:`).
     *
     * @param  array<string, string>  $files
     */
    public static function zip(string $zipPath, array $files, ?string $wrapper = 'Contacts - 01-01-2026.abbu'): string
    {
        $zip = new \ZipArchive;
        $zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
        foreach ($files as $name => $source) {
            $inside = ($wrapper !== null ? $wrapper.'/' : '').$name;
            str_starts_with($source, 'bytes:') ? $zip->addFromString($inside, substr($source, 6)) : $zip->addFile($source, $inside);
        }
        $zip->close();

        return $zipPath;
    }

    /**
     * The database files as they sit in an archive: the main file, plus the
     * -wal and -shm copied while the connection is still open (nothing
     * checkpointed yet, so rows may live only in the WAL).
     *
     * @return array<string, string> archive path => file on disk
     */
    public function archiveFiles(string $prefix, string $copyDir): array
    {
        @mkdir($copyDir, 0700, true);
        $files = [];
        $base = basename($this->path);
        foreach (['', '-wal', '-shm'] as $suffix) {
            if (is_file($this->path.$suffix)) {
                $copy = $copyDir.'/'.basename($prefix).'-'.$base.$suffix;
                copy($this->path.$suffix, $copy);
                $files[$prefix.'AddressBook-v22.abcddb'.$suffix] = $copy;
            }
        }

        return $files;
    }
}
