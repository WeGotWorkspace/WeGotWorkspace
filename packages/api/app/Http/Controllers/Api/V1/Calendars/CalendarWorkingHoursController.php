<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Calendars;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Calendars\WorkingHours\WorkingHoursPayload;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** The caller's working hours (#2933). */
final class CalendarWorkingHoursController
{
    public function __construct(private readonly WorkingHoursPayload $workingHours) {}

    public function show(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return response()->json($this->workingHours->show($principal['username']));
    }

    public function update(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $payload = json_decode((string) $request->getContent(), true);

        return response()->json($this->workingHours->update($principal['username'], $payload));
    }
}
