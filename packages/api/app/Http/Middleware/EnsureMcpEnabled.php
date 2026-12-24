<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Mcp\McpEnabled;
use App\Support\McpPaths;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class EnsureMcpEnabled
{
    public function __construct(private McpEnabled $mcp) {}

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        if (! McpPaths::matches($request) || $this->mcp->isOn()) {
            return $next($request);
        }

        // The web sign-in step is shared with workspace sign-in (federation) and native
        // clients. EnsureWebSignInExpected refuses it when none of them asked for it; that
        // takes the session. Authorize, consent and token of the MCP server stay refused.
        if ($request->is('oauth/session')) {
            return $next($request);
        }

        if ($request->is('oauth/authorize') && $request->isMethod('GET')) {
            return response()->view('mcp.disabled', [], 403);
        }

        if ($request->is('mcp')) {
            return response()->json([
                'jsonrpc' => '2.0',
                'id' => null,
                'error' => [
                    'code' => -32000,
                    'message' => 'MCP is disabled by your administrator.',
                ],
            ], 403);
        }

        return self::refusal();
    }

    public static function refusal(): JsonResponse
    {
        return response()->json([
            'error' => 'temporarily_unavailable',
            'error_description' => 'MCP is disabled by your administrator.',
        ], 403);
    }
}
