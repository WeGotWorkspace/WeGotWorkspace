<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * `FileShare` (#3223) rings when a share the user owns, or a share granted to them, changes
 * or comes and goes: a share created, edited or revoked, a grant or invitation added,
 * changed, resent or removed, an expiry passed, a Team change that hides or shows a grant.
 * The state is the one FileShare/get and FileShare/changes answer ({@see FileShareState}),
 * read from the same selection as the pull, O(the user's shares and grants).
 */
final class FileSharesPushSource extends AbstractPushSource
{
    public function __construct(private readonly FileShareState $state) {}

    public function name(): string
    {
        return 'fileshares';
    }

    public function types(): array
    {
        return ['FileShare'];
    }

    public function capability(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->state->current($context->username)->state);
    }

    public function stateSource(): string
    {
        return 'a version per owned and per granted share (share, grants, invitations), hashed';
    }

    public function note(): string
    {
        return 'share dialogs and the shared-with-me list read again (#3223)';
    }
}
