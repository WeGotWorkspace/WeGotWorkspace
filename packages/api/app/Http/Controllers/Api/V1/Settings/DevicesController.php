<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Settings;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Support\ListResponse;
use App\Services\Native\NativeDeviceSessions;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/** The caller's devices with a native client. A device of someone else answers 404. */
final class DevicesController
{
    public function __construct(private readonly NativeDeviceSessions $devices) {}

    public function index(Request $request): JsonResponse
    {
        $principal = $this->principal($request);

        $devices = $this->devices->listFor($principal['username'], $principal['sid'] ?? null);

        return ListResponse::json($devices, legacy: ['devices' => $devices]);
    }

    public function destroy(Request $request, string $deviceId): Response
    {
        $this->devices->revoke($this->principal($request)['username'], $deviceId);

        return response()->noContent();
    }

    /** @return array{username: string, role: string, sid?: string} */
    private function principal(Request $request): array
    {
        /** @var array{username: string, role: string, sid?: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return $principal;
    }
}
