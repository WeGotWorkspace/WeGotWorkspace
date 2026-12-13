<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Guest\ExternalUserGate;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * `wgw.not-external` (Epic #2840): 403 for an invited guest. Runs after `wgw.auth`, so the
 * principal is known; a request without one is left to the auth and role middleware.
 */
final class RequireNotExternal
{
    public function __construct(private ExternalUserGate $gate) {}

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        /** @var array{username: string, role: string}|null $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if (is_array($principal)) {
            $this->gate->assertNotExternal((string) $principal['username']);
        }

        return $next($request);
    }
}
