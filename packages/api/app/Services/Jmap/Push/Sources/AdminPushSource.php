<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminStates;
use App\Services\Jmap\Admin\AdminType;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * One admin type (Epic #3216): its state is the digest the type's `/get` hands out, read
 * without keeping it. Served only where the Session has urn:wgw:jmap:admin, so only to an
 * organization admin; every admin gets the same state. Each source spells its type out in
 * `types()`, so tools/live-source-callers.test.mjs sees it.
 */
abstract class AdminPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly AdminType $type,
        private readonly AdminStates $states,
    ) {}

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->states->stateOf($this->type->records()));
    }
}
