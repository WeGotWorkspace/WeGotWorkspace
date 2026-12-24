<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\FileNodes\FileNodeRootMarkers;
use App\Services\Jmap\FileNodes\FileNodeSyncState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * `FileNode` is the exception in what is hashed: the pushed value carries the
 * global sequence `FileNode/changes` expects, encrypted per user (#2584), but the hash covers the sorted
 * `root → marker` pairs of the user's roots, so another user's write elsewhere
 * on the server does not change it.
 */
final class FilesPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly FileNodeRootMarkers $fileMarkers,
        private readonly FileNodeSyncState $fileSyncState,
    ) {}

    public function name(): string
    {
        return 'files';
    }

    public function types(): array
    {
        return ['FileNode'];
    }

    public function capability(): string
    {
        return JmapCapabilities::FILENODE;
    }

    public function state(PushStateContext $context): PushState
    {
        ['roots' => $roots, 'accountRoots' => $accountRoots, 'grantPairs' => $grantPairs] = $context->fileRoots();
        $markers = $this->fileMarkers->markersFor($roots);
        ksort($markers, SORT_STRING);
        // Length-prefixed `root=marker` lines: unambiguous for any byte in a path.
        $basis = '';
        foreach ($markers as $root => $marker) {
            $basis .= strlen((string) $root).':'.$root.'='.$marker."\n";
        }

        // The member grants follow the markers (#1926): hiding one of two grants on one root or
        // changing a grant's access in place moves neither the markers nor change_seq. The basis
        // stays per user; the global seq would wake every browser on any file write. The root
        // lines above already change on a Team join or leave; the state carries the same account
        // roots in its hash (#2063), so the pushed state matches what FileNode/get returns.
        $basis .= "grants\n".$grantPairs;

        return new PushState($this->fileSyncState->forScope($context->username, $accountRoots, $grantPairs), $basis);
    }

    public function stateSource(): string
    {
        return 'a change marker per visible root, plus the user\'s member grants (below)';
    }

    public function note(): string
    {
        return 'existing; grants since #1926';
    }
}
