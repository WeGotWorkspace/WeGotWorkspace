<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Services\Admin\AdminStateService;
use Illuminate\Http\JsonResponse;

/**
 * Deprecated: the users and Teams list, kept for the upgrade test (a release from before
 * `AdminUser`) and team-sim. The admin page reads `AdminUser` and `AdminTeam` (#3230) and the
 * instance settings as `AdminSettings` (#3231).
 */
final class StateController
{
    public function __construct(private AdminStateService $admin) {}

    public function __invoke(): JsonResponse
    {
        return response()->json($this->admin->snapshot());
    }
}
