<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use RuntimeException;
use Throwable;

/**
 * Why the relying-party layer refused something. The reason is for logs,
 * tests and the purpose handler; it is never wording for the person signing in
 * (a refusal must not tell an attacker which check failed).
 */
final class OidcException extends RuntimeException
{
    public const INVALID_ISSUER = 'invalid_issuer';

    public const DISCOVERY_FAILED = 'discovery_failed';

    public const DISCOVERY_THROTTLED = 'discovery_throttled';

    public const ISSUER_MISMATCH = 'issuer_mismatch';

    public const FOREIGN_ENDPOINT = 'foreign_endpoint';

    public const MALFORMED_METADATA = 'malformed_metadata';

    public const PKCE_UNSUPPORTED = 'pkce_unsupported';

    public const CLIENT_AUTH_UNSUPPORTED = 'client_auth_unsupported';

    public const KEYS_UNAVAILABLE = 'keys_unavailable';

    public const NO_COOKIE = 'no_cookie';

    public const FLOW_UNUSABLE = 'flow_unusable';

    public const NO_HANDLER = 'no_handler';

    public const PROVIDER_ERROR = 'provider_error';

    public const STATE_MISMATCH = 'state_mismatch';

    public const ISS_MISMATCH = 'iss_mismatch';

    public const ISS_MISSING = 'iss_missing';

    public const NO_CODE = 'no_code';

    public const TOKEN_EXCHANGE_FAILED = 'token_exchange_failed';

    public const MISSING_SECRET = 'missing_secret';

    public const TOKEN_TOO_LARGE = 'token_too_large';

    public const TOKEN_MALFORMED = 'token_malformed';

    public const ALGORITHM = 'algorithm';

    public const NO_KID = 'no_kid';

    public const UNKNOWN_KID = 'unknown_kid';

    public const KEY_TYPE = 'key_type';

    public const BAD_SIGNATURE = 'bad_signature';

    public const BAD_ISSUER = 'bad_issuer';

    public const BAD_AUDIENCE = 'bad_audience';

    public const EXPIRED = 'expired';

    public const NOT_YET_VALID = 'not_yet_valid';

    public const BAD_NONCE = 'bad_nonce';

    public const NO_SUBJECT = 'no_subject';

    public const AUTH_TOO_OLD = 'auth_too_old';

    public function __construct(public readonly string $reason, ?Throwable $previous = null)
    {
        parent::__construct('OIDC refused: '.$reason, 0, $previous);
    }
}
