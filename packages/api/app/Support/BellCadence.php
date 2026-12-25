<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The doorbell's slow class (#2523 section 8, #2984), announced on push answers in
 * `X-WGW-Bell-Cadence: v=1; mesh=<ms>`. A browser uses it instead of its built-in
 * `retry × 5/3` while its presence mesh is linked to every other user in its rooms and
 * every live source is covered by a wake (#2980). A lost link takes it back to `retry`
 * at once; the browser decides that, the server only names the number.
 *
 * Only `shared` announces a slow class: 15 s (decided 2026-12-21), which brings an
 * 8-person call and an office of 10 under a shared host's 60 requests a minute per
 * address. `standard` and `off` announce nothing, so their browsers keep today's pace.
 * `WGW_BELL_MESH_MS` overrides it on any profile.
 */
final class BellCadence
{
    public const HEADER = 'X-WGW-Bell-Cadence';

    public const SHARED_MESH_MS = 15_000;

    /** Below the 60 s peer timeout minus one round (#2523 rule 2); a larger override is clamped. */
    private const MAX_MESH_MS = 45_000;

    /** The slow class in milliseconds, or null when the profile announces none. */
    public static function meshMs(int $retryMs): ?int
    {
        $override = config('wgw.jmap_push.mesh_ms');
        if ($override !== null && $override !== '' && is_numeric($override)) {
            $mesh = (int) $override;
        } elseif (TrafficBudget::profile() === 'shared') {
            $mesh = self::SHARED_MESH_MS;
        } else {
            return null;
        }

        // Never shorter than the regular interval (`mesh ≥ active`).
        return max($retryMs, 1000, min($mesh, self::MAX_MESH_MS));
    }

    public static function header(int $retryMs): ?string
    {
        $mesh = self::meshMs($retryMs);

        return $mesh === null ? null : 'v=1; mesh='.$mesh;
    }
}
