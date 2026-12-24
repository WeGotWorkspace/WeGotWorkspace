<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

use App\Exceptions\ApiHttpException;
use App\Services\AppleArchive\AppleArchive;
use App\Services\AppleArchive\AppleArchiveException;
use App\Services\AppleArchive\MappedItem;
use App\Services\Contacts\ContactCardRepository;
use App\Services\Jmap\Blobs\JmapBlobLimits;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Storage\Local\LocalScratchFiles;
use Illuminate\Support\Facades\File;

/**
 * Resumable Apple Contacts archive import on top of the existing vCard import.
 *
 * `prepare` unpacks an uploaded zip (a JMAP blob) into a private job folder and
 * lists its sources. `step` converts one source in bounded steps: the server
 * keeps the cursor and the cumulative report in the job folder, and the vCards
 * go through ContactCardRepository::importVcards (UID kept, so a repeat counts
 * as already there). No second write path.
 */
final class ContactsArchiveImporter
{
    private const BATCH_ITEMS = 40;

    private const BATCH_BYTES = 6_000_000;

    private const MAX_STEP_ITEMS = 2000;

    public function __construct(
        private readonly JmapBlobService $blobs,
        private readonly ContactCardRepository $cards,
        private readonly ContactsArchiveMapper $mapper = new ContactsArchiveMapper,
    ) {}

    /**
     * @return array{archiveId: string, sources: list<array<string, mixed>>, failedSources: list<array{id: string, code: string}>}
     */
    public function prepare(string $username, string $blobId): array
    {
        $row = $this->blobs->find($username, $blobId);
        if ($row === null) {
            throw new ApiHttpException(400, 'Unknown blobId.', 'invalidProperties', ['blobId']);
        }
        $this->sweep();
        $this->discardJobsOf($username);
        $archiveId = bin2hex(random_bytes(16));
        $dir = $this->jobDir($username, $archiveId);
        File::ensureDirectoryExists($dir, 0700);
        try {
            $zip = $dir.'/archive.zip';
            $this->copyBlob($username, $blobId, $zip);
            $archive = AppleArchive::extract($zip, $dir.'/files', $this->mapper);
            @unlink($zip);
            $listing = $archive->listSources();
            if ($listing['sources'] === []) {
                throw new AppleArchiveException(AppleArchiveException::EMPTY_ARCHIVE, 'The archive holds no contacts to import.');
            }
        } catch (AppleArchiveException $e) {
            File::deleteDirectory($dir);
            throw new ApiHttpException(422, $e->getMessage(), $e->errorCode);
        } catch (\Throwable $e) {
            File::deleteDirectory($dir);
            throw $e;
        }
        LocalScratchFiles::writeJson($dir.'/meta.json', ['owner' => $username, 'createdAt' => time(), 'sources' => array_map(static fn ($s): array => $s->toArray(), $listing['sources'])]);

        return [
            'archiveId' => $archiveId,
            'sources' => array_map(static fn ($s): array => $s->toArray(), $listing['sources']),
            'failedSources' => $listing['failed'],
        ];
    }

    /**
     * Converts and imports one source for at most the step budget.
     *
     * @return array<string, mixed> archiveId, sourceId, cursor, done, step counters, report
     */
    public function step(string $username, string $archiveId, string $sourceId, string $addressBookId, ?string $cursor): array
    {
        $dir = $this->ownedDir($username, $archiveId);
        $meta = $this->readJson($dir.'/meta.json');
        $summary = null;
        foreach ($meta['sources'] ?? [] as $s) {
            if (($s['id'] ?? null) === $sourceId) {
                $summary = $s;
            }
        }
        $archive = new AppleArchive($dir.'/files', $this->mapper);
        $source = $summary === null ? null : $archive->source($sourceId);
        if ($summary === null || $source === null) {
            throw new ApiHttpException(404, 'Unknown source in this archive.', 'not_found');
        }

        $statePath = $dir.'/state-'.preg_replace('/[^A-Za-z0-9-]/', '', $sourceId).'.json';
        $state = is_file($statePath) ? $this->readJson($statePath) : [
            'cursor' => null, 'started' => null, 'inflight' => false, 'done' => false, 'last' => null,
            'counters' => ['contacts.in_file' => (int) $summary['contacts'], 'groups.in_file' => (int) $summary['groups']],
        ];
        $replay = $this->replay($state, $cursor);
        if ($replay !== null) {
            return $replay;
        }
        if (! $state['inflight']) {
            $state['started'] = $state['cursor'];
            $state['inflight'] = true;
        }

        $report = new ConversionReport($state['counters']);
        $stepTotals = [];
        $db = $archive->open($source);
        $deadline = microtime(true) + JmapBlobLimits::stepMaxSeconds();
        $position = $state['cursor'];
        $items = 0;
        do {
            $batch = $this->mapper->map($db, $source, $position, self::BATCH_ITEMS);
            $imported = $this->import($username, $addressBookId, $batch->items);
            $report->add($batch->counters);
            $report->add($imported);
            foreach ([$batch->counters, $imported] as $c) {
                foreach ($c as $k => $n) {
                    $stepTotals[$k] = ($stepTotals[$k] ?? 0) + $n;
                }
            }
            $position = $batch->nextCursor;
            $items += count($batch->items);
            $state['counters'] = $report->counters();
            $state['cursor'] = $position;
            $state['done'] = $position === null;
            $this->writeJson($statePath, $state);
        } while ($position !== null && microtime(true) < $deadline && $items < self::MAX_STEP_ITEMS);

        $response = [
            'archiveId' => $archiveId,
            'sourceId' => $sourceId,
            'cursor' => $position,
            'done' => $position === null,
            'step' => $stepTotals,
            'report' => $report->toArray($position === null),
        ];
        $state['inflight'] = false;
        $state['last'] = $response;
        $this->writeJson($statePath, $state);

        return $response;
    }

    public function discard(string $username, string $archiveId): void
    {
        File::deleteDirectory($this->ownedDir($username, $archiveId));
    }

    /**
     * A client that lost the response repeats the cursor it sent; the stored
     * answer comes back instead of running (and double counting) the step. A
     * step that died half way is continued from the progress it saved.
     *
     * @param  array<string, mixed>  $state
     * @return array<string, mixed>|null
     */
    private function replay(array $state, ?string $cursor): ?array
    {
        if ($state['done'] && $state['last'] !== null) {
            return $state['last'];
        }
        if ($state['inflight'] && $cursor === $state['started']) {
            return null;
        }
        if (! $state['inflight'] && $cursor === $state['cursor']) {
            return null;
        }
        if (! $state['inflight'] && $state['last'] !== null && $cursor === $state['started']) {
            return $state['last'];
        }

        throw new ApiHttpException(409, 'The cursor does not match the import state. Continue from the cursor of the last response.', 'cursor_mismatch');
    }

    /**
     * @param  list<MappedItem>  $items
     * @return array<string, int>
     */
    private function import(string $username, string $addressBookId, array $items): array
    {
        $counters = [];
        $contacts = array_values(array_filter($items, static fn (MappedItem $i): bool => $i->kind === MappedItem::CONTACT));
        $groups = array_values(array_filter($items, static fn (MappedItem $i): bool => $i->kind === MappedItem::GROUP));
        $batches = [];
        $current = [];
        $bytes = 0;
        foreach ($contacts as $item) {
            if ($current !== [] && $bytes + strlen($item->text) > self::BATCH_BYTES) {
                $batches[] = $current;
                $current = [];
                $bytes = 0;
            }
            $current[] = $item;
            $bytes += strlen($item->text);
        }
        if ($current !== []) {
            $batches[] = $current;
        }
        foreach ($groups as $group) {
            $batches[] = [$group];
        }
        foreach ($batches as $part) {
            $this->send($username, $addressBookId, $part, $counters);
        }

        return $counters;
    }

    /**
     * @param  list<MappedItem>  $part
     * @param  array<string, int>  $counters
     */
    private function send(string $username, string $addressBookId, array $part, array &$counters): void
    {
        $result = $this->cards->importVcards($username, implode('', array_map(static fn (MappedItem $i): string => $i->text, $part)), $addressBookId);
        $created = count($result['list']);
        $already = 0;
        $failed = 0;
        foreach ($result['errors'] as $error) {
            if (($error['code'] ?? null) === 'alreadyExists') {
                $already++;

                continue;
            }
            $failed++;
            $key = 'import_failed.'.preg_replace('/[^A-Za-z0-9_]/', '', (string) ($error['code'] ?? 'rejected'));
            $counters[$key] = ($counters[$key] ?? 0) + 1;
        }
        $unaccounted = count($part) - $created - $already - $failed;
        if ($unaccounted > 0) {
            $counters['import_failed.unaccounted'] = ($counters['import_failed.unaccounted'] ?? 0) + $unaccounted;
        }
        $counters['import.sent'] = ($counters['import.sent'] ?? 0) + count($part);
        $counters['import.imported'] = ($counters['import.imported'] ?? 0) + $created;
        $counters['import.already_there'] = ($counters['import.already_there'] ?? 0) + $already;
    }

    private function copyBlob(string $username, string $blobId, string $dest): void
    {
        $in = $this->blobs->openStream($username, $blobId);
        if ($in === null) {
            throw new ApiHttpException(400, 'Unknown blobId.', 'invalidProperties', ['blobId']);
        }
        try {
            LocalScratchFiles::copyCapped($in, $dest, PHP_INT_MAX);
        } finally {
            fclose($in);
        }
    }

    private function base(): string
    {
        return storage_path('app/apple-archive');
    }

    private function jobDir(string $username, string $archiveId): string
    {
        return $this->base().'/'.hash('sha256', $username).'/'.$archiveId;
    }

    private function ownedDir(string $username, string $archiveId): string
    {
        $dir = preg_match('/^[a-f0-9]{32}$/', $archiveId) === 1 ? $this->jobDir($username, $archiveId) : null;
        if ($dir === null || ! is_file($dir.'/meta.json')) {
            throw new ApiHttpException(404, 'Archive import not found. Upload the archive again.', 'not_found');
        }

        return $dir;
    }

    /** One live job per user: a new prepare replaces the older ones, so scratch use stays at one archive. */
    private function discardJobsOf(string $username): void
    {
        foreach (glob($this->base().'/'.hash('sha256', $username).'/*', GLOB_ONLYDIR) ?: [] as $dir) {
            File::deleteDirectory($dir);
        }
    }

    /** Job folders nobody touched for the blob TTL are removed. */
    private function sweep(): void
    {
        $cutoff = time() - JmapBlobLimits::assemblyTtlSeconds();
        foreach (glob($this->base().'/*/*', GLOB_ONLYDIR) ?: [] as $dir) {
            $touched = (int) filemtime($dir);
            foreach (glob($dir.'/*.json') ?: [] as $file) {
                $touched = max($touched, (int) filemtime($file));
            }
            if ($touched < $cutoff) {
                File::deleteDirectory($dir);
            }
        }
    }

    /** @return array<string, mixed> */
    private function readJson(string $path): array
    {
        return LocalScratchFiles::readJson($path);
    }

    /** @param array<string, mixed> $data */
    private function writeJson(string $path, array $data): void
    {
        LocalScratchFiles::writeJson($path, $data);
    }
}
