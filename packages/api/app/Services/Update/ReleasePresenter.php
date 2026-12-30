<?php

declare(strict_types=1);

namespace App\Services\Update;

/**
 * A release from the signed feed as the API shows it: camelCase names (#3139).
 * The signed manifest and the stored update state keep their own snake_case names.
 */
final class ReleasePresenter
{
    private const RENAMED = [
        'package_url' => 'packageUrl',
        'checksum_sha256' => 'checksumSha256',
        'checksum_signature' => 'checksumSignature',
        'min_php' => 'minPhp',
    ];

    /**
     * @param  array<string, mixed>|null  $release
     * @return array<string, mixed>|null
     */
    public static function present(?array $release): ?array
    {
        if ($release === null) {
            return null;
        }
        foreach (self::RENAMED as $old => $new) {
            if (array_key_exists($old, $release)) {
                $release[$new] = $release[$old];
                unset($release[$old]);
            }
        }

        return $release;
    }
}
