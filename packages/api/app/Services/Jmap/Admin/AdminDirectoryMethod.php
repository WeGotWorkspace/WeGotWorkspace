<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * A method of an admin type (#3230). The capability already keeps non-admins out
 * ({@see AdminJmapGate}: `using` refuses it); every call checks the role again, so a method
 * can never answer someone who is not an admin.
 */
abstract class AdminDirectoryMethod implements JmapMethodInterface
{
    public function __construct(
        protected readonly AdminDirectoryType $type,
        protected readonly AdminDirectoryStates $states,
        private readonly AdminJmapGate $gate,
    ) {}

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        if (! $this->gate->allows($username)) {
            throw new JmapMethodException('forbidden', 'Only an administrator can use this method.');
        }

        return $this->handleAsAdmin($username, $args);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    abstract protected function handleAsAdmin(string $username, array $args): array;

    /**
     * A record as it goes on the wire: an empty id set is `{}`, never `[]`.
     *
     * @param  array<string, mixed>  $record
     * @return array<string, mixed>
     */
    protected function wire(array $record): array
    {
        foreach ($this->type->idSetProperties() as $property) {
            if (array_key_exists($property, $record)) {
                $record[$property] = (object) $record[$property];
            }
        }

        return $record;
    }
}
