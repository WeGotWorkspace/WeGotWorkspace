<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\Policy\SecurityPolicyAdmin;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The admin security policy (#3049): required two-factor, protocol sign-in and
 * the grace period. Only this route and `wgw:security-policy` change it, and
 * both log every change.
 */
final class SecurityPolicyController
{
    public function __construct(private SecurityPolicyAdmin $admin) {}

    public function show(): JsonResponse
    {
        return response()->json($this->admin->state());
    }

    /** Who a proposed policy affects, for the confirm that names them. */
    public function impact(Request $request): JsonResponse
    {
        $twoFactor = $request->query('twoFactor', SecurityPolicy::TWO_FACTOR_OFF);
        $protocol = $request->query('protocolSignIn', SecurityPolicy::PROTOCOL_ACCOUNT_PASSWORD);

        return response()->json($this->admin->impact(
            is_string($twoFactor) ? $twoFactor : '',
            is_string($protocol) ? $protocol : '',
        ));
    }

    public function update(Request $request): JsonResponse
    {
        /** @var array{username: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $values = [];
        foreach (['twoFactor', 'protocolSignIn', 'graceDays'] as $key) {
            if ($request->has($key)) {
                $values[$key] = $request->input($key);
            }
        }

        return response()->json($this->admin->save($values, $principal['username']));
    }
}
