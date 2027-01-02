<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `Foo/set` of an account-security type (#3229). Destroy revokes, at once:
 * the next request with that credential is refused. Update is not offered
 * (the records are created and revoked, never edited); create only where the
 * type overrides {@see create()}.
 *
 * Only the caller's own records can be destroyed; someone else's id is
 * notFound, the same answer as an unknown one, so ids cannot be probed.
 */
abstract class AccountSecuritySetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly AccountSecurityType $type,
        private readonly AccountSecurityStates $states,
    ) {}

    public static function capability(): string
    {
        return JmapCapabilities::ACCOUNT_SECURITY;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    /**
     * Revokes one of the caller's records. False when the caller has no such record.
     */
    abstract protected function destroy(string $username, string $id): bool;

    /**
     * Creates one record from a create object and returns its created
     * properties (with `id`). Throw ApiHttpException for a refusal.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>|null null when this type cannot be created
     */
    protected function create(string $username, array $object): ?array
    {
        return null;
    }

    /**
     * The SetError of a refused create; types map their own codes here.
     *
     * @return array<string, mixed>
     */
    protected function createError(ApiHttpException $e): array
    {
        return JmapSetErrors::fromApiException($e);
    }

    public function handle(string $username, array $args): array
    {
        $oldState = $this->states->handOut($this->type, $username, $this->type->records($username, false));
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        foreach ($destroy as $id) {
            if (! is_string($id) || $id === '') {
                throw new JmapMethodException('invalidArguments', 'destroy is a list of ids.');
            }
        }

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $object) {
            $creationId = (string) $creationId;
            if (! is_array($object) || ($object !== [] && array_is_list($object))) {
                $notCreated[$creationId] = ['type' => 'invalidProperties', 'description' => 'A create must be an object.', 'properties' => []];

                continue;
            }
            try {
                $record = $this->create($username, $object);
            } catch (ApiHttpException $e) {
                $notCreated[$creationId] = $this->createError($e);

                continue;
            }
            if ($record === null) {
                $notCreated[$creationId] = ['type' => 'forbidden', 'description' => $this->type->name().' cannot be created here.'];

                continue;
            }
            $created[$creationId] = $record;
        }

        $notUpdated = [];
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'forbidden', 'description' => $this->type->name().' cannot be changed; revoke it instead.'];
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if ($this->destroy($username, $id)) {
                $destroyed[] = $id;
            } else {
                $notDestroyed[$id] = ['type' => 'notFound', 'description' => $this->type->name().' not found.'];
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->states->handOut($this->type, $username, $this->type->records($username, false)),
            'created' => (object) $created,
            'updated' => (object) [],
            'destroyed' => $destroyed,
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }
}
