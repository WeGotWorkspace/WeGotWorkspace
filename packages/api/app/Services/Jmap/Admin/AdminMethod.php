<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * A method of an admin type (Epic #3216): urn:wgw:jmap:admin, on the caller's own account,
 * for an organization admin only ({@see AdminAccess}).
 */
abstract class AdminMethod implements JmapMethodInterface
{
    public function __construct(
        protected readonly AdminType $type,
        protected readonly AdminStates $states,
        private readonly AdminAccess $access,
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
        $this->access->assertAdmin($username);

        return $this->answer($username, $args);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    abstract protected function answer(string $username, array $args): array;
}
