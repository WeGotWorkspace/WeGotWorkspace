<?php

declare(strict_types=1);

namespace App\Observers;

use App\Models\FileVersion;
use App\Services\Versions\VersionMarkers;

/**
 * Moves the `FileVersion` state on every saved or deleted version row
 * (#3225). Bulk query writes fire no model event: the services that run one
 * on wire-visible columns call {@see VersionMarkers::touch()} themselves.
 */
final class FileVersionObserver
{
    public function __construct(private readonly VersionMarkers $markers) {}

    public function saved(FileVersion $version): void
    {
        $this->markers->touch((string) $version->document_id);
    }

    public function deleted(FileVersion $version): void
    {
        $this->markers->touch((string) $version->document_id);
    }
}
