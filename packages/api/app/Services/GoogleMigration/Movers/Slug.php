<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use Illuminate\Support\Str;

final class Slug
{
    /** A collection id from a Google name, stable per Google id. */
    public static function collectionId(string $prefix, string $name, string $googleId): string
    {
        $slug = Str::slug(Str::ascii($name));
        if ($slug === '') {
            $slug = substr(hash('sha256', $googleId), 0, 10);
        }

        return substr($prefix.'-'.$slug, 0, 48).'-'.substr(hash('sha256', $googleId), 0, 6);
    }

    public static function icsUid(string $ics): ?string
    {
        return preg_match('/^UID:(.+?)\r?$/m', $ics, $m) === 1 ? trim($m[1]) : null;
    }
}
