<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Import\ImportJobService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/**
 * Import/get (urn:wgw:jmap:import, #2388): the state of the principal's import
 * job: status, cursor, item count, the four counts and the first errors.
 * `ids: null` returns the principal's job (at most one); another principal's
 * id is `notFound`.
 */
final class ImportGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly ImportJobService $jobs) {}

    public static function name(): string
    {
        return 'Import/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::IMPORT;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $ids = $this->requestedIds($args);
        $list = [];
        $notFound = [];
        if ($ids === null) {
            $job = $this->jobs->current($username);
            if ($job !== null) {
                $list[] = $job;
            }
        } else {
            foreach ($ids as $id) {
                $job = $this->jobs->get($username, $id);
                if ($job === null) {
                    $notFound[] = $id;
                } else {
                    $list[] = $job;
                }
            }
        }
        $current = $this->jobs->current($username);

        return [
            'accountId' => $username,
            'state' => $current === null ? 'none' : $current['id'],
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
