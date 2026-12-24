<?php

declare(strict_types=1);

namespace App\Services\Meet;

use App\Dav\Auth\SabreUiAuthGate;
use App\Exceptions\ApiHttpException;
use App\Services\Auth\BearerAuthenticationService;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\ProtocolCredentials;
use App\Services\Auth\SabreCredentialValidator;
use Illuminate\Http\Request;

/**
 * Resolves the authenticated username for meet endpoints: JWT bearer,
 * {@code sabre_ui_auth} cookie, or HTTP Basic.
 *
 * Only accounts resolve. A guest-role bearer (a public Drive link session,
 * subject {@code share:<key>}) is not an account: Meet, RTC, presence and
 * collaboration treat it exactly like an anonymous caller.
 */
final class MeetRequestAuth
{
    public function __construct(
        private BearerAuthenticationService $bearer,
        private SabreCredentialValidator $credentials,
        private LoginRateLimiter $limiter,
        private ProtocolCredentials $protocolCredentials,
        private LoginIdentifierResolver $identifiers,
    ) {}

    /**
     * @return non-empty-string|null
     */
    public function tryAuthenticatedUsername(Request $request, string $realm): ?string
    {
        $principal = $this->bearer->authenticate($request->header('Authorization'));
        if ($principal !== null && $principal['role'] !== 'guest') {
            $username = strtolower(trim($principal['username']));
            if ($username !== '') {
                return $username;
            }
        }

        $cookieRaw = $request->cookies->get('sabre_ui_auth');
        $cookieUser = SabreUiAuthGate::validatedUsernameFromRaw(
            is_string($cookieRaw) ? $cookieRaw : null,
            $realm,
        );
        if ($cookieUser !== null) {
            return $cookieUser;
        }

        $header = $request->header('Authorization');
        if (! is_string($header) || ! preg_match('/^Basic\s+(\S+)$/i', $header, $matches)) {
            return null;
        }

        $decoded = base64_decode((string) $matches[1], true);
        if (! is_string($decoded) || ! str_contains($decoded, ':')) {
            return null;
        }

        [$user, $password] = explode(':', $decoded, 2);
        $typed = strtolower(trim($user));
        // Protocol sign-in off (#3049): refused without counting, so no client is throttled for it.
        if ($typed === '' || app(SecurityPolicy::class)->protocolOff()) {
            return null;
        }

        $ip = $request->ip();
        $clientIp = is_string($ip) ? $ip : '';
        // Username or email (#2508): resolved before the limiter, which keys on the username.
        $username = $this->identifiers->resolveUsername($typed);
        $limitName = $this->limiter->keyName($username, $typed);
        if (! $this->limiter->allowProtocol($limitName, $clientIp)) {
            // Throttled: only a valid app password still gets in (#2273).
            if ($username !== null && $this->protocolCredentials->verifyAppPasswordOnly($username, $password, $request->userAgent(), ProtocolCredentials::MEET)) {
                return $username;
            }

            throw new ApiHttpException(
                429,
                'Too many login attempts. Please try again later.',
                'throttled',
                headers: ['Retry-After' => $this->limiter->protocolRetryAfter($limitName, $clientIp)],
            );
        }
        $valid = $username !== null && $this->protocolCredentials->verify(
            $username,
            $password,
            $request->userAgent(),
            fn (): bool => $this->credentials->validate($username, $password, $realm),
            ProtocolCredentials::MEET,
        );
        if (! $valid) {
            $this->limiter->hitProtocol($limitName, $clientIp);

            return null;
        }
        $this->limiter->rememberAddress($username, $clientIp);

        return $username;
    }
}
