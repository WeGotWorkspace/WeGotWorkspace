<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AccountSecurityType;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * A type of the account-security capability (#3229). The state is the one
 * `Foo/get` answers: a digest of the user's own records without their usage
 * properties, from the same code as the pull. O(the user's records), at most
 * 50 app passwords; nothing is stored by this read.
 */
abstract class AccountSecurityPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly AccountSecurityType $type,
        private readonly AccountSecurityStates $states,
    ) {}

    /** Each subclass names its one type literally (the client registry parity scan reads it). */
    abstract public function types(): array;

    public function capability(): ?string
    {
        return JmapCapabilities::ACCOUNT_SECURITY;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->states->stateOf($this->type, $this->type->records($context->username, false)));
    }
}
