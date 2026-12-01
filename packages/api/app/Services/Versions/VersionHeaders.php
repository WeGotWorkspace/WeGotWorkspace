<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** HTTP headers of version history on `files/collaboration` (Epic #2399, spec § API). */
final class VersionHeaders
{
    /** GET: the open head, or the newest sealed version. */
    public const VERSION_ID = 'X-Wgw-Version-Id';

    /** GET: sha256 of the stored text read (for `?format=yjs`, the text the sidecar was saved against). */
    public const CONTENT_SHA256 = 'X-Wgw-Content-Sha256';

    /** PUT: the version a restore came from. */
    public const RESTORED_FROM = 'X-Wgw-Restored-From';

    /** PUT: principal ids whose edits this save carries (a display hint). */
    public const EDITORS = 'X-Wgw-Editors';

    /** PUT: the first save after a checkpoint upload names the last uploaded version. */
    public const MERGES_CHECKPOINT = 'X-Wgw-Merges-Checkpoint';
}
