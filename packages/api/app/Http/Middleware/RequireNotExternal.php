<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Models\User;
use App\Services\Guest\ExternalUserGate;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * `wgw.not-external` (Epic #2840): 403 for an invited guest. Runs after authentication, so the
 * caller is known: the `wgw.auth` principal, or the user of an OAuth bearer (`auth:api`, as on
 * `/mcp`). A request with neither is left to the auth and role middleware.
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
        $user = $request->user();
        if (is_array($principal)) {
            $this->gate->assertNotExternal((string) $principal['username']);
        } elseif ($user instanceof User) {
            $this->gate->assertNotExternal((string) $user->username);
        }

        return $next($request);
    }
}
