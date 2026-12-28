<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Auth\AppPasswordScope;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\CurrentPasswordCheck;
use App\Services\Auth\Mfa\CurrentCodeCheck;
use App\Services\Auth\Mfa\UserMfaService;
use App\Services\Jmap\AccountSecurity\AccountSecuritySetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AppPasswordType;

/**
 * AppPassword/set (#2271, #3229).
 *
 * Create takes `name`, an optional `scope` ({apps, owner}) and the proof the
 * old REST create asked for: with two-factor on a current `code`, else the
 * `currentPassword`. Both are checked on the web sign-in rate limit and are
 * never stored or returned. The `created` answer carries `password`, the
 * secret: that is the only time it is readable. `AppPassword/get` never has it.
 *
 * Destroy revokes at once: the next DAV or Meet sign-in with it is refused.
 */
final class AppPasswordSetMethod extends AccountSecuritySetMethod
{
    private const CREATE_PROPERTIES = ['name', 'scope', 'currentPassword', 'code'];

    private const NAME_MAX = 60;

    public function __construct(
        AppPasswordType $type,
        AccountSecurityStates $states,
        private readonly AppPasswordService $appPasswords,
        private readonly CurrentPasswordCheck $currentPassword,
        private readonly UserMfaService $mfa,
        private readonly CurrentCodeCheck $currentCode,
    ) {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'AppPassword/set';
    }

    protected function create(string $username, array $object): array
    {
        $unknown = array_values(array_diff(array_map(strval(...), array_keys($object)), self::CREATE_PROPERTIES));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Only name, scope, currentPassword and code can be set.', 'bad_request', $unknown);
        }
        $name = is_string($object['name'] ?? null) ? trim($object['name']) : '';
        if ($name === '' || mb_strlen($name) > self::NAME_MAX) {
            throw new ApiHttpException(400, 'The name is required, at most 60 characters.', 'bad_request', ['name']);
        }
        $scope = $this->scope($object['scope'] ?? null);
        $this->assertProof($username, $object);

        $made = $this->appPasswords->create($username, $name, $scope);

        return ['id' => (string) $made['appPassword']['id']] + $made['appPassword'] + ['password' => $made['password']];
    }

    protected function destroy(string $username, string $id): bool
    {
        if (preg_match('/^[1-9][0-9]{0,18}$/', $id) !== 1) {
            return false;
        }
        try {
            $this->appPasswords->revoke($username, (int) $id);
        } catch (ApiHttpException) {
            return false;
        }

        return true;
    }

    /**
     * The REST error codes become SetErrors; `code` keeps the API code so a
     * client tells a wrong password from a wrong two-factor code.
     */
    protected function createError(ApiHttpException $e): array
    {
        $code = (string) $e->errorCode();
        $error = match ($code) {
            'bad_request', 'mfa_code_required', 'app_password_scope_invalid' => [
                'type' => 'invalidProperties',
                'properties' => $e->invalidProperties() !== [] ? $e->invalidProperties() : ['code'],
            ],
            'current_password_invalid', 'mfa_code_invalid', 'forbidden' => ['type' => 'forbidden'],
            'app_password_limit' => ['type' => 'overQuota'],
            'throttled' => ['type' => 'rateLimit', 'retryAfter' => $this->retryAfter($e)],
            default => ['type' => 'serverFail'],
        };

        return $error + ['description' => $e->getMessage(), 'code' => $code];
    }

    /**
     * With two-factor on a current authenticator code, never the account password (#2273).
     *
     * @param  array<string, mixed>  $object
     */
    private function assertProof(string $username, array $object): void
    {
        $ip = (string) (request()->ip() ?? '');
        if ($this->mfa->isEnabled($username)) {
            $code = is_string($object['code'] ?? null) ? trim($object['code']) : '';
            if ($code === '' || strlen($code) > 32) {
                throw new ApiHttpException(422, 'Enter the code from your authenticator app.', 'mfa_code_required', ['code']);
            }
            $this->currentCode->assert($username, $code, $ip);

            return;
        }
        $password = is_string($object['currentPassword'] ?? null) ? $object['currentPassword'] : '';
        if ($password === '' || strlen($password) > 4096) {
            throw new ApiHttpException(400, 'The current password field is required.', 'bad_request', ['currentPassword']);
        }
        $this->currentPassword->assert($username, $password, $ip);
    }

    /** Null or left out: everything. Otherwise `apps` (null or at least one known app) and `owner`. */
    private function scope(mixed $scope): AppPasswordScope
    {
        if ($scope === null) {
            return AppPasswordScope::all();
        }
        if (! is_array($scope) || ($scope !== [] && array_is_list($scope))
            || array_diff(array_keys($scope), ['apps', 'owner']) !== []) {
            throw new ApiHttpException(400, 'The scope is an object with apps and owner.', 'bad_request', ['scope']);
        }
        $apps = $scope['apps'] ?? null;
        if ($apps !== null) {
            if (! is_array($apps) || ! array_is_list($apps) || $apps === []
                || count($apps) !== count(array_unique(array_filter($apps, is_string(...))))
                || array_diff($apps, AppPasswordScope::APPS) !== []) {
                throw new ApiHttpException(400, 'The apps are at least one known app, each once.', 'bad_request', ['scope']);
            }
        }
        $owner = $scope['owner'] ?? null;
        if ($owner !== null && (! is_string($owner) || $owner === '' || strlen($owner) > 200)) {
            throw new ApiHttpException(400, 'The owner is personal or a Team.', 'bad_request', ['scope']);
        }

        return new AppPasswordScope($apps === null ? null : array_values($apps), $owner);
    }

    private function retryAfter(ApiHttpException $e): int
    {
        $headers = $e->apiErrorHeaders();

        return max(1, (int) ($headers['Retry-After'] ?? 1));
    }
}
