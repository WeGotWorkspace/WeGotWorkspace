<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Native;

use App\Services\Native\NativeClient;
use App\Support\ApiUrlBuilder;
use App\Support\NativeContract;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * What a native client reads before anyone signs in, so a wrong address or a server that is
 * too old fails there. Public: it holds nothing a visitor of the sign-in page cannot see.
 */
final class DiscoveryController
{
    public function __construct(
        private readonly ApiUrlBuilder $urls,
        private readonly NativeClient $client,
    ) {}

    public function __invoke(Request $request): JsonResponse
    {
        return response()->json([
            'product' => 'wegotworkspace',
            'name' => $request->getHost(),
            ...NativeContract::versions(),
            'jmapSessionEndpoint' => $this->urls->v1('jmap/session'),
            'signIn' => $this->client->endpoints(),
        ])->header('Cache-Control', 'no-store');
    }
}
