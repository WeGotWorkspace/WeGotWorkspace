<?php

declare(strict_types=1);

namespace App\Services\Drive;

final class CollabDocFormats
{
    /** @var array<string, string> */
    private array $byExtension = [
        'md' => 'markdown',
        'markdown' => 'markdown',
        // Plain text opens in the Docs editor and is edited live too, so it takes comments and review.
        'txt' => 'text',
        // Sheets: a spreadsheet is edited live like a Doc, so it gets the same comment/review rights and threads.
        'ycsv' => 'spreadsheet',
        'csv' => 'spreadsheet',
    ];

    public function isCollabDocPath(string $virtualPath): bool
    {
        return $this->docTypeForPath($virtualPath) !== null;
    }

    public function docTypeForPath(string $virtualPath): ?string
    {
        $ext = strtolower(pathinfo($virtualPath, PATHINFO_EXTENSION));
        if ($ext === '') {
            return null;
        }

        return $this->byExtension[$ext] ?? null;
    }
}
