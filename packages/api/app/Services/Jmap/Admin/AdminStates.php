<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * The opaque state of an admin type: a short digest of what its `/get` returns, so the push
 * check and the pull read the same thing and the state never carries a name or a path.
 */
final class AdminStates
{
    public static function digest(mixed $value): string
    {
        return substr(hash('sha256', (string) json_encode($value, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION)), 0, 16);
    }

    public static function ofSingleton(AdminSingletonSource $source): string
    {
        return self::digest($source->read());
    }
}
