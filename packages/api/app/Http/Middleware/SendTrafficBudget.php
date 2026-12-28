<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Native\NativeDevices;
use App\Support\TrafficBudget;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/** Tells the browser's request governor, and a native client, the traffic budget on every API answer. */
final class SendTrafficBudget
{
    public function __construct(private readonly NativeDevices $nativeDevices) {}

    public function handle(Request $request, Closure $next): Response
    {
        /** @var Response $response */
        $response = $next($request);
        $native = $this->nativeDevices->budgetFor($request);
        $response->headers->set(
            TrafficBudget::HEADER,
            TrafficBudget::header().($native === null ? '' : '; '.$native->header()),
        );

        return $response;
    }
}
