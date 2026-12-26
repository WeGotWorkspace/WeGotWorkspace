<?php

declare(strict_types=1);

namespace App\Http\Controllers\Native;

use App\Exceptions\ApiHttpException;
use App\Models\User;
use App\Services\Federation\Provider\WebSignInRecord;
use App\Services\Guest\ExternalUserGate;
use App\Services\Native\NativeAuthCodes;
use App\Services\Native\NativeAuthorizationRequest;
use App\Services\Native\NativeClient;
use App\Support\CspFormActions;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * Where a native client sends the browser to sign in. The person signs in on the existing
 * login page (two-factor included) and then says yes to this one device, every time.
 */
final class NativeAuthorizeController
{
    /**
     * A device stays signed in for weeks, so it takes a sign-in of just now. It also keeps
     * the next person at a shared computer from connecting their Mac to this account.
     */
    private const FRESH_SECONDS = 600;

    public function __construct(
        private readonly NativeClient $client,
        private readonly NativeAuthCodes $codes,
        private readonly ExternalUserGate $external,
        private readonly CspFormActions $formActions,
    ) {}

    public function show(Request $request): Response
    {
        try {
            $asked = NativeAuthorizationRequest::fromQuery($request->query->all());
        } catch (ApiHttpException $e) {
            return $this->problem($e->getMessage());
        }
        $user = $request->query('prompt') === 'login' ? null : $this->freshUser($request);
        if ($user === null) {
            return $this->signIn($request);
        }
        if ($this->external->isExternal($user->username)) {
            return $this->problem('Invited guests cannot authorize an app. Sign in with an account of this workspace.', 403);
        }

        $this->formActions->allowRedirectTo(NativeClient::REDIRECT_URI);

        return $this->uncached(response()->view('native.authorize', [
            'app' => NativeClient::NAME,
            'username' => $user->username,
            'label' => $asked->label,
            'workspace' => $request->getHost(),
            'sealed' => $asked->seal($user->username, (int) $user->access_token_epoch),
            'otherAccount' => NativeClient::AUTHORIZE_PATH.'?'.http_build_query([...$request->query->all(), 'prompt' => 'login'], '', '&', PHP_QUERY_RFC3986),
        ]));
    }

    public function store(Request $request): Response
    {
        $origin = $request->headers->get('Origin');
        if ($origin !== null && $origin !== $request->getSchemeAndHttpHost()) {
            return $this->problem('This page was sent from another site.', 403);
        }
        $user = $this->freshUser($request);
        if ($user === null || $this->external->isExternal($user->username)) {
            return $this->problem('Your sign-in has expired. Start again in the app.', 401);
        }
        try {
            [$asked, $epoch] = NativeAuthorizationRequest::open($request->input('request'), $user->username);
        } catch (ApiHttpException $e) {
            return $this->problem($e->getMessage());
        }

        $answer = $request->input('decision') === 'allow'
            ? ['code' => $this->codes->issue($user->username, $epoch, $asked)]
            : ['error' => 'access_denied'];

        return $this->uncached(new RedirectResponse(NativeClient::REDIRECT_URI.'?'.http_build_query(
            [...$answer, 'state' => $asked->state, 'iss' => $this->client->issuer()],
            '',
            '&',
            PHP_QUERY_RFC3986,
        )));
    }

    /** Someone who signed in just now, and was not signed out everywhere since. */
    private function freshUser(Request $request): ?User
    {
        $user = Auth::guard('web')->user();
        $record = WebSignInRecord::read($request);
        if (! $user instanceof User || ! $user->isEnabled() || $record === null
            || WebSignInRecord::epoch($request) !== (int) $user->access_token_epoch
            || now()->getTimestamp() - $record['auth_time'] > self::FRESH_SECONDS) {
            return null;
        }

        return $user;
    }

    private function signIn(Request $request): Response
    {
        if (Auth::guard('web')->check()) {
            Auth::guard('web')->logout();
        }
        WebSignInRecord::clear($request);
        $query = $request->query->all();
        unset($query['prompt']);
        $request->session()->put(
            'url.intended',
            $request->getSchemeAndHttpHost().NativeClient::AUTHORIZE_PATH.'?'.http_build_query($query, '', '&', PHP_QUERY_RFC3986),
        );

        return $this->uncached(redirect()->route('login'));
    }

    private function problem(string $message, int $status = 400): Response
    {
        return $this->uncached(response()->view('native.problem', ['message' => $message], $status));
    }

    private function uncached(Response $response): Response
    {
        $response->headers->set('Cache-Control', 'no-store');
        // Keeps the query from other sites. `no-referrer` would make the form post `Origin: null`.
        $response->headers->set('Referrer-Policy', 'same-origin');

        return $response;
    }
}
