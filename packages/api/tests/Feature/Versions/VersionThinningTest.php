<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Models\FileVersion;
use App\Services\Versions\VersionThinning;
use Illuminate\Support\Carbon;
use Tests\TestCase;

/** spec § Thinning (Epic #2399): 24 h all, hourly to 7 days, daily after. */
final class VersionThinningTest extends TestCase
{
    private Carbon $now;

    private int $seq = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $this->now = Carbon::parse('2026-11-30 12:00:00', 'UTC');
    }

    public function test_the_last_day_is_kept_whole(): void
    {
        $versions = [$this->at('-23 hours'), $this->at('-23 hours +1 minute'), $this->at('-1 minute')];

        $this->assertSame([], $this->ids(VersionThinning::select($versions, $this->now, [])));
    }

    public function test_the_last_of_each_hour_is_kept_up_to_a_week(): void
    {
        $a = $this->at('-2 days 10:05');
        $b = $this->at('-2 days 10:40');
        $c = $this->at('-2 days 10:59');
        $d = $this->at('-2 days 11:01');
        $top = $this->at('-1 minute');

        $this->assertSame($this->ids([$a, $b]), $this->ids(VersionThinning::select([$d, $c, $top, $b, $a], $this->now, [])));
    }

    public function test_the_last_of_each_day_is_kept_after_a_week(): void
    {
        $a = $this->at('-10 days 08:00');
        $b = $this->at('-10 days 17:00');
        $c = $this->at('-9 days 08:00');
        $top = $this->at('-1 minute');

        $this->assertSame($this->ids([$a]), $this->ids(VersionThinning::select([$a, $b, $c, $top], $this->now, [])));
    }

    public function test_named_labelled_pending_and_merge_target_versions_are_never_thinned(): void
    {
        $named = $this->at('-10 days 01:00', name: 'Sent to client');
        $labelled = [];
        foreach (FileVersion::KEPT_LABELS as $i => $label) {
            $labelled[] = $this->at('-10 days 0'.($i + 2).':00', label: $label);
        }
        $pending = $this->at('-10 days 09:00', pending: true);
        $target = $this->at('-10 days 10:00');
        $plain = $this->at('-10 days 11:00');
        $last = $this->at('-10 days 12:00');

        $drop = VersionThinning::select([$named, ...$labelled, $pending, $target, $plain, $last], $this->now, [$target->version_id => true]);

        $this->assertSame($this->ids([$plain]), $this->ids($drop));
    }

    public function test_the_top_of_the_storage_chain_is_never_thinned(): void
    {
        // A sealed batch tip can carry an older effective time than the top seq.
        $top = $this->at('-10 days 08:00');
        $top->seq = 99;
        $later = $this->at('-10 days 09:00');

        $this->assertSame([], $this->ids(VersionThinning::select([$top, $later], $this->now, [])));
    }

    public function test_a_batch_is_capped_and_starts_with_the_oldest(): void
    {
        $versions = [];
        for ($m = 0; $m < 10; $m++) {
            $versions[] = $this->at('-3 days 10:'.str_pad((string) $m, 2, '0', STR_PAD_LEFT));
        }

        $this->assertSame($this->ids(array_slice($versions, 0, 4)), $this->ids(VersionThinning::select(array_reverse($versions), $this->now, [], 4)));
    }

    private function at(string $relative, ?string $name = null, ?string $label = null, bool $pending = false): FileVersion
    {
        $version = new FileVersion;
        $version->version_id = sprintf('V%04d', ++$this->seq);
        $version->seq = $this->seq;
        $version->kind = FileVersion::KIND_KEYFRAME;
        $version->name = $name;
        $version->label = $label;
        $version->pending_merge = $pending;
        $version->effective_time = $this->now->copy()->modify($relative);

        return $version;
    }

    /**
     * @param  list<FileVersion>  $versions
     * @return list<string>
     */
    private function ids(array $versions): array
    {
        return array_map(static fn (FileVersion $v): string => (string) $v->version_id, $versions);
    }
}
