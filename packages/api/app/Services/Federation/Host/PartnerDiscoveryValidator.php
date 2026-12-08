<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

/**
 * Accepts a discovery document only when it cannot be used to send a person or a token somewhere
 * the admin did not approve (Epic #2569, threat T1): the issuer sits on the address that was
 * typed, and the authorization, token and key endpoints sit on the issuer's origin over https.
 * Returns the small subset the host keeps; nothing else from the document is stored.
 */
final class PartnerDiscoveryValidator
{
    private const MAX_FIELD_BYTES = 2048;

    /** `partners.issuer` is string(255). */
    private const MAX_ISSUER_BYTES = 255;

    /**
     * @param  array<string, mixed>  $document
     * @return array{issuer: string, authorization_endpoint: string, token_endpoint: string, jwks_uri: string, end_session_endpoint: ?string, authorization_response_iss_parameter_supported: bool, backchannel_logout_supported: bool, backchannel_logout_session_supported: bool, token_endpoint_auth_methods_supported: list<string>}
     *
     * @throws PartnerDiscoveryException
     */
    public function validate(string $address, array $document): array
    {
        $issuer = $this->stringField($document, 'issuer');
        $issuerOrigin = $this->originOf($issuer);
        if ($issuerOrigin !== $address) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'The issuer is not on the workspace address.');
        }
        if (strlen($issuer) > self::MAX_ISSUER_BYTES) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'The issuer is too long.');
        }
        if (isset(parse_url($issuer)['query']) || isset(parse_url($issuer)['fragment'])) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'The issuer has a query or fragment.');
        }

        $endpoints = [];
        foreach (['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as $field) {
            $value = $this->stringField($document, $field);
            if ($this->originOf($value) !== $issuerOrigin || isset(parse_url($value)['fragment'])) {
                throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'An endpoint is not on the issuer origin.');
            }
            $endpoints[$field] = $value;
        }

        $endSession = null;
        if (isset($document['end_session_endpoint'])) {
            $candidate = $this->stringField($document, 'end_session_endpoint');
            // Optional: an unusable one is dropped, never trusted.
            $endSession = $this->originOf($candidate) === $issuerOrigin ? $candidate : null;
        }

        $this->assertListed($document, 'response_types_supported', 'code');
        $this->assertListed($document, 'code_challenge_methods_supported', 'S256');
        $algorithms = $document['id_token_signing_alg_values_supported'] ?? null;
        if (is_array($algorithms) && array_intersect(array_filter($algorithms, 'is_string'), ['RS256', 'ES256']) === []) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'No supported signing algorithm.');
        }

        $methods = $document['token_endpoint_auth_methods_supported'] ?? [];
        $methods = is_array($methods)
            ? array_values(array_filter($methods, static fn (mixed $m): bool => is_string($m) && strlen($m) <= 64))
            : [];

        return [
            'issuer' => $issuer,
            'authorization_endpoint' => $endpoints['authorization_endpoint'],
            'token_endpoint' => $endpoints['token_endpoint'],
            'jwks_uri' => $endpoints['jwks_uri'],
            'end_session_endpoint' => $endSession,
            'authorization_response_iss_parameter_supported' => ($document['authorization_response_iss_parameter_supported'] ?? false) === true,
            'backchannel_logout_supported' => ($document['backchannel_logout_supported'] ?? false) === true,
            'backchannel_logout_session_supported' => ($document['backchannel_logout_session_supported'] ?? false) === true,
            'token_endpoint_auth_methods_supported' => array_slice($methods, 0, 10),
        ];
    }

    /**
     * @param  array<string, mixed>  $document
     *
     * @throws PartnerDiscoveryException
     */
    private function stringField(array $document, string $field): string
    {
        $value = $document[$field] ?? null;
        if (! is_string($value) || $value === '' || strlen($value) > self::MAX_FIELD_BYTES) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'Missing or invalid '.$field.'.');
        }

        return $value;
    }

    /**
     * @param  array<string, mixed>  $document
     *
     * @throws PartnerDiscoveryException
     */
    private function assertListed(array $document, string $field, string $needed): void
    {
        $value = $document[$field] ?? null;
        if ($value !== null && (! is_array($value) || ! in_array($needed, $value, true))) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, $field.' lacks '.$needed.'.');
        }
    }

    /** The origin of an absolute http(s) URL in the one spelling {@see WorkspaceAddress} uses, or null. */
    private function originOf(string $url): ?string
    {
        $parts = parse_url($url);
        if (! is_array($parts) || isset($parts['user']) || isset($parts['pass'])) {
            return null;
        }
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = (string) ($parts['host'] ?? '');
        if ($host === '' || ! in_array($scheme, ['https', 'http'], true)) {
            return null;
        }
        $origin = $scheme.'://'.(str_contains($host, ':') ? '['.trim($host, '[]').']' : $host);
        if (isset($parts['port'])) {
            $origin .= ':'.(int) $parts['port'];
        }

        return WorkspaceAddress::normalize($origin);
    }
}
