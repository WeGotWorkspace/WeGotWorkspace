<?php

declare(strict_types=1);

namespace App\Services\Import;

use App\Exceptions\ApiHttpException;
use App\Models\ImportJob;
use App\Models\ImportJobItem;
use App\Services\Jmap\Assembly\StepDeadline;
use App\Services\Jmap\Blobs\JmapBlobLimits;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\JmapMethodException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * The import queue's server side (#2388, urn:wgw:jmap:import).
 *
 * `create` scans the uploaded blob once, as a stream, into one row of byte
 * ranges per item. `step` imports items from the cursor until the step budget
 * (wgw.jmap.step_max_seconds) is spent, reading only the ranges it imports.
 * Each item's write and the cursor commit are one database transaction under
 * the job row's lock, so a step that dies is repeated from the cursor and
 * writes nothing twice, and two steps of one job never overlap.
 */
final class ImportJobService
{
    public const STATUS_OPEN = 'open';

    public const STATUS_DONE = 'done';

    /** A job indexes at most this many items; more is a `tooLarge` SetError. */
    public const MAX_ITEMS = 1_000_000;

    private const MAX_ERRORS = 20;

    private const INDEX_BATCH = 500;

    private const ITEM_BATCH = 50;

    private const ID_PATTERN = '/^ij-[0-9a-f]{32}$/';

    public function __construct(
        private readonly ImportAdapterRegistry $adapters,
        private readonly JmapBlobService $blobs,
    ) {}

    /**
     * @return array<string, mixed> the created job (see {@see present()}), or a SetError (key `type`)
     */
    public function create(string $username, mixed $kind, mixed $blobId, mixed $targetId): array
    {
        if (! is_string($kind) || ($adapter = $this->adapters->for($kind)) === null) {
            return ['type' => 'invalidProperties', 'description' => 'kind must be one of: '.implode(', ', $this->adapters->kinds()).'.', 'properties' => ['kind']];
        }
        if (! is_string($blobId) || ! JmapBlobService::isBlobId($blobId)) {
            return ['type' => 'invalidProperties', 'description' => 'blobId must be a blob id.', 'properties' => ['blobId']];
        }
        if (! is_string($targetId) || $targetId === '' || strlen($targetId) > 255) {
            return ['type' => 'invalidProperties', 'description' => 'targetId must be a collection id.', 'properties' => ['targetId']];
        }
        try {
            $adapter->assertWritable($username, $targetId);
        } catch (ApiHttpException $e) {
            return $e->getStatusCode() === 403
                ? ['type' => 'forbidden', 'description' => $e->getMessage()]
                : ['type' => 'targetNotFound', 'description' => 'The target collection does not exist.'];
        }
        $blob = $this->blobs->find($username, $blobId);
        $stream = $blob === null ? null : $this->blobs->openStream($username, $blobId);
        if ($stream === null) {
            return ['type' => 'blobNotFound', 'description' => 'The blob does not exist or has expired.'];
        }

        $jobId = 'ij-'.Str::lower(Str::replace('-', '', Str::uuid()->toString()));
        try {
            $count = $this->index($jobId, $adapter, $stream);
        } catch (\Throwable $e) {
            ImportJobItem::query()->where('job_id', $jobId)->delete();
            if ($e instanceof ImportTooManyItems) {
                return ['type' => 'tooLarge', 'description' => 'The file has more than '.self::MAX_ITEMS.' items.'];
            }
            throw $e;
        } finally {
            fclose($stream);
        }
        if ($count === 0) {
            return ['type' => 'noImportableItems', 'description' => 'The file has no importable items.'];
        }

        $job = DB::connection('wgw')->transaction(function () use ($username, $jobId, $kind, $blobId, $targetId, $count): ImportJob {
            // One job per principal: the previous one (open, finished or stuck) goes.
            $this->deleteJobsOf($username);

            return ImportJob::query()->create([
                'job_id' => $jobId,
                'username' => $username,
                'kind' => $kind,
                'target_id' => $targetId,
                'blob_id' => $blobId,
                'item_count' => $count,
                'status' => self::STATUS_OPEN,
                'expires_at' => $this->newExpiry(),
            ]);
        });

        return $this->present($job->refresh());
    }

    /**
     * @return array<string, mixed>|null
     */
    public function get(string $username, string $id): ?array
    {
        $job = $this->find($username, $id);

        return $job === null ? null : $this->present($job);
    }

    /**
     * The principal's job (there is at most one), or null.
     *
     * @return array<string, mixed>|null
     */
    public function current(string $username): ?array
    {
        $job = ImportJob::query()->where('username', $username)->first();

        return $job === null ? null : $this->present($job);
    }

    public function destroy(string $username, string $id): bool
    {
        $job = $this->find($username, $id);
        if ($job === null) {
            return false;
        }
        DB::connection('wgw')->transaction(function () use ($job): void {
            ImportJobItem::query()->where('job_id', $job->job_id)->delete();
            $job->delete();
        });

        return true;
    }

    /**
     * One step: imports items from the cursor until the budget is spent.
     *
     * @return array<string, mixed>
     *
     * @throws JmapMethodException notFound (no such job, or swept), forbidden, targetNotFound, blobNotFound
     */
    public function step(string $username, string $id): array
    {
        $deadline = StepDeadline::in(JmapBlobLimits::stepMaxSeconds());
        $job = $this->find($username, $id) ?? throw new JmapMethodException('notFound', 'No such import job. Upload the file again.');
        if ($job->status === self::STATUS_DONE) {
            return $this->present($job) + ['stepped' => 0];
        }
        $adapter = $this->adapters->for($job->kind) ?? throw new JmapMethodException('serverFail', 'Unknown import kind.');
        $this->assertTargetWritable($adapter, $username, $job);

        $stream = $this->blobs->find($username, $job->blob_id) === null ? null : $this->blobs->openStream($username, $job->blob_id);
        if ($stream === null) {
            throw new JmapMethodException('blobNotFound', 'The uploaded file is gone. Upload the file again.');
        }

        $stepped = 0;
        try {
            while (true) {
                $items = ImportJobItem::query()
                    ->where('job_id', $job->job_id)
                    ->where('seq', '>=', $job->item_cursor)
                    ->orderBy('seq')
                    ->limit(self::ITEM_BATCH)
                    ->get();
                if ($items->isEmpty()) {
                    break;
                }
                foreach ($items as $item) {
                    if ($stepped > 0 && $deadline->passed()) {
                        break 2;
                    }
                    $this->importItem($username, $job, $adapter, $stream, $item);
                    $stepped++;
                }
                $job->refresh();
            }
        } finally {
            fclose($stream);
        }

        return $this->finish($job->job_id) + ['stepped' => $stepped];
    }

    /**
     * Drops jobs untouched for the assembly TTL, with their item rows. A job
     * nobody steps (the device was offline for days) is not resumed later.
     */
    public function sweep(int $limit = 25): int
    {
        $swept = 0;
        $jobs = ImportJob::query()->where('expires_at', '<', Carbon::now())->orderBy('id')->limit($limit)->get();
        foreach ($jobs as $job) {
            DB::connection('wgw')->transaction(function () use ($job): void {
                ImportJobItem::query()->where('job_id', $job->job_id)->delete();
                $job->delete();
            });
            $swept++;
        }

        return $swept;
    }

    /**
     * @return array<string, mixed>
     */
    public function present(ImportJob $job): array
    {
        $errors = is_string($job->first_errors) && $job->first_errors !== ''
            ? json_decode($job->first_errors, true, 4, JSON_THROW_ON_ERROR)
            : [];

        return [
            'id' => $job->job_id,
            'kind' => $job->kind,
            'targetId' => $job->target_id,
            'blobId' => $job->blob_id,
            'status' => $job->status,
            'itemCount' => $job->item_count,
            'cursor' => $job->item_cursor,
            'counts' => [
                'created' => $job->created_count,
                'alreadyThere' => $job->already_there_count,
                'tooLarge' => $job->too_large_count,
                'failed' => $job->failed_count,
            ],
            'errors' => is_array($errors) ? $errors : [],
        ];
    }

    private function find(string $username, string $id): ?ImportJob
    {
        if (preg_match(self::ID_PATTERN, $id) !== 1) {
            return null;
        }

        // The owner is part of the lookup: another principal's job is "not found".
        return ImportJob::query()->where('job_id', $id)->where('username', $username)->first();
    }

    private function assertTargetWritable(ImportFormatAdapter $adapter, string $username, ImportJob $job): void
    {
        try {
            $adapter->assertWritable($username, $job->target_id);
        } catch (ApiHttpException $e) {
            throw $e->getStatusCode() === 403
                ? new JmapMethodException('forbidden', $e->getMessage())
                : new JmapMethodException('targetNotFound', 'The target collection does not exist.');
        }
    }

    /**
     * @param  resource  $stream
     */
    private function importItem(string $username, ImportJob $job, ImportFormatAdapter $adapter, $stream, ImportJobItem $item): void
    {
        $connection = DB::connection('wgw');
        try {
            $connection->transaction(function () use ($username, $job, $adapter, $stream, $item): void {
                $locked = ImportJob::query()->whereKey($job->id)->lockForUpdate()->first();
                // Another step got here first, or the job is gone: nothing to write.
                if ($locked === null || $locked->status !== self::STATUS_OPEN || $locked->item_cursor !== $item->seq) {
                    return;
                }
                $outcome = $this->outcomeOf($username, $locked, $adapter, $stream, $item);
                $this->commit($locked, $outcome);
            });
        } catch (ApiHttpException $e) {
            // Access changed under the step: nothing of this item was kept.
            throw $e->getStatusCode() === 403
                ? new JmapMethodException('forbidden', $e->getMessage())
                : new JmapMethodException('targetNotFound', 'The target collection does not exist.');
        } catch (\Throwable $e) {
            report($e);
            // The item's write rolled back with its transaction. Record it as failed.
            $connection->transaction(function () use ($job, $item): void {
                $locked = ImportJob::query()->whereKey($job->id)->lockForUpdate()->first();
                if ($locked !== null && $locked->status === self::STATUS_OPEN && $locked->item_cursor === $item->seq) {
                    $this->commit($locked, ImportOutcome::failed('Could not import item.'), $item->seq);
                }
            });
        }
    }

    /**
     * @param  resource  $stream
     */
    private function outcomeOf(string $username, ImportJob $job, ImportFormatAdapter $adapter, $stream, ImportJobItem $item): ImportOutcome
    {
        if ($item->byte_length > $adapter->maxItemBytes()) {
            return ImportOutcome::tooLarge('The item is larger than '.$adapter->maxItemBytes().' bytes.');
        }
        $text = stream_get_contents($stream, $item->byte_length, $item->byte_offset);
        if (! is_string($text) || strlen($text) !== $item->byte_length) {
            return ImportOutcome::failed('Could not read the item.');
        }

        return $adapter->import($username, $job->target_id, $text);
    }

    private function commit(ImportJob $job, ImportOutcome $outcome, ?int $seq = null): void
    {
        $seq ??= $job->item_cursor;
        $column = match ($outcome->status) {
            ImportOutcome::CREATED => 'created_count',
            ImportOutcome::ALREADY_THERE => 'already_there_count',
            ImportOutcome::TOO_LARGE => 'too_large_count',
            default => 'failed_count',
        };
        $job->{$column}++;
        $job->item_cursor = $seq + 1;
        if ($outcome->message !== null) {
            $errors = is_string($job->first_errors) && $job->first_errors !== '' ? (array) json_decode($job->first_errors, true) : [];
            if (count($errors) < self::MAX_ERRORS) {
                $errors[] = ['index' => $seq, 'code' => $outcome->code, 'message' => $outcome->message];
                $job->first_errors = json_encode($errors, JSON_THROW_ON_ERROR);
            }
        }
        $job->expires_at = $this->newExpiry();
        $job->save();
    }

    /**
     * Marks the job done once the cursor reached the end, and frees its index.
     * A done job keeps its counts until the sweep or the next job replaces it.
     *
     * @return array<string, mixed>
     */
    private function finish(string $jobId): array
    {
        return DB::connection('wgw')->transaction(function () use ($jobId): array {
            $job = ImportJob::query()->where('job_id', $jobId)->lockForUpdate()->firstOrFail();
            if ($job->status === self::STATUS_OPEN && $job->item_cursor >= $job->item_count) {
                $job->status = self::STATUS_DONE;
                $job->expires_at = $this->newExpiry();
                $job->save();
                ImportJobItem::query()->where('job_id', $jobId)->delete();
            }

            return $this->present($job);
        });
    }

    private function deleteJobsOf(string $username): void
    {
        foreach (ImportJob::query()->where('username', $username)->get() as $old) {
            ImportJobItem::query()->where('job_id', $old->job_id)->delete();
            $old->delete();
        }
    }

    private function newExpiry(): Carbon
    {
        return Carbon::now()->addSeconds(JmapBlobLimits::assemblyTtlSeconds());
    }

    /**
     * Writes the item index in batches; returns the item count.
     *
     * @param  resource  $stream
     *
     * @throws ImportTooManyItems
     */
    private function index(string $jobId, ImportFormatAdapter $adapter, $stream): int
    {
        $rows = [];
        $count = 0;
        foreach ($adapter->scan($stream) as $range) {
            if ($count >= self::MAX_ITEMS) {
                throw new ImportTooManyItems;
            }
            $rows[] = ['job_id' => $jobId, 'seq' => $count, 'byte_offset' => $range->offset, 'byte_length' => $range->length];
            $count++;
            if (count($rows) >= self::INDEX_BATCH) {
                ImportJobItem::query()->insert($rows);
                $rows = [];
            }
        }
        if ($rows !== []) {
            ImportJobItem::query()->insert($rows);
        }

        return $count;
    }
}
