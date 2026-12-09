<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * A typed failure of the shared Apple archive layer. The code is the stable
 * contract (the API answers it as the error code); the message is for people.
 */
final class AppleArchiveException extends \RuntimeException
{
    public const NOT_AN_ARCHIVE = 'not_apple_archive';

    public const UNSAFE_ARCHIVE = 'unsafe_archive';

    public const ARCHIVE_TOO_LARGE = 'archive_too_large';

    public const SQLITE_UNAVAILABLE = 'sqlite_unavailable';

    public const UNSUPPORTED_SCHEMA = 'unsupported_schema';

    public const UNREADABLE_SOURCE = 'unreadable_source';

    public const EMPTY_ARCHIVE = 'empty_archive';

    public function __construct(public readonly string $errorCode, string $message, ?\Throwable $previous = null)
    {
        parent::__construct($message, 0, $previous);
    }
}
