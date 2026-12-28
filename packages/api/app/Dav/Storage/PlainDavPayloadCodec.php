<?php

declare(strict_types=1);

namespace App\Dav\Storage;

/** Stores the data as it is. The default until data is encrypted at rest. */
final class PlainDavPayloadCodec implements DavPayloadCodec
{
    public function store(string $plain): string
    {
        return $plain;
    }

    public function load(?string $stored): ?string
    {
        return $stored;
    }
}
