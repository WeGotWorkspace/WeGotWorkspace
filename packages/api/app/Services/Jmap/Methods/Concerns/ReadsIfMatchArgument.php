<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * The vendor /set argument `wgw:ifMatch` (`{id: etag}`, #3170 spec decision 3):
 * the etag the client last read for each listed update or destroy. Each id is
 * guarded on its own, so a stale etag refuses only that id.
 */
trait ReadsIfMatchArgument
{
    /**
     * @return array<string, string>
     */
    private static function ifMatchArgument(mixed $raw, string $what): array
    {
        if ($raw === null) {
            return [];
        }
        $invalid = "wgw:ifMatch must map {$what} ids to etags.";
        if (! is_array($raw) || ($raw !== [] && array_is_list($raw))) {
            throw new JmapMethodException('invalidArguments', $invalid);
        }
        if (count($raw) > JmapCapabilities::MAX_OBJECTS_IN_SET) {
            throw new JmapMethodException('requestTooLarge', 'wgw:ifMatch exceeds maxObjectsInSet.');
        }
        $etags = [];
        foreach ($raw as $id => $etag) {
            if (! is_string($etag) || trim($etag) === '') {
                throw new JmapMethodException('invalidArguments', $invalid);
            }
            $etags[(string) $id] = $etag;
        }

        return $etags;
    }
}
