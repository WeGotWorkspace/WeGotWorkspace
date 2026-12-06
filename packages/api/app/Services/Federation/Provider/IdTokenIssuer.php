<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\Principal;
use App\Services\Auth\JwtConfigService;
use DateTimeImmutable;
use Lcobucci\JWT\Configuration;
use Lcobucci\JWT\Signer\Key\InMemory;
use Lcobucci\JWT\Signer\Rsa\Sha256;
use Lcobucci\JWT\Token\Plain;
use Lcobucci\JWT\Validation\Constraint\SignedWith;
use Throwable;

/**
 * Signs and reads the id-tokens of this workspace.
 *
 * Claims: iss (the workspace origin, not the API's own issuer string), sub
 * (pairwise), aud, exp, iat, nonce, auth_time, amr, name, preferred_username,
 * sid. No email, no groups and no `role`: an id-token is never an API access
 * token, because the access-token validator requires a role and the API
 * audience. Only the signing keys are shared with the API.
 */
final class IdTokenIssuer
{
    public const TTL_SECONDS = 600;

    public function __construct(
        private readonly JwtConfigService $jwt,
        private readonly ProviderSettings $settings,
        private readonly PairwiseSubject $subjects,
    ) {}

    /**
     * @param  list<string>  $amr
     */
    public function issue(
        string $username,
        ProviderClient $client,
        string $sid,
        int $authTime,
        array $amr,
        ?string $nonce,
    ): string {
        $cfg = $this->jwt->signingConfig();
        if ($cfg === null) {
            throw new ProviderException('server_error', 'Signing keys are missing.', 503);
        }
        if ($cfg['privateKey'] === '' || $client->clientId === '') {
            throw new ProviderException('server_error', 'Signing keys are missing.', 503);
        }
        $now = new DateTimeImmutable('@'.now()->getTimestamp());
        $config = Configuration::forSymmetricSigner(new Sha256, InMemory::plainText($cfg['privateKey']));
        $builder = $config->builder()
            ->withHeader('kid', $cfg['kid'])
            ->issuedBy($this->settings->issuer())
            ->permittedFor($client->clientId)
            ->relatedTo($this->subjects->for($username, $client->clientId))
            ->issuedAt($now)
            ->canOnlyBeUsedAfter($now)
            ->expiresAt($now->modify('+'.self::TTL_SECONDS.' seconds'))
            ->withClaim('auth_time', $authTime)
            ->withClaim('amr', $amr)
            ->withClaim('preferred_username', $username)
            ->withClaim('name', $this->displayName($username))
            ->withClaim('sid', $sid);
        if ($nonce !== null && $nonce !== '') {
            $builder = $builder->withClaim('nonce', $nonce);
        }

        return $builder->getToken($config->signer(), $config->signingKey())->toString();
    }

    /**
     * Claims of an id-token this workspace signed (any age), or null. Used for
     * `id_token_hint` at the end-session endpoint.
     *
     * @return array{aud: list<string>, sid: string|null, sub: string, preferred_username: string|null}|null
     */
    public function readOwn(string $token): ?array
    {
        if ($token === '' || strlen($token) > 16384) {
            return null;
        }
        try {
            $kid = $this->jwt->readKid($token);
            $cfg = $kid === null ? null : $this->jwt->verificationConfigForKid($kid);
            if ($cfg === null || $cfg['publicKey'] === '') {
                return null;
            }
            $config = Configuration::forSymmetricSigner(new Sha256, InMemory::plainText($cfg['publicKey']));
            $parsed = $config->parser()->parse($token);
            if (! $parsed instanceof Plain) {
                return null;
            }
            if (! $config->validator()->validate($parsed, new SignedWith($config->signer(), InMemory::plainText($cfg['publicKey'])))) {
                return null;
            }
            if ($parsed->claims()->get('iss') !== $this->settings->issuer()) {
                return null;
            }
            $aud = $parsed->claims()->get('aud', []);
            $sid = $parsed->claims()->get('sid');

            return [
                'aud' => is_array($aud) ? array_values(array_filter($aud, 'is_string')) : [],
                'sid' => is_string($sid) ? $sid : null,
                'sub' => (string) $parsed->claims()->get('sub', ''),
                'preferred_username' => is_string($name = $parsed->claims()->get('preferred_username')) ? $name : null,
            ];
        } catch (Throwable) {
            return null;
        }
    }

    private function displayName(string $username): string
    {
        $name = Principal::forUsername($username)?->displayname;

        return mb_substr(is_string($name) && trim($name) !== '' ? trim($name) : $username, 0, 255);
    }
}
