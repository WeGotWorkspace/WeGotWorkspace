<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

/**
 * The OpenID Provider metadata: exactly what is implemented, standard names only.
 */
final class ProviderDiscovery
{
    public function __construct(private readonly ProviderSettings $settings) {}

    /**
     * @return array<string, mixed>
     */
    public function document(): array
    {
        $issuer = $this->settings->issuer();
        $doc = [
            'issuer' => $issuer,
            'authorization_endpoint' => $issuer.'/oidc/authorize',
            'token_endpoint' => $issuer.'/oidc/token',
            'end_session_endpoint' => $issuer.'/oidc/logout',
            'jwks_uri' => $issuer.'/api/v1/.well-known/jwks.json',
            'response_types_supported' => ['code'],
            'response_modes_supported' => ['query'],
            'grant_types_supported' => ['authorization_code', 'refresh_token'],
            'subject_types_supported' => ['pairwise'],
            'id_token_signing_alg_values_supported' => ['RS256'],
            'scopes_supported' => AuthorizationRequestValidator::SUPPORTED_SCOPES,
            'token_endpoint_auth_methods_supported' => ['none', 'client_secret_basic', 'client_secret_post'],
            'code_challenge_methods_supported' => ['S256'],
            'claims_supported' => ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'auth_time', 'amr', 'name', 'preferred_username', 'sid'],
            'claims_parameter_supported' => false,
            'request_parameter_supported' => false,
            'request_uri_parameter_supported' => false,
            'authorization_response_iss_parameter_supported' => true,
            'backchannel_logout_supported' => false,
            'backchannel_logout_session_supported' => false,
        ];
        if ($this->settings->allowedOrigins() !== []) {
            $doc['client_id_metadata_document_supported'] = true;
        }

        return $doc;
    }
}
