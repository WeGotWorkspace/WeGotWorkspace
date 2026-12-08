<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Contacts\AddressBookRepository;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class ContactsPushSource extends AbstractPushSource
{
    public function __construct(private readonly AddressBookRepository $books) {}

    public function name(): string
    {
        return 'contacts';
    }

    public function types(): array
    {
        return ['ContactCard', 'AddressBook'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CONTACTS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(JmapAccountStateCodec::compose($this->books->syncTokens($context->username)));
    }

    public function stateSource(): string
    {
        return 'address book listings + synctokens';
    }

    public function note(): string
    {
        return 'existing';
    }
}
