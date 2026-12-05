<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Import\ImportJobService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * Import/step (urn:wgw:jmap:import, #2388): imports the next items of the job
 * within wgw.jmap.step_max_seconds and answers the job as Import/get does,
 * plus `stepped`, the items this call handled. The client calls it until
 * `status` is `done`; a repeated call continues from the server cursor and
 * never writes an item twice.
 *
 * Method errors: notFound (no such job, or it was swept: upload again),
 * forbidden and targetNotFound (the share was revoked, the collection is
 * gone: the job stops, created items stay), blobNotFound (the file expired).
 */
final class ImportStepMethod implements JmapMethodInterface
{
    public function __construct(private readonly ImportJobService $jobs) {}

    public static function name(): string
    {
        return 'Import/step';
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
        $id = $args['id'] ?? null;
        if (! is_string($id) || $id === '') {
            throw new JmapMethodException('invalidArguments', 'id must be a job id.');
        }

        return ['accountId' => $username] + $this->jobs->step($username, $id);
    }
}
