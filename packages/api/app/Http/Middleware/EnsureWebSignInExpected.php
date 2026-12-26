<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Federation\Provider\ProviderSettings;
use App\Services\Mcp\McpEnabled;
use App\Services\Mcp\McpOAuthLoginRedirect;
use App\Services\Native\NativeClient;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The web sign-in step (`/oauth/session`) is open while assistants or workspace sign-in are
 * on, and otherwise only to a browser that a native client sent here.
 */
final class EnsureWebSignInExpected
{
    public function __construct(
        private McpEnabled $mcp,
        private ProviderSettings $federation,
    ) {}

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        $target = parse_url(McpOAuthLoginRedirect::relativeAuthorize($request), PHP_URL_PATH);
        if ($target === NativeClient::AUTHORIZE_PATH || $this->mcp->isOn() || $this->federation->isEnabled()) {
            return $next($request);
        }

        return EnsureMcpEnabled::refusal();
    }
}
