<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** Version history limits (Epic #2399, spec § Recording, § Thinning, § Storage, § API). */
final class VersionLimits
{
    /** The open head is sealed this long after it opened. */
    public const HEAD_WINDOW_S = 60;

    /** The open head is sealed this long after its last write. */
    public const HEAD_IDLE_S = 60;

    /** Larger files are stored as keyframes only. */
    public const MAX_DIFF_BYTES = 8_388_608;

    public const DIFF_EDIT_CAP = 4000;

    public const DIFF_BUDGET_MS = 2000;

    /** Versions one deferred step folds away at most. */
    public const THIN_BATCH = 50;

    /** A swap ledger row lives this long. */
    public const SWAP_LEDGER_TTL_S = 600;

    /** An offline batch tip waits this long for its merge save (`HISTORY_CACHE_DAYS`). */
    public const PENDING_MERGE_DAYS = 30;

    /** Keep a keyframe when deflated deltas since the last one pass this share of the newest deflated full size. */
    public const KEYFRAME_DELTA_RATIO = 0.5;

    public const CHECKPOINT_MAX_BODY_BYTES = 2_097_152;

    public const CHECKPOINT_MAX_PER_REQUEST = 200;

    public const NAME_MAX_CHARS = 200;
}
