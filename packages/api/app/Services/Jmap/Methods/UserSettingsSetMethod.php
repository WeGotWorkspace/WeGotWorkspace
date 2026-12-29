<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Settings\UserProfileUpdate;
use App\Services\Settings\UserSettingsReader;

/**
 * UserSettings/set (urn:wgw:jmap:settings, #3221): updates the caller's own `singleton`.
 *
 * Writable: `displayName` and `email`, plus the write-only `password` and `currentPassword`
 * (never returned by /get). A new email or password needs `currentPassword`, on the web
 * sign-in rate limit; a new password signs out every session. Create and destroy are refused
 * with the `singleton` SetError (RFC 8621 §8). Failures keep the REST error code in `code`,
 * so a client can tell a wrong current password (`current_password_invalid`) from a refusal;
 * past the rate limit the SetError is `rateLimit` with `retryAfter` in seconds.
 */
final class UserSettingsSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly UserSettingsReader $settings,
        private readonly UserProfileUpdate $profile,
    ) {}

    public static function name(): string
    {
        return 'UserSettings/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::SETTINGS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = $this->settings->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = self::singletonError();
        }
        $notDestroyed = [];
        foreach ($destroy as $id) {
            $notDestroyed[(string) (is_scalar($id) ? $id : '')] = self::singletonError();
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            if ($id !== UserSettingsReader::SINGLETON_ID) {
                $notUpdated[$id] = ['type' => 'notFound'];

                continue;
            }
            if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
                $notUpdated[$id] = ['type' => 'invalidPatch', 'description' => 'The update must be a PatchObject.'];

                continue;
            }
            try {
                $this->profile->apply($username, $patch, (string) (request()->ip() ?? ''));
                $updated[$id] = null;
            } catch (ApiHttpException $e) {
                $notUpdated[$id] = self::setError($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $updated === [] ? $oldState : $this->settings->state($username),
            'created' => (object) [],
            'updated' => (object) $updated,
            'destroyed' => [],
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function singletonError(): array
    {
        return ['type' => 'singleton', 'description' => 'UserSettings has one object, `singleton`; it can only be updated.'];
    }

    /**
     * @return array<string, mixed>
     */
    private static function setError(ApiHttpException $e): array
    {
        $code = $e->errorCode() ?? 'bad_request';
        if ($e->getStatusCode() === 429) {
            return [
                'type' => 'rateLimit',
                'description' => $e->getMessage(),
                'code' => $code,
                'retryAfter' => (int) ($e->getHeaders()['Retry-After'] ?? 60),
            ];
        }
        if ($e->getStatusCode() === 403) {
            return ['type' => 'forbidden', 'description' => $e->getMessage(), 'code' => $code];
        }
        if ($e->getStatusCode() >= 500) {
            return ['type' => 'serverFail', 'description' => $e->getMessage()];
        }

        return [
            'type' => 'invalidProperties',
            'description' => $e->getMessage(),
            'code' => $code,
            'properties' => $e->invalidProperties(),
        ];
    }
}
