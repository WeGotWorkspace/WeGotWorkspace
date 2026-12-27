<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Http\Support\ApiProblem;
use App\Support\WgwSettings;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class EnsureCalendarsEnabled
{
    public function handle(Request $request, Closure $next): Response
    {
        $cfg = WgwSettings::normalized();
        if (! (bool) ($cfg[WgwSettings::CALENDAR_ENABLED] ?? true)) {
            return ApiProblem::response(403, 'Calendars are disabled.', 'forbidden');
        }

        return $next($request);
    }
}
