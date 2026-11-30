<?php

declare(strict_types=1);

namespace Spike\VersionHistory;

/**
 * Prototype version store: reverse line deltas with keyframes, keyed by FileNode id.
 *
 * The live Drive file is always the current content. The store keeps earlier states: the newest stored version
 * is a full copy; when a newer one arrives, the previous head is rewritten as a delta back from the new head,
 * unless its seq is a keyframe (seq % keyframeInterval === 0), the diff is over the cap/time budget, or the delta
 * would not be smaller than the full copy. Every version keeps the sha256 of its full content; reads check it.
 *
 * Coalescing (snapshot of the pre-write content, taken just before Drive overwrites the file):
 * - forced: overwrite by upload/external write, restore;
 * - interval: the last version of this file is at least $windowSeconds old;
 * - idle: the file was not written for $idleSeconds (the previous editing burst has ended);
 * - handover: a different author writes and the previous writes are at least $handoverSeconds old.
 * Authors of all writes since the previous version are kept on the version.
 */
final class VersionStore
{
    public const FORCED_REASONS = ['overwrite', 'restore'];

    /** @var array<string, int> */
    public array $stats = ['diffs' => 0, 'diff_fallbacks' => 0, 'snapshots' => 0, 'skipped' => 0];

    public function __construct(
        private readonly \PDO $db,
        private readonly string $blobDir,
        private readonly int $keyframeInterval = 50,
        private readonly int $windowSeconds = 600,
        private readonly int $idleSeconds = 300,
        private readonly int $handoverSeconds = 60,
        private readonly int $maxEdits = 4000,
        private readonly float $diffBudgetSeconds = 2.0,
        private readonly bool $verifyEveryStep = false,
    ) {
        $this->db->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $this->db->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS file_versions (
                id INTEGER PRIMARY KEY,
                file_id INTEGER NOT NULL,
                seq INTEGER NOT NULL,
                saved_at INTEGER NOT NULL,
                authors TEXT NOT NULL,
                reason TEXT NOT NULL,
                size INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                format TEXT NOT NULL CHECK (format IN ('full', 'delta')),
                stored_bytes INTEGER NOT NULL,
                UNIQUE (file_id, seq)
            );
            CREATE TABLE IF NOT EXISTS file_version_state (
                file_id INTEGER PRIMARY KEY,
                last_write_at INTEGER NOT NULL,
                last_version_at INTEGER,
                pending_authors TEXT NOT NULL
            );
            SQL);
        if (!is_dir($blobDir)) {
            mkdir($blobDir, 0o775, true);
        }
    }

    /**
     * Called by Drive right before it replaces $current (the live content) with $new.
     *
     * @return int|null seq of the version recorded, or null when coalesced
     */
    public function beforeWrite(int $fileId, string $current, string $new, string $writer, int $now, string $reason = 'save'): ?int
    {
        $state = $this->state($fileId);
        if ($new === $current && !\in_array($reason, self::FORCED_REASONS, true)) {
            return null;
        }
        $pending = $state['pending_authors'];
        $why = null;
        if (\in_array($reason, self::FORCED_REASONS, true)) {
            $why = $reason;
        } elseif ($state['last_version_at'] === null) {
            $why = 'first';
        } elseif ($now - $state['last_write_at'] >= $this->idleSeconds) {
            $why = 'idle';
        } elseif ($now - $state['last_version_at'] >= $this->windowSeconds) {
            $why = 'interval';
        } elseif (!\in_array($writer, $pending, true) && $now - $state['last_write_at'] >= $this->handoverSeconds) {
            $why = 'handover';
        }

        $seq = null;
        if ($why !== null) {
            $seq = $this->snapshot($fileId, $current, $pending === [] ? ['unknown'] : $pending, $state['last_write_at'], $why);
            $pending = [];
            $state['last_version_at'] = $now;
        }
        if (!\in_array($writer, $pending, true)) {
            $pending[] = $writer;
        }
        $this->db->prepare('INSERT OR REPLACE INTO file_version_state (file_id, last_write_at, last_version_at, pending_authors) VALUES (?, ?, ?, ?)')
            ->execute([$fileId, $now, $state['last_version_at'], json_encode($pending)]);

        return $seq;
    }

    /**
     * Stores $content as the newest version (skipped when identical to the current head).
     *
     * @param list<string> $authors
     */
    public function snapshot(int $fileId, string $content, array $authors, int $savedAt, string $reason): ?int
    {
        $sha = hash('sha256', $content);
        $head = $this->head($fileId);
        if ($head !== null && $head['sha256'] === $sha) {
            ++$this->stats['skipped'];

            return null;
        }
        $seq = $head === null ? 1 : $head['seq'] + 1;
        $full = gzdeflate($content, 6);

        // 1. New head as a full copy (crash here leaves the old head intact and full).
        $this->writeBlob($fileId, $seq, 'full', $full);
        $this->db->prepare('INSERT INTO file_versions (file_id, seq, saved_at, authors, reason, size, sha256, format, stored_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$fileId, $seq, $savedAt, json_encode($authors), $reason, \strlen($content), $sha, 'full', \strlen($full)]);
        ++$this->stats['snapshots'];

        // 2. Rewrite the previous head as a delta back from the new head.
        if ($head !== null && $head['format'] === 'full' && $head['seq'] % $this->keyframeInterval !== 0) {
            $this->deltify($fileId, $head, $content);
        }

        return $seq;
    }

    /** @param array{seq: int, sha256: string, stored_bytes: int} $old */
    private function deltify(int $fileId, array $old, string $newer): void
    {
        $oldContent = $this->inflate($this->readBlob($fileId, $old['seq'], 'full'));
        $newLines = explode("\n", $newer);
        ++$this->stats['diffs'];
        $hunks = LineDiff::diff($newLines, explode("\n", $oldContent), $this->maxEdits, $this->diffBudgetSeconds);
        if ($hunks === null) {
            ++$this->stats['diff_fallbacks'];

            return;
        }
        $delta = DeltaCodec::encode($hunks);
        if (\strlen($delta) >= $old['stored_bytes']) {
            return;
        }
        // Never store a delta that does not rebuild the old content.
        if (hash('sha256', implode("\n", LineDiff::apply($newLines, $hunks))) !== $old['sha256']) {
            throw new \LogicException('Delta does not rebuild version ' . $old['seq']);
        }
        $this->writeBlob($fileId, $old['seq'], 'delta', $delta);
        $this->db->prepare("UPDATE file_versions SET format = 'delta', stored_bytes = ? WHERE file_id = ? AND seq = ?")
            ->execute([\strlen($delta), $fileId, $old['seq']]);
        @unlink($this->blobPath($fileId, $old['seq'], 'full'));
    }

    public function read(int $fileId, int $seq): string
    {
        $stmt = $this->db->prepare('SELECT seq, sha256, format FROM file_versions WHERE file_id = ? AND seq >= ? AND seq <= (SELECT MIN(seq) FROM file_versions WHERE file_id = ? AND seq >= ? AND format = \'full\') ORDER BY seq DESC');
        $stmt->execute([$fileId, $seq, $fileId, $seq]);
        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        if ($rows === [] || (int) end($rows)['seq'] !== $seq) {
            throw new \OutOfBoundsException("No version $seq for file $fileId");
        }
        // Work on the line array between steps; join to text only where the hash is checked.
        $lines = null;
        $content = '';
        $last = \count($rows) - 1;
        foreach ($rows as $i => $row) {
            if ($lines === null) {
                $content = $this->inflate($this->readBlob($fileId, (int) $row['seq'], 'full'));
                $lines = explode("\n", $content);
            } else {
                $lines = LineDiff::apply($lines, DeltaCodec::decode($this->readBlob($fileId, (int) $row['seq'], 'delta')));
                $content = null;
            }
            if ($i === 0 || $i === $last || $this->verifyEveryStep) {
                $content ??= implode("\n", $lines);
                if (hash('sha256', $content) !== $row['sha256']) {
                    throw new \UnexpectedValueException("Version {$row['seq']} of file $fileId fails its sha256 check");
                }
            }
        }

        return $content;
    }

    /** @return list<array<string, mixed>> */
    public function list(int $fileId): array
    {
        $stmt = $this->db->prepare('SELECT seq, saved_at, authors, reason, size, sha256, format, stored_bytes FROM file_versions WHERE file_id = ? ORDER BY seq DESC');
        $stmt->execute([$fileId]);

        return $stmt->fetchAll(\PDO::FETCH_ASSOC);
    }

    /** @return array{seq: int, sha256: string, format: string, stored_bytes: int}|null */
    private function head(int $fileId): ?array
    {
        $stmt = $this->db->prepare('SELECT seq, sha256, format, stored_bytes FROM file_versions WHERE file_id = ? ORDER BY seq DESC LIMIT 1');
        $stmt->execute([$fileId]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);

        return $row === false ? null : ['seq' => (int) $row['seq'], 'sha256' => $row['sha256'], 'format' => $row['format'], 'stored_bytes' => (int) $row['stored_bytes']];
    }

    /** @return array{last_write_at: int, last_version_at: int|null, pending_authors: list<string>} */
    private function state(int $fileId): array
    {
        $stmt = $this->db->prepare('SELECT last_write_at, last_version_at, pending_authors FROM file_version_state WHERE file_id = ?');
        $stmt->execute([$fileId]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if ($row === false) {
            return ['last_write_at' => 0, 'last_version_at' => null, 'pending_authors' => []];
        }

        return [
            'last_write_at' => (int) $row['last_write_at'],
            'last_version_at' => $row['last_version_at'] === null ? null : (int) $row['last_version_at'],
            'pending_authors' => json_decode($row['pending_authors'], true),
        ];
    }

    private function blobPath(int $fileId, int $seq, string $format): string
    {
        return $this->blobDir . '/' . $fileId . '/' . $seq . '.' . $format;
    }

    private function writeBlob(int $fileId, int $seq, string $format, string $bytes): void
    {
        $path = $this->blobPath($fileId, $seq, $format);
        if (!is_dir(\dirname($path))) {
            mkdir(\dirname($path), 0o775, true);
        }
        $tmp = $path . '.tmp';
        file_put_contents($tmp, $bytes);
        rename($tmp, $path);
    }

    private function readBlob(int $fileId, int $seq, string $format): string
    {
        $bytes = @file_get_contents($this->blobPath($fileId, $seq, $format));
        if ($bytes === false) {
            throw new \UnexpectedValueException("Missing $format blob for version $seq of file $fileId");
        }

        return $bytes;
    }

    private function inflate(string $blob): string
    {
        $content = gzinflate($blob);
        if ($content === false) {
            throw new \UnexpectedValueException('Full blob does not inflate');
        }

        return $content;
    }
}
