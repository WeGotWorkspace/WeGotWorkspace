<?php

declare(strict_types=1);

namespace Tests\Support\Dav;

use App\Dav\Storage\DavPayloadCodec;
use RuntimeException;

/**
 * Stores data in a form no parser reads, so a test proves every path goes
 * through the codec: a path around it reads the marked form and fails, and
 * a path that writes around it leaves an unmarked row that load() refuses.
 */
final class MarkedDavPayloadCodec implements DavPayloadCodec
{
    public const MARK = 'wgw-test-sealed:';

    public function store(string $plain): string
    {
        return self::MARK.base64_encode($plain);
    }

    public function load(?string $stored): ?string
    {
        if ($stored === null) {
            return null;
        }
        if (! str_starts_with($stored, self::MARK)) {
            throw new RuntimeException('A row was written around the DAV payload codec.');
        }

        return (string) base64_decode(substr($stored, strlen(self::MARK)), true);
    }
}
