<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Support\ApiUrlBuilder;

/**
 * The one native client that may sign in. It is public (no secret): PKCE ties a code to the
 * app that asked for it, and the redirect is compared as a whole, never by prefix.
 */
final class NativeClient
{
    public const ID = 'wegotdrive';

    /** The app as a person knows it. The login screen shows the same name (`login-labels.ts`). */
    public const NAME = 'WeGotDrive';

    public const REDIRECT_URI = 'org.wegotworkspace.wegotdrive:/oauth/callback';

    public const AUTHORIZE_PATH = '/oauth/native/authorize';

    private const LABEL_LENGTH = 80;

    public function __construct(private readonly ApiUrlBuilder $urls) {}

    /** @return array{issuer: string, authorizationEndpoint: string, tokenEndpoint: string, revocationEndpoint: string, clientId: string, redirectUri: string, codeChallengeMethod: string} */
    public function endpoints(): array
    {
        return [
            'issuer' => $this->issuer(),
            'authorizationEndpoint' => $this->urls->appPath(self::AUTHORIZE_PATH),
            'tokenEndpoint' => $this->urls->v1('native/tokens'),
            'revocationEndpoint' => $this->urls->v1('native/tokens/revocations'),
            'clientId' => self::ID,
            'redirectUri' => self::REDIRECT_URI,
            'codeChallengeMethod' => 'S256',
        ];
    }

    /**
     * Who answered, for the `iss` parameter (RFC 9207). A client with several workspaces
     * compares it, so one workspace cannot pass off the code of another as its own.
     */
    public function issuer(): string
    {
        $parts = parse_url($this->urls->appPath(''));

        return ($parts['scheme'] ?? 'https').'://'.($parts['host'] ?? '').(isset($parts['port']) ? ':'.$parts['port'] : '');
    }

    /** The device name as a person may read it, or null when there is none. Invisible characters are dropped. */
    public static function label(mixed $value): ?string
    {
        if (! is_string($value) || strlen($value) > 1024 || ! mb_check_encoding($value, 'UTF-8')) {
            return null;
        }
        $label = trim((string) preg_replace(['/\p{C}+/u', '/\s+/u'], ['', ' '], $value));

        return $label === '' ? null : mb_substr($label, 0, self::LABEL_LENGTH);
    }
}
