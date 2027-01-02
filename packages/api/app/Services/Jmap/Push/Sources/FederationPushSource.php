<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminDirectoryType;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * One federation admin type (#3232): its state is the digest the type's `/get` hands out, read
 * without keeping it. Served only where the Session has urn:wgw:jmap:admin, so only to an
 * organization admin; every admin gets the same state. Each source spells its type out in
 * `types()`, so tools/live-source-callers.test.mjs sees it.
 */
abstract class FederationPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly AdminDirectoryType $type,
        private readonly AdminDirectoryStates $states,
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
