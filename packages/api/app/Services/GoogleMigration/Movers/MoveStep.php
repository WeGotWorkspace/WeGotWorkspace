<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Models\GoogleMigrationJob;

/**
 * One bounded step of one job (#2930): the deadline, the counters and the loss list.
 * A mover reads and writes `cursor` and returns when the deadline passes; the runner saves.
 */
final class MoveStep
{
    /**
     * @var array<string, mixed>
     */
    public array $cursor;

    /**
     * @var array<string, int>
     */
    public array $counts;

    /**
     * @var list<array{item: string, reason: string}>
     */
    public array $losses;

    public function __construct(public readonly GoogleMigrationJob $job, private readonly float $deadline, public readonly string $adminEmail)
    {
        $this->cursor = $job->cursor ?? [];
        $this->counts = $job->counts ?? [];
        $this->losses = $job->losses ?? [];
    }

    public function timeLeft(): bool
    {
        return microtime(true) < $this->deadline;
    }

    public function count(string $key, int $n = 1): void
    {
        $this->counts[$key] = ($this->counts[$key] ?? 0) + $n;
    }

    public function loss(string $item, string $reason): void
    {
        if (count($this->losses) < 2000) {
            $this->losses[] = ['item' => mb_substr($item, 0, 300), 'reason' => mb_substr($reason, 0, 300)];
        } else {
            $this->count('losses_not_listed');
        }
    }

    /** Scratch file for this job (manifests too big for the cursor column). */
    public function scratch(string $name): string
    {
        $dir = storage_path('app/google-migration/job-'.$this->job->id);
        if (! is_dir($dir)) {
            mkdir($dir, 0700, true);
        }

        return $dir.'/'.$name;
    }

    /**
     * @param  array<mixed>  $data
     */
    public function putJson(string $name, array $data): void
    {
        file_put_contents($this->scratch($name), json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }

    /**
     * @return array<mixed>
     */
    public function getJson(string $name): array
    {
        $path = $this->scratch($name);
        $data = is_file($path) ? json_decode((string) file_get_contents($path), true) : null;

        return is_array($data) ? $data : [];
    }
}
