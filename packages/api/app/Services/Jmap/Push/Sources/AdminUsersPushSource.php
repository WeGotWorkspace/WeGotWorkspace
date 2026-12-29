<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminUserType;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * `AdminUser` (#3230): the state AdminUser/get hands out, a digest of every record. Only an
 * admin's Session has the admin capability, so nobody else is served the type.
 */
final class AdminUsersPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly AdminUserType $type,
        private readonly AdminDirectoryStates $states,
    ) {}

    public function name(): string
    {
        return 'adminusers';
    }

    public function types(): array
    {
        return ['AdminUser'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->states->stateOf($this->type->records()));
    }

    public function stateSource(): string
    {
        return 'a digest of every AdminUser record (admins only)';
    }

    public function note(): string
    {
        return 'WGW type on urn:wgw:jmap:admin (#3230); the admin page reads AdminUser/query + get again';
    }
}
