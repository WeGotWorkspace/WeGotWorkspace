<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Models\FileVersion;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Versions\CheckpointBatch;
use App\Services\Versions\LineDiff;
use App\Services\Versions\VersionCheckpoints;
use App\Services\Versions\VersionContent;
use App\Services\Versions\VersionMaintenance;
use App\Services\Versions\VersionRecorder;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use Illuminate\Support\Str;
use PHPUnit\Framework\Attributes\DataProvider;

/**
 * Seeded random histories through the real recorder, deferred step and
 * thinning (ported from the spike's bench/fuzz.php, Epic #2399): collab
 * saves, outside writes, disk changes outside WGW, named versions, time
 * travel across the head window, the hourly and the daily buckets, and
 * offline checkpoint batches on any sealed version. After
 * every maintenance run each sealed version still rebuilds to the bytes it
 * was sealed with, and a version id never changes its content.
 */
final class FileVersionStoreFuzzTest extends VersionHistoryTestCase
{
    private const DOCUMENTS = 4;

    private const STEPS = 40;

    private const ALPHABETS = [
        ['a', 'b', 'c'],
        ['', 'x', 'y', '  ', "\t"],
        ['één', '🙂', 'naïve', 'a,b,"c"', '0', '00', '1e3', '-1'],
        null,
    ];

    /** @return array<string, array{int}> */
    public static function seeds(): array
    {
        // VERSIONS_FUZZ_SEEDS=200 runs a longer local soak.
        $count = max(3, (int) getenv('VERSIONS_FUZZ_SEEDS'));
        $seeds = [];
        for ($seed = 1; $seed <= $count; $seed++) {
            $seeds['seed '.$seed] = [$seed];
        }

        return $seeds;
    }

    #[DataProvider('seeds')]
    public function test_random_histories_rebuild_every_version(int $seed): void
    {
        mt_srand($seed);
        $actor = new WriteActor('alice');
        $folded = 0;
        $deltas = 0;
        for ($doc = 0; $doc < self::DOCUMENTS; $doc++) {
            $key = 'users/alice/fuzz-'.$seed.'-'.$doc.'.txt';
            // Document 0 is large enough that deltas beat keyframes (the 50 % rule).
            $alphabet = $doc === 0 ? null : self::ALPHABETS[mt_rand(0, count(self::ALPHABETS) - 1)];
            $separator = mt_rand(0, 3) === 0 ? "\r\n" : "\n";
            $lines = array_map(static fn (): string => self::line($alphabet), range(1, $doc === 0 ? 400 : mt_rand(1, 120)));
            $written = [];
            $content = implode($separator, $lines);
            $written[hash('sha256', $content)] = true;
            $this->files()->put($key, $content);
            $id = (string) app(FileNodeIndexService::class)->recordCreate($key, hash('sha256', $content), $actor, WriteKind::Create)?->node_id;
            $this->assertNotSame('', $id);
            /** @var array<string, string> $sealed version id → sha256 when first seen sealed */
            $sealed = [];
            $diskChanged = false;

            for ($step = 0; $step < self::STEPS; $step++) {
                $this->travel([1, 5, 30, 61, 90, 400, 3_700, 2 * 86_400, 9 * 86_400][mt_rand(0, 8)])->seconds();
                $action = mt_rand(0, 19);
                if ($action === 0) {
                    app(VersionRecorder::class)->sealCurrent($this->liveNode($key));
                    FileVersion::query()->where('document_id', $id)->whereNotNull('seq')->orderByDesc('seq')->first()?->update(['name' => 'Named '.$step]);
                } elseif ($action === 19 && ($base = $this->randomSealed($id)) !== null) {
                    // Offline checkpoints from an older or the newest sealed version, inserted below the top.
                    foreach ($this->uploadCheckpoints($key, $base, $alphabet, $separator) as $sha) {
                        $written[$sha] = true;
                    }
                } elseif ($action <= 2) {
                    $this->runDeferred();
                    app(VersionMaintenance::class)->run($id);
                } else {
                    $lines = self::mutate($lines, $alphabet);
                    $content = implode($separator, $lines);
                    $written[hash('sha256', $content)] = true;
                    $diskChanged = $action === 3;
                    $this->write($key, $content, $actor, match (true) {
                        $action === 3 => null, // on disk, outside WGW: the next write finds the drift
                        $action <= 6 => WriteKind::Outside,
                        default => WriteKind::Collab,
                    });
                }
                if ($step % 8 === 7 || $step === self::STEPS - 1) {
                    $this->runDeferred();
                    $this->assertHistory($id, $written, $sealed, $seed, $step, $diskChanged);
                    $deltas += FileVersion::query()->where('document_id', $id)->where('kind', FileVersion::KIND_DELTA)->count();
                }
            }
            // A burst of saves a minute apart: one daily bucket once it is old.
            for ($burst = 0; $burst < 4; $burst++) {
                $this->travel(61)->seconds();
                $content .= "\nburst ".$burst;
                $written[hash('sha256', $content)] = true;
                $this->write($key, $content, $actor, WriteKind::Collab);
            }
            $this->travel(30)->days();
            $this->write($key, $content."\nlast", $actor, WriteKind::Outside);
            $written[hash('sha256', $content."\nlast")] = true;
            $this->runDeferred();
            app(VersionMaintenance::class)->run($id);
            $this->assertHistory($id, $written, $sealed, $seed, self::STEPS);
            $this->assertGreaterThan(1, count($sealed));
            $folded += count($sealed) - FileVersion::query()->where('document_id', $id)->whereNotNull('seq')->count();
        }
        // The run exercised the deferred step and thinning, not only keyframes.
        $this->assertGreaterThan(0, $deltas);
        $this->assertGreaterThan(0, $folded);
    }

    /**
     * @param  array<string, true>  $written
     * @param  array<string, string>  $sealed
     */
    private function assertHistory(string $id, array $written, array &$sealed, int $seed, int $step, bool $diskChanged = false): void
    {
        $reader = app(VersionContent::class);
        $rows = $this->versionsOf($id);
        $seqs = [];
        foreach ($rows as $version) {
            if ($version->isOpen() && $diskChanged) {
                // The head is the file; the next write stores the change as after_gap.
                continue;
            }
            $text = $reader->of($version);
            $sha = hash('sha256', $text);
            $where = "seed $seed step $step version $version->version_id";
            $this->assertSame($version->content_sha256, $sha, $where);
            $this->assertArrayHasKey($sha, $written, $where.' holds bytes that were never written');
            if ($version->isOpen()) {
                continue;
            }
            $seqs[] = $version->seq;
            $this->assertSame($sealed[$version->version_id] ?? $sha, $sha, $where.' changed its content');
            $sealed[$version->version_id] = $sha;
        }
        $this->assertSame(count($seqs), count(array_unique($seqs)), "seed $seed step $step: duplicate seq");
        $this->assertLessThanOrEqual(1, count(array_filter($rows, static fn (FileVersion $v): bool => $v->isOpen())));
    }

    private function randomSealed(string $id): ?FileVersion
    {
        $sealed = FileVersion::query()->where('document_id', $id)->whereNotNull('seq')->orderBy('seq')->get()->all();

        return $sealed === [] ? null : $sealed[mt_rand(0, count($sealed) - 1)];
    }

    /**
     * @param  list<string>|null  $alphabet
     * @return list<string> the sha256 of every checkpoint stored
     */
    private function uploadCheckpoints(string $key, FileVersion $base, ?array $alphabet, string $separator): array
    {
        $previous = app(VersionContent::class)->of($base);
        $lines = explode($separator, $previous);
        $checkpoints = [];
        $shas = [];
        for ($i = mt_rand(1, 3); $i > 0; $i--) {
            $lines = self::mutate($lines, $alphabet);
            $text = implode($separator, $lines);
            $checkpoints[] = [
                'checkpointId' => (string) Str::ulid(),
                'clientTime' => now()->subSeconds(mt_rand(0, 3_600))->toIso8601ZuluString(),
                'sha256' => $shas[] = hash('sha256', $text),
                'script' => LineDiff::script($previous, $text),
            ];
            $previous = $text;
        }
        $node = $this->liveNode($key);
        $batch = CheckpointBatch::parse((string) json_encode([
            'nodeId' => (string) $node->node_id,
            'baseVersionId' => (string) $base->version_id,
            'baseSha256' => (string) $base->content_sha256,
            'checkpoints' => $checkpoints,
        ]));
        $ids = app(VersionCheckpoints::class)->upload($node, 'alice', $batch);
        $this->assertCount(count($checkpoints), $ids);

        return $shas;
    }

    private function write(string $key, string $content, WriteActor $actor, ?WriteKind $kind): void
    {
        if ($kind === null) {
            $this->files()->put($key, $content);

            return;
        }
        $index = app(FileNodeIndexService::class);
        $index->recordBeforeVersionedWrite($key, $actor, $kind);
        $this->files()->put($key, $content);
        $index->recordContentWrite($key, hash('sha256', $content), $actor, $kind, $content);
    }

    /** @param  list<string>|null  $alphabet */
    private static function line(?array $alphabet): string
    {
        return $alphabet === null ? substr(md5((string) mt_rand()), 0, mt_rand(0, 8)) : $alphabet[mt_rand(0, count($alphabet) - 1)];
    }

    /**
     * @param  list<string>  $l
     * @param  list<string>|null  $alphabet
     * @return list<string>
     */
    private static function mutate(array $l, ?array $alphabet): array
    {
        $n = count($l);
        switch (mt_rand(0, 11)) {
            case 0: case 1: case 2:
                for ($k = mt_rand(1, 4); $k > 0 && $n > 0; $k--) {
                    $l[mt_rand(0, $n - 1)] = self::line($alphabet);
                }
                break;
            case 3: case 4:
                array_splice($l, mt_rand(0, $n), 0, array_map(static fn (): string => self::line($alphabet), range(1, mt_rand(1, 8))));
                break;
            case 5:
                if ($n > 0) {
                    array_splice($l, mt_rand(0, $n - 1), mt_rand(1, 8));
                }
                break;
            case 6:
                if ($n > 2) {
                    $block = array_splice($l, mt_rand(0, $n - 1), mt_rand(1, max(1, intdiv($n, 3))));
                    array_splice($l, mt_rand(0, count($l)), 0, $block);
                }
                break;
            case 7:
                sort($l);
                break;
            case 8:
                $l = array_reverse($l);
                break;
            case 9:
                if ($n > 0) {
                    array_splice($l, mt_rand(0, $n), 0, array_slice($l, mt_rand(0, $n - 1), mt_rand(1, 10)));
                }
                break;
            case 10:
                $l = mt_rand(0, 1) === 1 ? [''] : array_map(static fn (): string => self::line($alphabet), range(1, mt_rand(1, 40)));
                break;
            default:
                if ($n > 0) {
                    $l[mt_rand(0, $n - 1)] .= self::line($alphabet);
                }
        }

        return $l === [] ? [''] : array_values($l);
    }
}
