<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Notes\NotebookRepository;

final class NotesPushSource extends AbstractPushSource
{
    public function __construct(private readonly NotebookRepository $notebooks) {}

    public function name(): string
    {
        return 'notes';
    }

    public function types(): array
    {
        return ['Note', 'Notebook'];
    }

    public function capability(): string
    {
        return JmapCapabilities::NOTES;
    }

    public function calDavKind(): CollectionKind
    {
        return CollectionKind::Notebook;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(JmapAccountStateCodec::compose(
            $this->notebooks->syncTokensFor($context->instances(CollectionKind::Notebook)),
        ));
    }

    public function stateSource(): string
    {
        return 'notebook instances + synctokens';
    }

    public function note(): string
    {
        return 'existing JMAP types';
    }
}
