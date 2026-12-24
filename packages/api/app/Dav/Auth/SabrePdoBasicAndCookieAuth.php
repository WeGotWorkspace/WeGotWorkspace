<?php

declare(strict_types=1);

namespace App\Dav\Auth;

use App\Models\User;
use App\Services\Auth\AppPasswordScope;
use App\Services\Auth\LoginIdentifierResolver;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\ProtocolCredentials;
use Sabre\DAV\Auth\Backend\PDOBasicAuth;
use Sabre\HTTP\RequestInterface;
use Sabre\HTTP\ResponseInterface;

final class SabrePdoBasicAndCookieAuth extends PDOBasicAuth
{
    private const VERIFIED_SECONDS = 300;

    private ?RequestAppPasswordScope $scopeHolder = null;

    /** The username a typed username or email resolved to, for the principal URL (#2508). */
    private ?string $resolvedUsername = null;

    /**
     * Where the scope of the sign-in goes once a password is matched (#2511).
     */
    public function setScopeHolder(RequestAppPasswordScope $holder): void
    {
        $this->scopeHolder = $holder;
    }

    /** @return array<mixed> */
    public function check(RequestInterface $request, ResponseInterface $response)
    {
        $this->scopeHolder?->reset();
        $this->forgetResolvedUsername();
        $fromGate = SabreUiAuthGate::validatedUsername($this->realm);
        if ($fromGate !== null) {
            // A browser session is the person themself: no limit.
            $this->scopeHolder?->set(AppPasswordScope::all());

            return [true, $this->principalPrefix.$fromGate];
        }

        $result = parent::check($request, $response);
        if ($result[0] === true && $this->resolvedUsername !== null) {
            // The principal is the username, never the typed email.
            return [true, $this->principalPrefix.$this->resolvedUsername];
        }

        return $result;
    }

    private function forgetResolvedUsername(): void
    {
        $this->resolvedUsername = null;
    }

    public function validateUserPass($username, $password)
    {
        // Protocol sign-in off (#3049): refused without counting, so no client is throttled for it.
        if (app(SecurityPolicy::class)->protocolOff()) {
            return false;
        }
        $limiter = app(LoginRateLimiter::class);
        $ip = request()->ip();
        $clientIp = is_string($ip) ? $ip : '';
        $typed = strtolower(trim((string) $username));
        $password = (string) $password;
        $userAgent = request()->userAgent();
        // Username or email (#2508): resolved before the limiter, which keys on the username.
        $user = app(LoginIdentifierResolver::class)->resolveUsername($typed);
        $limitName = $limiter->keyName($user, $typed);
        if (! $limiter->allowProtocol($limitName, $clientIp)) {
            // Throttled: only a valid app password still gets in; the account
            // password is not checked. No hit and no reset on that success.
            $credentials = app(ProtocolCredentials::class);
            $scope = null;
            if ($user !== null && $credentials->verifyAppPasswordOnly($user, $password, is_string($userAgent) ? $userAgent : null, ProtocolCredentials::DAV, $scope)) {
                $this->resolvedUsername = $user;
                $this->scopeHolder?->set($scope ?? AppPasswordScope::all());

                return true;
            }

            throw new TooManyAttempts($limiter->protocolRetryAfter($limitName, $clientIp));
        }
        if ($user === null) {
            $limiter->hitProtocol($limitName, $clientIp);

            return false;
        }

        $scope = null;
        $valid = app(ProtocolCredentials::class)->verify(
            $user,
            $password,
            is_string($userAgent) ? $userAgent : null,
            fn (): bool => $this->passwordMatches($user, $password),
            ProtocolCredentials::DAV,
            $scope,
        );
        if (! $valid) {
            $limiter->hitProtocol($limitName, $clientIp);

            return false;
        }
        $this->resolvedUsername = $user;
        $limiter->rememberAddress($user, $clientIp);
        $this->scopeHolder?->set($scope ?? AppPasswordScope::all());

        return true;
    }

    private function passwordMatches(string $username, string $password): bool
    {
        $row = User::query()->where('username', $username)->first(['id', 'digest']);
        if ($row === null) {
            return false;
        }

        $digest = (string) $row->digest;
        $secret = (string) config('app.key');
        $memory = app(VerifiedPasswordMemory::class)->store();
        if ($memory === null) {
            return password_verify($password, $digest);
        }

        // A keyed MAC, so the cache never holds anything that recovers or replays the
        // password; the digest in it makes a password change or rehash miss at once.
        // The key is keyed too, so installs sharing one APCu segment keep separate entries.
        $key = 'dav-basic-verified:'.substr(hash_hmac('sha256', (string) $row->id, $secret), 0, 32);
        $mac = hash_hmac('sha256', $row->id.'|'.$digest.'|'.$password, $secret);
        $remembered = $memory->get($key);
        if (is_string($remembered) && hash_equals($remembered, $mac)) {
            return true;
        }
        if (! password_verify($password, $digest)) {
            return false;
        }
        $memory->put($key, $mac, self::VERIFIED_SECONDS);

        return true;
    }
}
