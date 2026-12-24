<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * A read handle on one Apple SQLite database. The archive is a foreign,
 * schema-less file (not our Eloquent connection), so it is read through this
 * one small wrapper instead of passing the driver object around.
 */
final class AppleDatabase
{
    private readonly \PDO $pdo;

    /** Opens the file; its -wal and -shm must already sit beside it. */
    public function __construct(string $databasePath)
    {
        try {
            $this->pdo = new \PDO('sqlite:'.$databasePath);
            $this->pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
            $this->pdo->exec('SELECT count(*) FROM sqlite_master');
        } catch (\PDOException $e) {
            throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'The database in the archive is damaged or not a SQLite file.', $e);
        }
    }

    /**
     * @param  array<string, int|string>  $params  named parameters (":name" => value)
     * @return list<array<string, mixed>>
     */
    public function rows(string $sql, array $params = []): array
    {
        $stmt = $this->pdo->prepare($sql);
        foreach ($params as $name => $value) {
            $stmt->bindValue($name, $value, is_int($value) ? \PDO::PARAM_INT : \PDO::PARAM_STR);
        }
        $stmt->execute();

        return array_values($stmt->fetchAll(\PDO::FETCH_ASSOC));
    }

    /**
     * @param  array<string, int|string>  $params
     * @return array<string, mixed>|null
     */
    public function row(string $sql, array $params = []): ?array
    {
        return $this->rows($sql, $params)[0] ?? null;
    }

    /** @param array<string, int|string> $params */
    public function int(string $sql, array $params = []): int
    {
        $row = $this->row($sql, $params);

        return $row === null ? 0 : (int) array_values($row)[0];
    }

    /**
     * @param  array<string, int|string>  $params
     * @return list<mixed>
     */
    public function column(string $sql, array $params = []): array
    {
        return array_map(static fn (array $r): mixed => array_values($r)[0], $this->rows($sql, $params));
    }

    /** @return list<string> column names of a table */
    public function columns(string $table): array
    {
        return array_map('strval', array_column($this->rows('PRAGMA table_info('.preg_replace('/[^A-Za-z0-9_]/', '', $table).')'), 'name'));
    }
}
