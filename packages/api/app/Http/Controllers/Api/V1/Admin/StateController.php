<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Services\Admin\AdminStateService;
use Illuminate\Http\JsonResponse;

/**
 * Deprecated: users and Teams only, until they move to JMAP (#3230). The instance settings
 * that used to come with them are the JMAP `AdminSettings` object (#3231).
 */
final class StateController
{
    public function __construct(private AdminStateService $admin) {}

    public function __invoke(): JsonResponse
    {
        return response()->json($this->admin->snapshot());
    }
}
