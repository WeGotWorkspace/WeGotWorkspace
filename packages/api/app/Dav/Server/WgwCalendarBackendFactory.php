<?php

declare(strict_types=1);

namespace App\Dav\Server;

use Illuminate\Support\Facades\DB;

/**
 * The one place services get a CalDAV backend (#1639). Both are fresh per
 * call, matching the lifetime of the ad-hoc Sabre backends they replace.
 */
final class WgwCalendarBackendFactory
{
    /** Collection lifecycle: kind bookkeeping, hidden kinds, appearance follow (#1822). */
    public function make(): WgwCalendarBackend
    {
        return new WgwCalendarBackend(DB::connection('wgw')->getPdo());
    }

    /**
     * Sabre's PDO backend behind the storage seam (#3037), as the services
     * used before #1639. It skips WgwCalendarBackend's DAV-facing overrides
     * (note UID guard, sharee appearance follow), so moving a caller to
     * make() is a behaviour change.
     */
    public function calBackend(): WgwCalPdo
    {
        return new WgwCalPdo(DB::connection('wgw')->getPdo());
    }
}
