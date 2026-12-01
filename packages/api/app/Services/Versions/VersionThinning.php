<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use Illuminate\Support\Carbon;

/**
 * Time Machine-style thinning (spec § Thinning), by `effective_time`:
 * every version from the last 24 h; the last of each hour up to 7 days; the
 * last of each day after that. Named versions, the kept labels, batch tips
 * waiting for their merge save, merge targets and the top of the storage
 * chain are never thinned. Pure: it only picks.
 */
final class VersionThinning
{
    /**
     * @param  iterable<FileVersion>  $sealed  every sealed version of one document
     * @param  array<string, true>  $mergeTargets  version ids a merge points to
     * @return list<FileVersion> to fold away, oldest first, at most `$limit`
     */
    public static function select(iterable $sealed, Carbon $now, array $mergeTargets, int $limit = VersionLimits::THIN_BATCH): array
    {
        $topSeq = null;
        $buckets = [];
        foreach ($sealed as $version) {
            $topSeq = max($topSeq ?? $version->seq, $version->seq);
            $time = $version->effective_time ?? $version->sealed_at;
            if ($time === null) {
                continue;
            }
            $age = $now->getTimestamp() - $time->getTimestamp();
            if ($age < 86_400) {
                continue;
            }
            $bucket = $age < 7 * 86_400 ? $time->copy()->utc()->format('Y-m-d H') : $time->copy()->utc()->format('Y-m-d');
            $buckets[$bucket][] = $version;
        }

        $drop = [];
        foreach ($buckets as $versions) {
            usort($versions, static fn (FileVersion $a, FileVersion $b): int => [self::time($a), $a->version_id] <=> [self::time($b), $b->version_id]);
            array_pop($versions);
            foreach ($versions as $version) {
                if ($version->seq !== $topSeq && ! self::alwaysKept($version, $mergeTargets)) {
                    $drop[] = $version;
                }
            }
        }
        usort($drop, static fn (FileVersion $a, FileVersion $b): int => [self::time($a), $a->version_id] <=> [self::time($b), $b->version_id]);

        return array_slice($drop, 0, $limit);
    }

    /** @param  array<string, true>  $mergeTargets */
    public static function alwaysKept(FileVersion $version, array $mergeTargets): bool
    {
        return $version->name !== null
            || in_array($version->label, FileVersion::KEPT_LABELS, true)
            || $version->pending_merge
            || isset($mergeTargets[$version->version_id]);
    }

    private static function time(FileVersion $version): int
    {
        return ($version->effective_time ?? $version->sealed_at)?->getTimestamp() ?? 0;
    }
}
