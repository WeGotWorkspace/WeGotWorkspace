<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Federation\Provider\ProviderException;
use App\Services\Federation\Provider\ProviderSettings;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Every endpoint of the home identity provider answers "not enabled" while the
 * admin switch is off (the default). Runs before any parameter is read.
 */
final class EnsureFederationProviderEnabled
{
    public function __construct(private ProviderSettings $settings) {}

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        if ($this->settings->isEnabled()) {
            return $next($request);
        }

        return response()->json(ProviderException::notEnabled()->body(), 404)
            ->withHeaders(['Cache-Control' => 'no-store']);
    }
}
