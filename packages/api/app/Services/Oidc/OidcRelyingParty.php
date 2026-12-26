<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Http\Support\ApiProblem;
use App\Models\OidcFlow;
use App\Support\Net\SafeFetchException;
use App\Support\PublicAppUrl;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The relying-party protocol, shared by every purpose (federation now,
 * Product#16 single sign-on later). Authorization code flow with PKCE (S256
 * only) and a nonce; no implicit or hybrid flow.
 *
 * `begin()` is called by a purpose's own start code. It writes the flow row
 * and returns the provider URL plus the cookie that binds the flow to this
 * browser. `complete()` is the generic callback: it finds the flow through the
 * cookie, runs every check, and gives verified claims to the handler named in
 * the flow. It maps nothing to an account and issues nothing.
 */
final class OidcRelyingParty
{
    public const CALLBACK_PATH = '/api/v1/oidc/callback';

    public const CODE_MAX_LENGTH = 4096;

    public const REFRESH_TOKEN_MAX_LENGTH = 4096;

    public function __construct(
        private readonly OidcDiscovery $discovery,
        private readonly OidcFlowStore $flows,
        private readonly OidcFlowCookie $cookie,
        private readonly OidcFetcher $fetcher,
        private readonly IdTokenValidator $validator,
        private readonly OidcPurposeRegistry $registry,
    ) {}

    /** The one redirect URI of this workspace. Never read from a request. */
    public static function redirectUri(): string
    {
        return PublicAppUrl::to(self::CALLBACK_PATH);
    }

    public static function callbackPath(): string
    {
        $path = parse_url(self::redirectUri(), PHP_URL_PATH);

        return is_string($path) && $path !== '' ? $path : self::CALLBACK_PATH;
    }

    /**
     * @param  list<string>  $scopes  `openid` is always sent; add `offline_access` for a refresh token.
     * @param  array<string, mixed>  $context  Kept encrypted with the flow and handed back to the handler.
     * @param  int|null  $maxAge  Seconds; also sends `max_age` and `prompt=login`, and the id-token must show a recent `auth_time`.
     *
     * @throws OidcException
     */
    public function begin(
        string $purpose,
        string $issuer,
        OidcClient $client,
        array $scopes = [],
        array $context = [],
        ?int $maxAge = null,
    ): OidcAuthorizationStart {
        if (! in_array($client->authMethod, OidcClient::AUTH_METHODS, true)) {
            throw new OidcException(OidcException::CLIENT_AUTH_UNSUPPORTED);
        }
        $metadata = $this->discovery->metadata($issuer);
        if ($metadata->codeChallengeMethods !== null && ! in_array('S256', $metadata->codeChallengeMethods, true)) {
            throw new OidcException(OidcException::PKCE_UNSUPPORTED);
        }
        if ($metadata->tokenAuthMethods !== null && ! in_array($client->authMethod, $metadata->tokenAuthMethods, true)) {
            throw new OidcException(OidcException::CLIENT_AUTH_UNSUPPORTED);
        }

        $started = $this->flows->begin($purpose, $issuer, $client, self::redirectUri(), $context, $maxAge);
        $flow = $started['flow'];
        $query = [
            'response_type' => 'code',
            'client_id' => $client->clientId,
            'redirect_uri' => $flow->redirect_uri,
            'scope' => implode(' ', array_values(array_unique(['openid', ...$scopes]))),
            'state' => $flow->state,
            'nonce' => $flow->nonce,
            'code_challenge' => $started['codeChallenge'],
            'code_challenge_method' => 'S256',
        ];
        if ($maxAge !== null) {
            $query['max_age'] = (string) $maxAge;
            $query['prompt'] = 'login';
        }
        $separator = str_contains($metadata->authorizationEndpoint, '?') ? '&' : '?';

        return new OidcAuthorizationStart(
            $metadata->authorizationEndpoint.$separator.http_build_query($query, '', '&', PHP_QUERY_RFC3986),
            $this->cookie->issue($started['flowId']),
        );
    }

    /**
     * The generic callback. Always answers through a handler when one can be
     * found, and always drops the flow cookie.
     */
    public function complete(Request $request): Response
    {
        $flow = null;
        $handler = null;
        try {
            $flowId = $this->cookie->read($request);
            if ($flowId === null) {
                throw new OidcException(OidcException::NO_COOKIE);
            }
            $flow = $this->flows->find($flowId);
            if (! $flow instanceof OidcFlow) {
                throw new OidcException(OidcException::FLOW_UNUSABLE);
            }
            $handler = $this->registry->for($flow->purpose);
            if ($handler === null) {
                throw new OidcException(OidcException::NO_HANDLER);
            }
            if (! $this->flows->isUsable($flow)) {
                throw new OidcException(OidcException::FLOW_UNUSABLE);
            }

            // A callback that does not carry this flow's state is not this flow's
            // callback: it must not use the flow up (a victim's browser sends its
            // own cookie to a link someone else made).
            $params = $request->query->all();
            $state = $params['state'] ?? null;
            if (! is_string($state) || ! hash_equals($flow->state, $state)) {
                throw new OidcException(OidcException::STATE_MISMATCH);
            }
            $claimed = $this->flows->consume($flowId);
            if (! $claimed instanceof OidcFlow) {
                throw new OidcException(OidcException::FLOW_UNUSABLE);
            }
            $signIn = $this->verify($params, $claimed, $handler);
        } catch (OidcException $e) {
            return $this->failed($e->reason, $flow, $handler, $request);
        } catch (SafeFetchException) {
            return $this->failed(OidcException::TOKEN_EXCHANGE_FAILED, $flow, $handler, $request);
        }

        return $this->withoutCookie($handler->complete($signIn, $request));
    }

    /**
     * @param  array<string, mixed>  $params  Query parameters of the callback.
     *
     * @throws OidcException
     * @throws SafeFetchException
     */
    private function verify(array $params, OidcFlow $flow, OidcPurposeHandler $handler): OidcVerifiedSignIn
    {
        $context = $this->contextOf($flow);

        if (array_key_exists('error', $params)) {
            throw new OidcException(OidcException::PROVIDER_ERROR);
        }
        $metadata = $this->discovery->metadata($flow->issuer);
        $iss = $params['iss'] ?? null;
        if ($iss !== null) {
            if (! is_string($iss) || $iss !== $flow->issuer) {
                throw new OidcException(OidcException::ISS_MISMATCH);
            }
        } elseif ($metadata->issParameterSupported) {
            throw new OidcException(OidcException::ISS_MISSING);
        }
        $code = $params['code'] ?? null;
        if (! is_string($code) || $code === '' || strlen($code) > self::CODE_MAX_LENGTH) {
            throw new OidcException(OidcException::NO_CODE);
        }

        $tokens = $this->redeem($metadata, $flow, $handler, $context, $code);
        $claims = $this->validator->validate($tokens['id_token'], $metadata, $flow->client_id, $flow->nonce, $flow->max_age);

        return new OidcVerifiedSignIn($context, $claims, $tokens['refresh_token']);
    }

    private function contextOf(OidcFlow $flow): OidcFlowContext
    {
        return new OidcFlowContext(
            $flow->purpose,
            $flow->issuer,
            $flow->client_id,
            $flow->client_auth,
            $this->flows->context($flow),
        );
    }

    /**
     * @return array{id_token: string, refresh_token: string|null}
     *
     * @throws OidcException
     * @throws SafeFetchException
     */
    private function redeem(
        OidcProviderMetadata $metadata,
        OidcFlow $flow,
        OidcPurposeHandler $handler,
        OidcFlowContext $context,
        string $code,
    ): array {
        $form = [
            'grant_type' => 'authorization_code',
            'code' => $code,
            'redirect_uri' => $flow->redirect_uri,
            'code_verifier' => $this->flows->verifier($flow),
        ];
        $headers = [];
        if ($flow->client_auth === OidcClient::AUTH_NONE) {
            $form['client_id'] = $flow->client_id;
        } else {
            $secret = $handler->clientSecret($context);
            if ($secret === null || $secret === '') {
                throw new OidcException(OidcException::MISSING_SECRET);
            }
            if ($flow->client_auth === OidcClient::AUTH_BASIC) {
                $headers['Authorization'] = 'Basic '.base64_encode(urlencode($flow->client_id).':'.urlencode($secret));
            } else {
                $form['client_id'] = $flow->client_id;
                $form['client_secret'] = $secret;
            }
        }
        $origin = OidcFetcher::originOf($metadata->issuer);
        if ($origin === null) {
            throw new OidcException(OidcException::INVALID_ISSUER);
        }
        $response = $this->fetcher->postForm($metadata->tokenEndpoint, $origin, $form, $headers, OidcFetcher::TOKEN_MAX_BYTES);

        $idToken = $response['id_token'] ?? null;
        if (! is_string($idToken) || $idToken === '') {
            throw new OidcException(OidcException::TOKEN_EXCHANGE_FAILED);
        }
        $refresh = $response['refresh_token'] ?? null;

        return [
            'id_token' => $idToken,
            'refresh_token' => is_string($refresh) && $refresh !== '' && strlen($refresh) <= self::REFRESH_TOKEN_MAX_LENGTH ? $refresh : null,
        ];
    }

    private function failed(string $reason, ?OidcFlow $flow, ?OidcPurposeHandler $handler, Request $request): Response
    {
        $response = $handler instanceof OidcPurposeHandler
            ? $handler->fail($reason, $flow instanceof OidcFlow ? $this->contextOf($flow) : null, $request)
            : ApiProblem::response(400, 'Sign-in could not be completed.', 'oidc_failed');

        return $this->withoutCookie($response);
    }

    private function withoutCookie(Response $response): Response
    {
        $response->headers->setCookie($this->cookie->forget());
        $response->headers->set('Cache-Control', 'no-store');
        // The address bar carries the authorization code.
        $response->headers->set('Referrer-Policy', 'no-referrer');

        return $response;
    }
}
