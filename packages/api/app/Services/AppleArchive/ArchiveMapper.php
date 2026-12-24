<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * The only per-app part of an Apple archive import: reads one source database
 * and produces output text (vCard for Contacts, later ICS for Calendar). The
 * archive reading, zip safety, WAL handling and step loop are shared.
 */
interface ArchiveMapper
{
    public function profile(): ArchiveProfile;

    /** Counts of one source; null when the source holds nothing importable. */
    public function summarize(AppleDatabase $db, AppleSource $source): ?SourceSummary;

    /**
     * Next batch of at most $limit items after $cursor (null = start). Items
     * are independent; a failure of one is a counter, never an exception.
     */
    public function map(AppleDatabase $db, AppleSource $source, ?string $cursor, int $limit): MapperBatch;
}
