<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Services\Admin\AdminStorageService;
use Illuminate\Http\JsonResponse;

final class StorageController
{
    public function __construct(private AdminStorageService $storage) {}

    public function __invoke(): JsonResponse
    {
        return response()->json($this->storage->snapshot());
    }
}
