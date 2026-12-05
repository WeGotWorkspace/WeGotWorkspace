<?php

declare(strict_types=1);

namespace App\Services\Import\Adapters;

use App\Services\Import\ImportItemRange;

/**
 * Cuts a vCard file into card blocks as one forward pass over a stream, keeping
 * only byte offsets. Same block rules as ContactCardVcfImportSupport::splitVcards
 * (prelude, orphan END, stub cards and a truncated last card are skipped), but
 * the file is never held in memory: memory is bounded by the read chunk.
 */
final class VcardStreamScanner
{
    private const CHUNK = 8192;

    private const BOM = "\xEF\xBB\xBF";

    /**
     * @param  resource  $stream
     * @return \Generator<int, ImportItemRange>
     */
    public function scan($stream): \Generator
    {
        $offset = 0;
        $start = null;
        $hasContent = false;
        $atLineStart = true;

        while (($chunk = fgets($stream, self::CHUNK)) !== false) {
            $length = strlen($chunk);
            if ($atLineStart) {
                $skip = $offset === 0 && str_starts_with($chunk, self::BOM) ? strlen(self::BOM) : 0;
                $line = trim(substr($chunk, $skip));
                if ($start === null) {
                    if (strcasecmp($line, 'BEGIN:VCARD') === 0) {
                        $start = $offset + $skip;
                        $hasContent = false;
                    }
                } elseif (strcasecmp($line, 'END:VCARD') === 0) {
                    if ($hasContent) {
                        yield new ImportItemRange($start, $offset + $length - $start);
                    }
                    $start = null;
                } elseif ($line !== '' && preg_match('/^(VERSION|PRODID)[:;]/i', $line) !== 1) {
                    $hasContent = true;
                }
            }
            $atLineStart = str_ends_with($chunk, "\n");
            $offset += $length;
        }
    }
}
