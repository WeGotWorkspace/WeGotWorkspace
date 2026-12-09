<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Support\CspFormActions;
use App\Support\CspNonce;
use App\Support\McpPaths;
use App\Support\SecurityHeaderPolicy;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class WgwSecurityHeaders
{
    public function __construct(
        private CspNonce $nonce,
        private CspFormActions $formActions,
    ) {}

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);
        $response->headers->remove('X-Powered-By');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('X-Frame-Options', 'SAMEORIGIN');
        // A route may set a stricter policy of its own (the OIDC callback URL carries a code).
        if (! $response->headers->has('Referrer-Policy')) {
            $response->headers->set('Referrer-Policy', 'strict-origin-when-cross-origin');
        }
        $mcp = McpPaths::matches($request);
        if (! $mcp) {
            $response->headers->set('Cross-Origin-Resource-Policy', SecurityHeaderPolicy::RESOURCE_POLICY);
        }
        if (str_contains((string) $response->headers->get('Content-Type'), 'text/html')) {
            $response->headers->set('Permissions-Policy', SecurityHeaderPolicy::PERMISSIONS_POLICY);
            if (! $mcp && ! McpPaths::isOauthLogin($request)) {
                $response->headers->set('Cross-Origin-Opener-Policy', SecurityHeaderPolicy::OPENER_POLICY);
            }
            $response->headers->set(
                'Content-Security-Policy',
                SecurityHeaderPolicy::policy(
                    $this->nonce->issued() ? $this->nonce->value() : null,
                    $this->formActions->sources(),
                ),
            );
        }
        if ($request->isSecure()) {
            $response->headers->set('Strict-Transport-Security', SecurityHeaderPolicy::HSTS);
        }

        return $response;
    }
}
