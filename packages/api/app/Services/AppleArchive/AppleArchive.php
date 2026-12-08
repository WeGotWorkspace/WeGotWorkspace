<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * An extracted Apple archive (Contacts `.abbu` now, Calendar `.icbu` next):
 * finds the source databases, opens them with their WAL and asks the mapper
 * what each holds. Everything format-specific is behind the ArchiveMapper.
 */
final class AppleArchive
{
    public const ROOT_SOURCE = 'root';

    public function __construct(private readonly string $root, private readonly ArchiveMapper $mapper) {}

    public static function extract(string $zipPath, string $root, ArchiveMapper $mapper, ?ZipSafeExtractor $extractor = null): self
    {
        SqliteWal::assertAvailable();
        $extracted = ($extractor ?? new ZipSafeExtractor)->extract($zipPath, $root, $mapper->profile());
        $db = $mapper->profile()->databaseName;
        $found = array_filter($extracted, static fn (string $p): bool => basename($p) === $db);
        if ($found === []) {
            throw new AppleArchiveException(AppleArchiveException::NOT_AN_ARCHIVE, 'This zip does not look like an Apple archive for this app.');
        }

        return new self($root, $mapper);
    }

    /** @return list<AppleSource> */
    public function sources(): array
    {
        $profile = $this->mapper->profile();
        $support = $profile->supportDir ?? '';
        $sources = [];
        $rootDb = $this->root.'/'.$profile->databaseName;
        if (is_file($rootDb)) {
            $sources[] = new AppleSource(self::ROOT_SOURCE, $rootDb, $this->root.'/'.$support);
        }
        if ($profile->sourcesDir !== null) {
            $dirs = glob($this->root.'/'.$profile->sourcesDir.'/*', GLOB_ONLYDIR) ?: [];
            sort($dirs);
            foreach ($dirs as $dir) {
                if (is_file($dir.'/'.$profile->databaseName)) {
                    $sources[] = new AppleSource(basename($dir), $dir.'/'.$profile->databaseName, $dir.'/'.$support);
                }
            }
        }

        return $sources;
    }

    public function source(string $id): ?AppleSource
    {
        foreach ($this->sources() as $source) {
            if ($source->id === $id) {
                return $source;
            }
        }

        return null;
    }

    public function open(AppleSource $source): AppleDatabase
    {
        return SqliteWal::open($source->databasePath);
    }

    /**
     * Non-empty sources; a source that cannot be read is listed in `failed`
     * and the others carry on.
     *
     * @return array{sources: list<SourceSummary>, failed: list<array{id: string, code: string}>}
     */
    public function listSources(): array
    {
        $summaries = [];
        $failed = [];
        foreach ($this->sources() as $source) {
            try {
                $summary = $this->mapper->summarize($this->open($source), $source);
            } catch (AppleArchiveException $e) {
                if ($e->errorCode === AppleArchiveException::SQLITE_UNAVAILABLE) {
                    throw $e;
                }
                $failed[] = ['id' => $source->id, 'code' => $e->errorCode];

                continue;
            }
            if ($summary !== null) {
                $summaries[] = $summary;
            }
        }

        return ['sources' => $summaries, 'failed' => $failed];
    }
}
