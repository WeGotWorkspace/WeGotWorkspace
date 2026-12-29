<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminJob/get (urn:wgw:jmap:admin, #3231): the update and search-reindex jobs, ids `update`
 * and `search_reindex`. Replaces `GET /admin/updates/state`, `/admin/updates/progress`,
 * `/admin/updates/log` and `/admin/search/jobs/current`. Asking `update` for progress
 * properties only ({@see AdminJobs::UPDATE_PROGRESS_PROPERTIES}) skips the environment checks.
 */
final class AdminJobGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminJobs $jobs,
    ) {}

    public static function name(): string
    {
        return 'AdminJob/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $ids = $this->requestedIds($args) ?? AdminJobs::IDS;
        $properties = is_array($args['properties'] ?? null) ? array_values(array_filter($args['properties'], is_string(...))) : null;
        $state = $this->jobs->state();

        $list = [];
        $notFound = [];
        foreach ($ids as $id) {
            if (in_array($id, AdminJobs::IDS, true)) {
                $list[] = $this->jobs->object($id, $properties);
            } else {
                $notFound[] = $id;
            }
        }

        return [
            'accountId' => $username,
            'state' => $state,
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
