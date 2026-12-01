<?php

declare(strict_types=1);

namespace App\Dav\Auth;

use App\Models\User;
use App\Services\Auth\AppPasswordScope;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Auth\ProtocolCredentials;
use Sabre\DAV\Auth\Backend\PDOBasicAuth;
use Sabre\HTTP\RequestInterface;
use Sabre\HTTP\ResponseInterface;

final class SabrePdoBasicAndCookieAuth extends PDOBasicAuth
{
    private const VERIFIED_SECONDS = 300;

    private ?RequestAppPasswordScope $scopeHolder = null;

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
        $fromGate = SabreUiAuthGate::validatedUsername($this->realm);
        if ($fromGate !== null) {
            // A browser session is the person themself: no limit.
            $this->scopeHolder?->set(AppPasswordScope::all());

            return [true, $this->principalPrefix.$fromGate];
        }

        return parent::check($request, $response);
    }

    public function validateUserPass($username, $password)
    {
        $limiter = app(LoginRateLimiter::class);
        $ip = request()->ip();
        $clientIp = is_string($ip) ? $ip : '';
        $user = (string) $username;
        $password = (string) $password;
        $userAgent = request()->userAgent();
        if (! $limiter->allowProtocol($user, $clientIp)) {
            // Throttled: only a valid app password still gets in; the account
            // password is not checked. No hit and no reset on that success.
            $credentials = app(ProtocolCredentials::class);
            $scope = null;
            if ($credentials->verifyAppPasswordOnly($user, $password, is_string($userAgent) ? $userAgent : null, ProtocolCredentials::DAV, $scope)) {
                $this->scopeHolder?->set($scope ?? AppPasswordScope::all());

                return true;
            }

            throw new TooManyAttempts($limiter->protocolRetryAfter($user, $clientIp));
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
            $limiter->hitProtocol($user, $clientIp);

            return false;
        }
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
