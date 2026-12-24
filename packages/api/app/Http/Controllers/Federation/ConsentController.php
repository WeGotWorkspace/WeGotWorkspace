<?php

declare(strict_types=1);

namespace App\Http\Controllers\Federation;

use App\Models\User;
use App\Services\Federation\Provider\AuthorizeFlow;
use App\Services\Federation\Provider\ProviderException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

/**
 * The consent contract for chunk G's screen. Both calls need the web session
 * of the person who signed in at the authorize step and the `request` token
 * that step handed to the browser.
 *
 * GET  /oidc/consent?request=…  → what the screen shows.
 * POST /oidc/consent {request, decision: allow|deny} → {redirect}.
 */
final class ConsentController
{
    public function __construct(private AuthorizeFlow $flow) {}

    public function show(Request $request): JsonResponse
    {
        $user = $this->user();
        if ($user === null) {
            return $this->unauthenticated();
        }
        try {
            return response()->json($this->flow->consentDetails($this->token($request->query('request')), $user))
                ->withHeaders(['Cache-Control' => 'no-store']);
        } catch (ProviderException $e) {
            return AuthorizeFlow::jsonError($e);
        }
    }

    public function store(Request $request): JsonResponse
    {
        $user = $this->user();
        if ($user === null) {
            return $this->unauthenticated();
        }
        $origin = (string) $request->headers->get('Origin', '');
        if ($origin !== '' && strcasecmp((string) parse_url($origin, PHP_URL_HOST), $request->getHost()) !== 0) {
            return AuthorizeFlow::jsonError(new ProviderException('invalid_request', 'Invalid request origin.', 403));
        }
        $decision = $request->input('decision');
        if ($decision !== 'allow' && $decision !== 'deny') {
            return AuthorizeFlow::jsonError(new ProviderException('invalid_request', 'decision must be allow or deny.', 400));
        }
        try {
            $redirect = $this->flow->decide($this->token($request->input('request')), $user, $decision === 'allow');
        } catch (ProviderException $e) {
            return AuthorizeFlow::jsonError($e);
        }

        return response()->json(['redirect' => $redirect])->withHeaders(['Cache-Control' => 'no-store']);
    }

    private function user(): ?string
    {
        $user = Auth::guard('web')->user();

        return $user instanceof User && $user->isEnabled() ? (string) $user->username : null;
    }

    private function token(mixed $value): string
    {
        return is_string($value) ? $value : '';
    }

    private function unauthenticated(): JsonResponse
    {
        return response()->json(['error' => 'login_required', 'error_description' => 'Sign in first.'], 401);
    }
}
