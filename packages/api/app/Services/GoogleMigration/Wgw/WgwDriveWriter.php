<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Wgw;

use App\Services\Drive\GroupFilesHomeProvisioner;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Storage;

/**
 * Writes moved Drive files into a person's Drive (`users/<name>/…`) or a Team Drive
 * (`groups/<slug>/…`) from a temp file, streamed, and keeps the file index in step (#2930).
 */
final class WgwDriveWriter
{
    /**
     * @var array<string, true>
     */
    private array $knownDirs = [];

    public function __construct(
        private readonly WgwStorage $storage,
        private readonly FileNodeIndexService $index,
        private readonly FileNodeAccountSupport $accounts,
        private readonly GroupFilesHomeProvisioner $groupHomes,
    ) {}

    /** Storage key of a person's or Team's Drive root. */
    public function root(string $owner, bool $team): string
    {
        if ($team) {
            $this->groupHomes->ensureForSlug($owner);

            return 'groups/'.$owner;
        }
        $this->accounts->ensureAccountIndexed($owner);

        return 'users/'.$owner;
    }

    public function ensureDir(string $key, string $actor): void
    {
        if (isset($this->knownDirs[$key])) {
            return;
        }
        $parent = dirname($key);
        if (substr_count($key, '/') > 1 && ! isset($this->knownDirs[$parent])) {
            $this->ensureDir($parent, $actor);
        }
        $disk = $this->storage->files();
        if (! $disk->directoryExists($key)) {
            $disk->makeDirectory($key);
            $this->index->recordCreate($key, null, WriteActor::fromUsername($actor), WriteKind::Create);
        }
        $this->knownDirs[$key] = true;
    }

    public function putFromFile(string $key, string $tmpPath, string $actor): void
    {
        $this->ensureDir(dirname($key), $actor);
        $disk = $this->storage->files();
        $sha = (string) hash_file('sha256', $tmpPath);
        $who = WriteActor::fromUsername($actor);
        $stream = Storage::build(['driver' => 'local', 'root' => dirname($tmpPath)])->readStream(basename($tmpPath));
        if ($stream === null) {
            throw new \RuntimeException('Could not read the downloaded file.');
        }
        try {
            if ($disk->fileExists($key)) {
                $this->index->recordBeforeVersionedWrite($key, $who, WriteKind::Outside);
                $disk->writeStream($key, $stream);
                $this->index->recordContentWrite($key, $sha, $who, WriteKind::Outside);
            } else {
                $disk->writeStream($key, $stream);
                $this->index->recordCreate($key, $sha, $who, WriteKind::Create);
            }
        } finally {
            if (is_resource($stream)) {
                fclose($stream);
            }
        }
    }
}
