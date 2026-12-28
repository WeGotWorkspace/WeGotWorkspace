<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Services\Update\UpdateStateStore;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Response;

final class UpdateLogController
{
    public function __construct(private UpdateStateStore $store) {}

    public function show(): JsonResponse
    {
        return response()->json(['lines' => $this->store->readLog()]);
    }

    public function destroy(): Response
    {
        $this->store->clearLog();

        return response()->noContent();
    }
}
