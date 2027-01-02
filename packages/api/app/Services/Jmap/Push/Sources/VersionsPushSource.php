<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\VersionMarkers;

/**
 * `FileVersion` (#3225): any version write (a save that opens or moves the
 * head, a seal, a name, a restore, an offline checkpoint, thinning) bumps a
 * version marker per Drive root of the file. The state is the one every
 * FileVersion method returns ({@see FileVersionJmap::stateFrom()}), from the
 * roots the FileNode source already read.
 */
final class VersionsPushSource extends AbstractPushSource
{
    public function __construct(private readonly VersionMarkers $markers) {}

    public function name(): string
    {
        return 'versions';
    }

    public function types(): array
    {
        return ['FileVersion'];
    }

    public function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function state(PushStateContext $context): PushState
    {
        ['roots' => $roots, 'grantPairs' => $grantPairs] = $context->fileRoots();

        return PushState::same(FileVersionJmap::stateFrom($this->markers->markersFor($roots), $grantPairs));
    }

    public function stateSource(): string
    {
        return 'a version marker per visible root, plus the user\'s member grants';
    }

    public function note(): string
    {
        return 'version history (#3225); the open history panel runs its FileVersion/query page again';
    }
}
