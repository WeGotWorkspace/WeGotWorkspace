<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `{Type}/set` of an admin singleton: only an update of `singleton`. Create and destroy get
 * the SetError `singleton` (RFC 8621 §8). A property outside {@see writable()} is
 * `invalidProperties`; a refusal of the service keeps its code ({@see AdminSetErrors}).
 */
abstract class AdminSingletonSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminSingletonSource $source,
    ) {}

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    /**
     * The properties an update may name.
     *
     * @return list<string>
     */
    abstract protected function writable(): array;

    /**
     * Applies a checked patch; throws ApiHttpException to refuse it.
     *
     * @param  array<string, mixed>  $patch
     */
    abstract protected function apply(string $username, array $patch): void;

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $oldState = AdminStates::ofSingleton($this->source);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $type = $this->source->type();

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = AdminSetErrors::singleton($type);
        }
        $notDestroyed = [];
        foreach ($destroy as $id) {
            $notDestroyed[is_scalar($id) ? (string) $id : ''] = AdminSetErrors::singleton($type);
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            if ($id !== AdminSingletonSource::SINGLETON_ID) {
                $notUpdated[$id] = AdminSetErrors::notFound();

                continue;
            }
            if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
                $notUpdated[$id] = ['type' => 'invalidPatch', 'description' => 'The update must be a PatchObject.'];

                continue;
            }
            $unknown = array_values(array_diff(array_map(strval(...), array_keys($patch)), $this->writable()));
            if ($unknown !== []) {
                $notUpdated[$id] = AdminSetErrors::unknownProperties($unknown);

                continue;
            }
            try {
                $this->apply($username, $patch);
                $updated[$id] = null;
            } catch (ApiHttpException $e) {
                $notUpdated[$id] = AdminSetErrors::fromApi($e);
            } catch (\InvalidArgumentException $e) {
                $notUpdated[$id] = AdminSetErrors::invalid($e->getMessage());
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $updated === [] ? $oldState : AdminStates::ofSingleton($this->source),
            'created' => (object) [],
            'updated' => (object) $updated,
            'destroyed' => [],
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }
}
