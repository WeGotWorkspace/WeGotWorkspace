<?php

declare(strict_types=1);

namespace App\Support\Net;

use RuntimeException;

/**
 * Why {@see SsrfSafeHttpFetcher} refused or could not finish a fetch.
 * Callers map the reason to their own error; this class carries no wording
 * meant for users.
 */
final class SafeFetchException extends RuntimeException
{
    public const INVALID_URL = 'invalid_url';

    public const SCHEME = 'scheme';

    public const PORT = 'port';

    public const USER_INFO = 'user_info';

    public const UNRESOLVABLE = 'unresolvable';

    public const NOT_PUBLIC = 'not_public';

    public const REFUSED_HOST = 'refused_host';

    public const REFUSED_URL = 'refused_url';

    /** The caller's shared time budget ran out before the next hop. */
    public const DEADLINE = 'deadline';

    public const REDIRECT_WITHOUT_LOCATION = 'redirect_without_location';

    public const TOO_MANY_REDIRECTS = 'too_many_redirects';

    public const TOO_LARGE = 'too_large';

    /** The answer was not 200. */
    public const STATUS = 'status';

    public const CONTENT_TYPE = 'content_type';

    public const INVALID_JSON = 'invalid_json';

    /** Timeout or connection error: worth trying again later. */
    public const TRANSPORT = 'transport';

    public function __construct(public readonly string $reason)
    {
        parent::__construct('Safe fetch refused: '.$reason);
    }

    /** The destination itself is off limits, as opposed to a failed transfer. */
    public function isRefusal(): bool
    {
        return in_array($this->reason, [
            self::INVALID_URL,
            self::SCHEME,
            self::PORT,
            self::USER_INFO,
            self::NOT_PUBLIC,
            self::REFUSED_HOST,
            self::REFUSED_URL,
        ], true);
    }
}
