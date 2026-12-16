<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The agreement with the native client WeGotDrive (repository files-client). The app in the field
 * updates later than a server, so a change that breaks a call it makes raises VERSION, and
 * the server keeps answering OLDEST_VERSION clients. The calls are listed in
 * tests/Architecture/NativeContractTest.php.
 */
final class NativeContract
{
    public const VERSION = 1;

    public const OLDEST_VERSION = 1;

    /** Older apps are told to update before they sign in. */
    public const MINIMUM_CLIENT_VERSION = '0.1.0';

    /** @return array{contractVersion: int, oldestContractVersion: int, minimumClientVersion: string} */
    public static function versions(): array
    {
        return [
            'contractVersion' => self::VERSION,
            'oldestContractVersion' => self::OLDEST_VERSION,
            'minimumClientVersion' => self::MINIMUM_CLIENT_VERSION,
        ];
    }
}
