<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Mail\Signatures\MailSignatureStore;

final class MailSignaturesPushSource extends AbstractPushSource
{
    public function __construct(private readonly MailSignatureStore $signatures) {}

    public function name(): string
    {
        return 'mail-signatures';
    }

    public function types(): array
    {
        return ['MailSignature'];
    }

    public function capability(): string
    {
        return JmapCapabilities::MAIL_SIGNATURES;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->signatures->state($context->username));
    }

    public function stateSource(): string
    {
        return 'the user\'s own `MailSignature` state: each signature\'s version and the mailboxes it is for, the same read as `MailSignature/get`';
    }

    public function note(): string
    {
        return 'WGW type for the caller\'s mail signatures (#401); the client reads `MailSignature/changes`. A save on another device, a mailbox connected again or a Team left moves it.';
    }
}
