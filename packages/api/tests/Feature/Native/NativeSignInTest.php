<?php

declare(strict_types=1);

namespace Tests\Feature\Native;

use App\Exceptions\ApiHttpException;
use App\Models\ApiRefreshToken;
use App\Models\NativeAuthCode;
use App\Models\NativeDevice;
use App\Models\User;
use App\Services\Auth\RefreshCookie;
use App\Services\Auth\RefreshTokenRepository;
use App\Services\Auth\UserSessionRevoker;
use App\Services\Native\NativeAuthCodes;
use App\Services\Native\NativeClient;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Testing\TestResponse;
use Tests\Support\InteractsWithAccountSecurityJmap;
use Tests\Support\TwoFactorTestHelpers;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Sign-in of a native client, as the person and as someone who should not get in. Assistants
 * and workspace sign-in are off throughout: native sign-in does not depend on them.
 */
final class NativeSignInTest extends WgwDatabaseTestCase
{
    use InteractsWithAccountSecurityJmap;
    use TwoFactorTestHelpers;

    private const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

    /** The challenge of that verifier in RFC 7636, appendix B. */
    private const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTwoFactorWorld();
        Cache::flush();
    }

    protected function tearDown(): void
    {
        $this->tearDownTwoFactorWorld();
        parent::tearDown();
    }

    // ---- The way in --------------------------------------------------------

    public function test_a_person_signs_in_on_the_login_page_and_names_the_device(): void
    {
        $this->get($this->authorizeUrl())->assertRedirect('/oauth/session');
        // The login page picks its copy from this path; the query stays in the session.
        $login = (string) $this->get('/oauth/session')->headers->get('Location');
        $this->assertStringContainsString('/login?return='.rawurlencode(NativeClient::AUTHORIZE_PATH), $login);
        $this->assertStringNotContainsString('device_label', $login);
        $target = (string) $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret'])->assertOk()->json('redirect');
        $this->assertStringStartsWith(NativeClient::AUTHORIZE_PATH.'?', $target);

        $page = $this->get($target)->assertOk()->assertSee('Bob’s MacBook')->assertSee('bob');
        $this->assertStringContainsString('form-action', (string) $page->headers->get('Content-Security-Policy'));
        $this->assertStringContainsString('org.wegotworkspace.wegotdrive:', (string) $page->headers->get('Content-Security-Policy'));
        $this->assertStringContainsString('no-store', (string) $page->headers->get('Cache-Control'));

        $answer = $this->answer($this->decide($page, 'allow'));
        $this->assertSame('state-12345', $answer['state']);
        $issuer = $this->getJson('/api/v1/native/discovery')->json('signIn.issuer');
        $this->assertSame($issuer, $answer['iss']);

        $tokens = $this->exchange($answer['code'])->assertOk();
        $tokens->assertJsonPath('username', 'bob')->assertJsonPath('device.label', 'Bob’s MacBook')->assertJsonPath('token_type', 'Bearer');
        $tokens->assertCookieMissing(RefreshCookie::NAME);
        $this->assertStringContainsString('no-store', (string) $tokens->headers->get('Cache-Control'));
        $this->withBearer((string) $tokens->json('access_token'))->getJson('/api/v1/me')->assertOk()->assertJsonPath('username', 'bob');
    }

    public function test_two_factor_is_asked_on_the_same_page(): void
    {
        $secret = $this->turnOnMfa('bob')['secret'];
        $this->get($this->authorizeUrl());
        $this->get('/oauth/session');

        $step = $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret'])->assertOk()->assertJsonPath('status', 'mfa_required');
        // The password alone opens nothing.
        $this->get($this->authorizeUrl())->assertRedirect('/oauth/session');
        $target = (string) $this->postJson('/oauth/session', ['challenge' => $step->json('challenge'), 'code' => $this->code($secret)])
            ->assertOk()->json('redirect');

        $this->get($target)->assertOk()->assertSee('Authorize WeGotDrive?');
    }

    public function test_the_page_says_what_the_app_gets_and_on_which_device(): void
    {
        $this->page('bob')
            ->assertSee('<title>Authorize WeGotDrive', false)
            ->assertSee('Authorize WeGotDrive?')
            ->assertSeeInOrder(['Device', 'Bob’s MacBook', 'Workspace', 'Account', 'bob'])
            ->assertSee('access to your files')
            ->assertSee('until you sign it out')
            ->assertSeeInOrder(['Deny', 'Authorize'])
            ->assertDontSee('assistant');
    }

    public function test_the_page_wears_the_suite_consent_layout(): void
    {
        $this->page('bob')
            ->assertSee('class="consent-page', false)
            ->assertSee('consent-brand', false)
            ->assertSee('This app wants access to your files. When authorized, the device reads and changes your files until you sign it out.')
            ->assertDontSee('Did you start this yourself?')
            ->assertDontSee('class="consent-note"', false)
            ->assertSee('class="consent-link"', false)
            ->assertSee('Use another account')
            ->assertDontSee('mcp-', false);
    }

    public function test_the_error_page_wears_the_same_layout(): void
    {
        $this->signedIn('bob')->get($this->authorizeUrl(['state' => null]))
            ->assertStatus(400)
            ->assertSee('class="consent-page', false)
            ->assertSee('consent-brand', false)
            ->assertSee('role="alert"', false)
            ->assertSee('This app cannot be authorized')
            ->assertDontSee('mcp-', false);
    }

    public function test_a_wrong_password_keeps_the_app_on_the_login_page(): void
    {
        $this->get($this->authorizeUrl());
        $this->get('/oauth/session');

        $login = (string) $this->post('/oauth/session', ['username' => 'bob', 'password' => 'wrong'])->headers->get('Location');

        $this->assertStringContainsString('return='.rawurlencode(NativeClient::AUTHORIZE_PATH), $login);
        $this->assertStringContainsString('error=invalid', $login);
    }

    public function test_a_browser_can_send_its_origin_with_the_answer(): void
    {
        // Under `no-referrer` a browser posts the form with `Origin: null`, which the page refuses.
        $page = $this->page('bob');
        $this->assertSame('same-origin', $page->headers->get('Referrer-Policy'));

        $this->withHeader('Origin', 'null');
        $this->decide($page, 'allow')->assertForbidden();
        $this->assertSame(0, NativeAuthCode::query()->count());

        $this->withHeader('Origin', (string) config('app.url'));
        $this->assertArrayHasKey('code', $this->answer($this->decide($page, 'allow')));
    }

    public function test_discovery_names_the_endpoints(): void
    {
        $signIn = $this->getJson('/api/v1/native/discovery')->assertOk()->json('signIn');

        $this->assertStringEndsWith('/oauth/native/authorize', $signIn['authorizationEndpoint']);
        $this->assertStringEndsWith('/api/v1/native/tokens', $signIn['tokenEndpoint']);
        $this->assertStringEndsWith('/api/v1/native/tokens/revocations', $signIn['revocationEndpoint']);
        $this->assertSame(['wegotdrive', 'org.wegotworkspace.wegotdrive:/oauth/callback', 'S256'], [$signIn['clientId'], $signIn['redirectUri'], $signIn['codeChallengeMethod']]);
    }

    public function test_deny_sends_no_code(): void
    {
        $answer = $this->answer($this->decide($this->page('bob'), 'deny'));

        $this->assertSame('access_denied', $answer['error']);
        $this->assertArrayNotHasKey('code', $answer);
        $this->assertSame(0, NativeAuthCode::query()->count());
    }

    public function test_a_request_that_is_not_the_app_gets_a_page_and_no_redirect(): void
    {
        $bad = [
            ['client_id' => 'other'],
            ['client_id' => null],
            ['redirect_uri' => 'https://evil.example/callback'],
            ['redirect_uri' => NativeClient::REDIRECT_URI.'.evil'],
            ['redirect_uri' => [NativeClient::REDIRECT_URI]],
            ['response_type' => 'token'],
            ['code_challenge_method' => 'plain'],
            ['code_challenge' => null],
            ['code_challenge' => self::CHALLENGE.'='],
            ['state' => null],
            ['device_label' => null],
            ['device_label' => "  \u{202E}\u{200B} "],
        ];
        foreach ($bad as $change) {
            $response = $this->signedIn('bob')->get($this->authorizeUrl($change));
            $this->assertSame(400, $response->getStatusCode(), json_encode($change, JSON_THROW_ON_ERROR));
            $response->assertSee('This app cannot be authorized');
            $this->assertNull($response->headers->get('Location'), json_encode($change, JSON_THROW_ON_ERROR));
        }
    }

    public function test_a_label_cannot_hide_or_inject_anything(): void
    {
        $page = $this->page('bob', ['device_label' => "<b>Mac</b>\u{202E}\n evil ".str_repeat('x', 200)]);

        $page->assertDontSee('<b>Mac</b>', false)->assertSee('&lt;b&gt;Mac&lt;/b&gt; evil', false);
        $label = (string) $this->exchange($this->answer($this->decide($page, 'allow'))['code'])->json('device.label');
        $this->assertSame(80, mb_strlen($label));
    }

    // ---- The page ----------------------------------------------------------

    public function test_an_old_sign_in_is_asked_for_again(): void
    {
        $this->signedIn('bob', now()->getTimestamp() - 601)->get($this->authorizeUrl())->assertRedirect('/oauth/session');
        $this->assertGuest('web');
    }

    public function test_a_session_from_before_a_sign_out_everywhere_connects_nothing(): void
    {
        $page = $this->page('bob');
        app(UserSessionRevoker::class)->revokeAll('bob');
        Auth::forgetGuards();

        $this->decide($page, 'allow')->assertStatus(401);
        $this->get($this->authorizeUrl())->assertRedirect('/oauth/session');
    }

    public function test_another_site_or_another_person_cannot_press_allow(): void
    {
        $sealed = $this->sealed($this->page('bob'));

        $this->signedIn('bob')->withHeaders(['Origin' => 'https://evil.example'])
            ->post(NativeClient::AUTHORIZE_PATH, ['request' => $sealed, 'decision' => 'allow'])->assertStatus(403);
        $this->flushHeaders();
        $this->signedIn('carol')->post(NativeClient::AUTHORIZE_PATH, ['request' => $sealed, 'decision' => 'allow'])->assertStatus(400);
        $this->signedIn('bob')->post(NativeClient::AUTHORIZE_PATH, ['decision' => 'allow'])->assertStatus(400);
        $this->signedIn('bob')->post(NativeClient::AUTHORIZE_PATH, ['request' => 'made-up', 'decision' => 'allow'])->assertStatus(400);
        Carbon::setTestNow(Carbon::now()->addSeconds(599));
        $this->assertSame(0, NativeAuthCode::query()->count());
    }

    public function test_an_invited_guest_cannot_connect_a_device(): void
    {
        User::query()->where('username', 'bob')->update(['origin' => User::ORIGIN_GUEST]);

        $this->signedIn('bob')->get($this->authorizeUrl())->assertStatus(403);
    }

    public function test_the_web_sign_in_stays_closed_to_everyone_else(): void
    {
        $this->get('/oauth/session')->assertStatus(403);
        $this->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret'])->assertStatus(403);
        $this->assertGuest('web');
    }

    // ---- The code ----------------------------------------------------------

    public function test_a_code_is_useless_without_the_secret_of_the_app(): void
    {
        $code = $this->codeFor('bob');

        foreach ([
            ['code_verifier' => str_repeat('a', 43)],
            ['code_verifier' => self::CHALLENGE],
            ['client_id' => 'other'],
            ['redirect_uri' => 'https://evil.example/callback'],
        ] as $change) {
            $this->exchange($code, $change)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        }
        $this->exchange('made-up')->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->exchange($code, ['code_verifier' => null])->assertStatus(400)->assertJsonPath('code', 'invalid_request');
        // A wrong guess does not spend the code of the real app.
        $this->exchange($code)->assertOk();
    }

    public function test_a_code_lives_for_a_minute(): void
    {
        $code = $this->codeFor('bob');
        Carbon::setTestNow(Carbon::now()->addSeconds(61));

        $this->exchange($code)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
    }

    public function test_a_code_used_twice_signs_the_device_out(): void
    {
        $code = $this->codeFor('bob');
        $tokens = $this->exchange($code)->assertOk()->json();

        $this->exchange($code)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');

        $this->withBearer($tokens['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
        $this->refresh($tokens['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
    }

    public function test_a_code_used_again_before_the_first_device_has_its_token_signs_it_out(): void
    {
        $code = $this->codeFor('bob');
        NativeDevice::creating(function () use ($code): void {
            try {
                app(NativeAuthCodes::class)->redeem($code, NativeClient::ID, NativeClient::REDIRECT_URI, self::VERIFIER, 'REPLAYDEVICE');
            } catch (ApiHttpException) {
            }
        });

        $this->exchange($code)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');

        $this->assertSame(0, ApiRefreshToken::query()->where('revoked', 0)->where('username', 'bob')->count());
    }

    public function test_a_password_change_kills_a_code_on_its_way(): void
    {
        $code = $this->codeFor('bob');
        app(UserSessionRevoker::class)->revokeAll('bob');
        $this->exchange($code)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');

        // Also when the code itself survived the race with that change.
        $late = $this->codeFor('carol');
        User::query()->where('username', 'carol')->increment('access_token_epoch');
        $this->exchange($late)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->assertSame(0, ApiRefreshToken::query()->where('username', 'carol')->where('revoked', 0)->count());
    }

    public function test_a_disabled_account_gets_no_tokens(): void
    {
        $code = $this->codeFor('bob');
        $tokens = $this->exchange($this->codeFor('bob'))->json();
        User::query()->where('username', 'bob')->update(['enabled' => 0]);

        $this->exchange($code)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->refresh($tokens['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
    }

    public function test_the_database_holds_neither_code_nor_token(): void
    {
        $code = $this->codeFor('bob');
        $tokens = $this->exchange($code)->json();

        $stored = json_encode([NativeAuthCode::query()->get(), NativeDevice::query()->get(), ApiRefreshToken::query()->get()], JSON_THROW_ON_ERROR);
        $this->assertStringNotContainsString($code, $stored);
        $this->assertStringNotContainsString($tokens['refresh_token'], $stored);
    }

    // ---- The refresh token -------------------------------------------------

    public function test_refresh_rotates_and_survives_a_lost_answer(): void
    {
        $first = $this->device('bob');
        $second = $this->refresh($first['refresh_token'])->assertOk()->assertJsonPath('device', $first['device'])->json();

        $this->assertNotSame($first['refresh_token'], $second['refresh_token']);
        // The answer got lost on the way: asking again gives the same one.
        $this->assertSame($second['refresh_token'], $this->refresh($first['refresh_token'])->assertOk()->json('refresh_token'));
        $this->withBearer($second['access_token'])->getJson('/api/v1/me')->assertOk();
    }

    public function test_a_stolen_old_token_signs_the_device_out(): void
    {
        $first = $this->device('bob');
        $second = $this->refresh($first['refresh_token'])->json();
        ApiRefreshToken::query()->whereNotNull('rotated_at')->update(['rotated_at' => time() - RefreshTokenRepository::ROTATION_GRACE_SECONDS - 1]);

        $this->refresh($first['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_grant');

        $this->refresh($second['refresh_token'])->assertStatus(400);
        $this->withBearer($second['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
    }

    public function test_an_expired_or_made_up_token_is_refused(): void
    {
        $tokens = $this->device('bob');
        ApiRefreshToken::query()->update(['expires_at' => time() - 1]);

        $this->refresh($tokens['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->refresh(str_repeat('a', 64))->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->postJson('/api/v1/native/tokens', ['grant_type' => 'refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_request');
        $this->postJson('/api/v1/native/tokens', ['grant_type' => 'password', 'username' => 'bob', 'password' => 'secret'])
            ->assertStatus(400)->assertJsonPath('code', 'unsupported_grant_type');
        $this->postJson('/api/v1/native/tokens?grant_type=refresh_token&refresh_token='.$tokens['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_request');
    }

    public function test_a_device_never_holds_the_admin_role(): void
    {
        $tokens = $this->device('alice');
        $refreshed = $this->refresh($tokens['refresh_token'])->json();

        foreach ([$tokens, $refreshed] as $pair) {
            $this->withBearer($pair['access_token'])->getJson('/api/v1/me')->assertOk()->assertJsonPath('role', 'user');
            $this->withBearer($pair['access_token'])->getJson('/api/v1/admin/state')->assertForbidden();
        }
    }

    // ---- The web apps ------------------------------------------------------

    public function test_the_browser_flow_is_what_it_was(): void
    {
        $signIn = $this->signInWithPassword('bob')->assertOk();
        $cookie = $this->refreshCookieValue($signIn);
        $this->assertSame(['status', 'access_token', 'token_type', 'expires_in', 'refreshExpiresIn', 'refresh_expires_in', 'role', 'username'], array_keys($signIn->json()));
        $this->assertStringNotContainsString($cookie, (string) $signIn->getContent());

        $refreshed = $this->cookieRefresh($cookie)->assertOk();
        $this->assertStringNotContainsString($this->refreshCookieValue($refreshed), (string) $refreshed->getContent());
        $this->assertArrayNotHasKey('refresh_token', $refreshed->json());
        // A copy in the body is still ignored.
        $this->defaultCookies = $this->unencryptedCookies = [];
        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $this->refreshCookieValue($refreshed)])->assertUnauthorized();
    }

    public function test_the_two_kinds_of_token_do_not_mix(): void
    {
        $cookie = $this->refreshCookieValue($this->signInWithPassword('bob')->assertOk());
        $device = $this->device('bob');

        // A script that got hold of the cookie's token cannot trade it for one it can read.
        $this->refresh($cookie)->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->cookieRefresh($device['refresh_token'])->assertUnauthorized();
        $this->withUnencryptedCookie(RefreshCookie::NAME, $device['refresh_token'])->withCredentials()->postJson('/api/v1/auth/fork')->assertUnauthorized();

        // Trying it broke neither.
        $this->cookieRefresh($cookie)->assertOk();
        $this->refresh($device['refresh_token'])->assertOk();
    }

    // ---- The list in Settings ----------------------------------------------

    public function test_a_person_sees_their_devices_and_signs_one_out_at_once(): void
    {
        $mac = $this->device('bob');
        $other = $this->device('bob', 'Studio');
        $this->device('carol', 'Carol’s Mac');

        $list = $this->securityList($mac['access_token'], 'Device');
        $this->assertEqualsCanonicalizing(['Bob’s MacBook', 'Studio'], array_column($list, 'label'));
        $this->assertSame([$mac['device']['id']], array_column(array_filter($list, static fn (array $d): bool => $d['current']), 'id'));
        $before = $this->securityCall($mac['access_token'], 'Device/get', ['accountId' => 'bob', 'ids' => null])['state'];

        $set = $this->securitySet($mac['access_token'], 'Device', ['destroy' => [$other['device']['id']]]);
        $this->assertSame([$other['device']['id']], $set['destroyed']);
        $this->assertNotSame($set['oldState'], $set['newState']);

        // The very next request with that device's tokens is refused.
        $this->withBearer($other['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
        $this->refresh($other['refresh_token'])->assertStatus(400)->assertJsonPath('code', 'invalid_grant');
        $this->cookieRefresh($other['refresh_token'])->assertUnauthorized();
        $this->assertCount(1, $this->securityList($mac['access_token'], 'Device'));
        $changes = $this->securityCall($mac['access_token'], 'Device/changes', ['accountId' => 'bob', 'sinceState' => $before]);
        $this->assertSame([$other['device']['id']], $changes['destroyed']);
        $this->assertSame([], $changes['updated']);
    }

    public function test_the_device_of_someone_else_looks_like_no_device(): void
    {
        $bob = $this->device('bob');
        $carol = $this->device('carol');
        $unknown = str_repeat('0', 26);

        $set = $this->securitySet($bob['access_token'], 'Device', ['destroy' => [$carol['device']['id'], $unknown]]);
        $this->assertSame([], $set['destroyed']);
        $this->assertSame('notFound', $set['notDestroyed'][$carol['device']['id']]['type']);
        $this->assertSame('notFound', $set['notDestroyed'][$unknown]['type']);
        $got = $this->securityCall($bob['access_token'], 'Device/get', ['accountId' => 'bob', 'ids' => [$carol['device']['id']]]);
        $this->assertSame([$carol['device']['id']], $got['notFound']);
        $this->assertSame('accountNotFound', $this->securityCallError($bob['access_token'], 'Device/set', ['accountId' => 'carol', 'destroy' => [$carol['device']['id']]]));
        $this->withBearer($carol['access_token'])->getJson('/api/v1/me')->assertOk();
    }

    public function test_a_sign_out_everywhere_empties_the_list_and_moves_the_state(): void
    {
        $mac = $this->device('bob');
        $browser = $this->issueBearerTokenFor('bob');
        $before = $this->securityCall($browser, 'Device/get', ['accountId' => 'bob', 'ids' => null]);
        $this->assertSame([$mac['device']['id']], array_column($before['list'], 'id'));
        $this->assertFalse($before['list'][0]['current']);

        app(UserSessionRevoker::class)->revokeAll('bob');

        $this->withBearer($mac['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
        $browser = $this->issueBearerTokenFor('bob');
        $changes = $this->securityCall($browser, 'Device/changes', ['accountId' => 'bob', 'sinceState' => $before['state']]);
        $this->assertSame([$mac['device']['id']], $changes['destroyed']);
    }

    public function test_the_app_signs_itself_out_and_a_sign_out_everywhere_ends_all(): void
    {
        $mac = $this->device('bob');
        $other = $this->device('bob');
        $this->postJson('/api/v1/native/tokens/revocations', ['refresh_token' => $mac['refresh_token']])->assertNoContent();
        $this->postJson('/api/v1/native/tokens/revocations', ['refresh_token' => 'unknown'])->assertNoContent();
        $this->withBearer($mac['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
        $this->withBearer($other['access_token'])->getJson('/api/v1/me')->assertOk();

        app(UserSessionRevoker::class)->revokeAll('bob');

        $this->withBearer($other['access_token'])->getJson('/api/v1/me')->assertUnauthorized();
        $this->refresh($other['refresh_token'])->assertStatus(400);
    }

    public function test_guessing_is_counted_per_address(): void
    {
        for ($i = 0; $i < 120; $i++) {
            $this->refresh('guess-'.$i)->assertStatus(400);
        }

        $this->refresh('guess')->assertStatus(429);
    }

    // ---- Helpers -----------------------------------------------------------

    /** @param  array<string, mixed>  $change */
    private function authorizeUrl(array $change = []): string
    {
        return NativeClient::AUTHORIZE_PATH.'?'.http_build_query(array_filter([...[
            'response_type' => 'code',
            'client_id' => NativeClient::ID,
            'redirect_uri' => NativeClient::REDIRECT_URI,
            'code_challenge' => self::CHALLENGE,
            'code_challenge_method' => 'S256',
            'state' => 'state-12345',
            'device_label' => 'Bob’s MacBook',
        ], ...$change], static fn (mixed $value): bool => $value !== null));
    }

    private function signedIn(string $username, ?int $at = null): static
    {
        $user = User::query()->where('username', $username)->firstOrFail();

        return $this->actingAs($user, 'web')->withSession([
            'wgw_auth_time' => $at ?? now()->getTimestamp(),
            'wgw_auth_amr' => ['pwd'],
            'wgw_auth_epoch' => (int) $user->access_token_epoch,
        ]);
    }

    /** @param  array<string, mixed>  $change */
    private function page(string $username, array $change = []): TestResponse
    {
        return $this->signedIn($username)->get($this->authorizeUrl($change))->assertOk();
    }

    private function sealed(TestResponse $page): string
    {
        $this->assertSame(1, preg_match('/name="request" value="([^"]+)"/', (string) $page->getContent(), $found));

        return $found[1];
    }

    private function decide(TestResponse $page, string $decision): TestResponse
    {
        return $this->post(NativeClient::AUTHORIZE_PATH, ['request' => $this->sealed($page), 'decision' => $decision]);
    }

    /** @return array<string, string> */
    private function answer(TestResponse $response): array
    {
        $location = (string) $response->assertStatus(302)->headers->get('Location');
        $this->assertStringStartsWith(NativeClient::REDIRECT_URI.'?', $location);
        parse_str(substr($location, strlen(NativeClient::REDIRECT_URI) + 1), $answer);

        return array_map('strval', $answer);
    }

    private function codeFor(string $username, string $label = 'Bob’s MacBook'): string
    {
        return $this->answer($this->decide($this->page($username, ['device_label' => $label]), 'allow'))['code'];
    }

    /** @param  array<string, mixed>  $change */
    private function exchange(string $code, array $change = []): TestResponse
    {
        return $this->postJson('/api/v1/native/tokens', array_filter([...[
            'grant_type' => 'authorization_code',
            'client_id' => NativeClient::ID,
            'redirect_uri' => NativeClient::REDIRECT_URI,
            'code' => $code,
            'code_verifier' => self::VERIFIER,
        ], ...$change], static fn (mixed $value): bool => $value !== null));
    }

    /** @return array{access_token: string, refresh_token: string, device: array{id: string, label: string}} */
    private function device(string $username, string $label = 'Bob’s MacBook'): array
    {
        return $this->exchange($this->codeFor($username, $label))->assertOk()->json();
    }

    private function refresh(string $token): TestResponse
    {
        return $this->postJson('/api/v1/native/tokens', ['grant_type' => 'refresh_token', 'refresh_token' => $token]);
    }

    private function cookieRefresh(string $token): TestResponse
    {
        return $this->postRefresh($token);
    }
}
