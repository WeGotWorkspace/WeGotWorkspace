<?php

declare(strict_types=1);

namespace App\Http\Controllers\Federation;

use App\Services\Federation\Provider\ProviderDiscovery;
use Illuminate\Http\JsonResponse;

final class DiscoveryController
{
    public function __invoke(ProviderDiscovery $discovery): JsonResponse
    {
        return response()->json($discovery->document())
            ->withHeaders(['Cache-Control' => 'public, max-age=300']);
    }
}
