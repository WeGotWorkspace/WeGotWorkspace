<?php

declare(strict_types=1);

namespace App\Services\Versions;

/**
 * Linear-space Myers line diff (divide and conquer on the middle snake), with
 * an edit cap and a time budget (Epic #2399, ported from the store spike).
 *
 * Lines are interned to int ids before comparing. Memory is O(N + M) for the
 * ids plus O(cap) for the two V arrays of the current middle-snake search; no
 * trace is kept. Time is O((N + M) * D).
 *
 * {@see script()} returns the spec's edit script, or null when the edit
 * distance passes the cap, the time budget runs out, or either side is over
 * the byte limit: the caller then stores a keyframe. The TS port in
 * packages/apps/src/lib/versions/line-diff.ts must produce the same scripts;
 * tests/fixtures/versions/line-diff-vectors.json holds the shared vectors.
 */
final class LineDiff
{
    /** @var list<int> */
    private array $a = [];

    /** @var list<int> */
    private array $b = [];

    /** @var list<array{int, int, int}> matched runs [aStart, bStart, length] in order */
    private array $matches = [];

    private float $deadline = 0.0;

    private int $calls = 0;

    /**
     * The reverse or forward script that turns `$base` into `$target`.
     *
     * @return array{v: 1, ops: list<array{0: 'k'|'d', 1: int}|array{0: 'i', 1: list<string>}>}|null
     */
    public static function script(
        string $base,
        string $target,
        int $maxEdits = VersionLimits::DIFF_EDIT_CAP,
        int $maxBytes = VersionLimits::MAX_DIFF_BYTES,
        int $budgetMs = VersionLimits::DIFF_BUDGET_MS,
    ): ?array {
        if (strlen($base) > $maxBytes || strlen($target) > $maxBytes) {
            return null;
        }
        // No line arrays: the lines are interned straight from the strings and
        // the intern table is dropped before the search (8 MiB in 128M).
        $self = new self;
        $ids = [];
        $starts = [];
        $self->a = self::intern($base, $ids, $starts, false);
        $self->b = self::intern($target, $ids, $starts, true);
        unset($ids);
        $hunks = $self->run($maxEdits, $budgetMs / 1000, static function (int $from, int $count) use ($target, $starts): array {
            $lines = [];
            for ($i = $from; $i < $from + $count; $i++) {
                $end = $starts[$i + 1] ?? strlen($target);
                $lines[] = substr($target, $starts[$i], $end - $starts[$i]);
            }

            return $lines;
        });
        if ($hunks === null || self::editCount($hunks) > $maxEdits) {
            return null;
        }

        return EditScript::fromHunks($hunks, count($self->a));
    }

    /**
     * Hunks against the old lines: [oldStart, deleteCount, insertLines].
     *
     * @param  list<string>  $old
     * @param  list<string>  $new
     * @return list<array{int, int, list<string>}>|null
     */
    public static function hunks(array $old, array $new, int $maxEdits, float $budgetSeconds): ?array
    {
        $self = new self;
        $ids = [];
        foreach ($old as $line) {
            $self->a[] = $ids[$line] ??= count($ids);
        }
        foreach ($new as $line) {
            $self->b[] = $ids[$line] ??= count($ids);
        }
        unset($ids);

        return $self->run($maxEdits, $budgetSeconds, static fn (int $from, int $count): array => array_slice($new, $from, $count));
    }

    /**
     * Line ids of `$content`, split as {@see EditScript::lines()} does.
     *
     * @param  array<string, int>  $ids
     * @param  list<int>  $starts  gets the byte offset of every line when `$withStarts`
     * @return list<int>
     */
    private static function intern(string $content, array &$ids, array &$starts, bool $withStarts): array
    {
        $out = [];
        $pos = 0;
        $len = strlen($content);
        while ($pos < $len) {
            $nl = strpos($content, "\n", $pos);
            $end = $nl === false ? $len : $nl + 1;
            $out[] = $ids[substr($content, $pos, $end - $pos)] ??= count($ids);
            if ($withStarts) {
                $starts[] = $pos;
            }
            $pos = $end;
        }

        return $out;
    }

    /**
     * @param  \Closure(int, int): list<string>  $newLines
     * @return list<array{int, int, list<string>}>|null
     */
    private function run(int $maxEdits, float $budgetSeconds, \Closure $newLines): ?array
    {
        $this->deadline = hrtime(true) / 1e9 + $budgetSeconds;
        try {
            $this->solve(0, count($this->a), 0, count($this->b), $maxEdits);
        } catch (LineDiffOverBudget) {
            return null;
        }

        return $this->collect($newLines);
    }

    /**
     * Number of deleted plus inserted lines.
     *
     * @param  list<array{int, int, list<string>}>  $hunks
     */
    public static function editCount(array $hunks): int
    {
        $d = 0;
        foreach ($hunks as [, $del, $ins]) {
            $d += $del + count($ins);
        }

        return $d;
    }

    private function solve(int $aLo, int $aHi, int $bLo, int $bHi, int $dBound): void
    {
        $a = $this->a;
        $b = $this->b;
        $start = $aLo;
        $bStart = $bLo;
        while ($aLo < $aHi && $bLo < $bHi && $a[$aLo] === $b[$bLo]) {
            $aLo++;
            $bLo++;
        }
        if ($aLo > $start) {
            $this->matches[] = [$start, $bStart, $aLo - $start];
        }
        $end = $aHi;
        while ($aLo < $aHi && $bLo < $bHi && $a[$aHi - 1] === $b[$bHi - 1]) {
            $aHi--;
            $bHi--;
        }
        $suffix = $end - $aHi;

        if ($aLo < $aHi && $bLo < $bHi) {
            [$x, $y, $u, $v, $d] = $this->middleSnake($aLo, $aHi, $bLo, $bHi, $dBound);
            $this->solve($aLo, $x, $bLo, $y, $d);
            if ($u > $x) {
                $this->matches[] = [$x, $y, $u - $x];
            }
            $this->solve($u, $aHi, $v, $bHi, $d);
        }

        if ($suffix > 0) {
            $this->matches[] = [$aHi, $bHi, $suffix];
        }
    }

    /**
     * The middle snake of the shortest edit path: [x, y, u, v, halfD], where
     * (x, y)–(u, v) is the snake in absolute coordinates and halfD bounds the
     * edit distance of either half.
     *
     * @return array{int, int, int, int, int}
     */
    private function middleSnake(int $aLo, int $aHi, int $bLo, int $bHi, int $dBound): array
    {
        if ((++$this->calls & 63) === 0 && hrtime(true) / 1e9 > $this->deadline) {
            throw new LineDiffOverBudget;
        }
        $a = $this->a;
        $b = $this->b;
        $n = $aHi - $aLo;
        $m = $bHi - $bLo;
        $delta = $n - $m;
        $odd = ($delta & 1) !== 0;
        $lim = min(intdiv($n + $m + 1, 2), intdiv($dBound + 1, 2));
        $off = $lim + 1;
        $vf = array_fill(0, 2 * $lim + 3, 0);
        $vb = $vf;

        for ($d = 0; $d <= $lim; $d++) {
            if (($d & 255) === 255 && hrtime(true) / 1e9 > $this->deadline) {
                throw new LineDiffOverBudget;
            }
            for ($k = -$d; $k <= $d; $k += 2) {
                if ($k === -$d || ($k !== $d && $vf[$off + $k - 1] < $vf[$off + $k + 1])) {
                    $x = $vf[$off + $k + 1];
                } else {
                    $x = $vf[$off + $k - 1] + 1;
                }
                $y = $x - $k;
                $sx = $x;
                while ($x < $n && $y < $m && $a[$aLo + $x] === $b[$bLo + $y]) {
                    $x++;
                    $y++;
                }
                $vf[$off + $k] = $x;
                if ($odd) {
                    $kr = $delta - $k;
                    if ($kr >= 1 - $d && $kr <= $d - 1 && $x + $vb[$off + $kr] >= $n) {
                        return [$aLo + $sx, $bLo + $sx - $k, $aLo + $x, $bLo + $y, $d];
                    }
                }
            }
            for ($k = -$d; $k <= $d; $k += 2) {
                if ($k === -$d || ($k !== $d && $vb[$off + $k - 1] < $vb[$off + $k + 1])) {
                    $x = $vb[$off + $k + 1];
                } else {
                    $x = $vb[$off + $k - 1] + 1;
                }
                $y = $x - $k;
                $sx = $x;
                while ($x < $n && $y < $m && $a[$aHi - 1 - $x] === $b[$bHi - 1 - $y]) {
                    $x++;
                    $y++;
                }
                $vb[$off + $k] = $x;
                if (! $odd) {
                    $kf = $delta - $k;
                    if ($kf >= -$d && $kf <= $d && $n <= $vf[$off + $kf] + $x) {
                        return [$aHi - $x, $bHi - ($x - $k), $aHi - $sx, $bHi - ($sx - $k), $d];
                    }
                }
            }
        }

        throw new LineDiffOverBudget;
    }

    /**
     * @param  \Closure(int, int): list<string>  $newLines
     * @return list<array{int, int, list<string>}>
     */
    private function collect(\Closure $newLines): array
    {
        $hunks = [];
        $ai = 0;
        $bi = 0;
        $this->matches[] = [count($this->a), count($this->b), 0];
        foreach ($this->matches as [$as, $bs, $len]) {
            if ($as > $ai || $bs > $bi) {
                $hunks[] = [$ai, $as - $ai, $bs > $bi ? $newLines($bi, $bs - $bi) : []];
            }
            $ai = $as + $len;
            $bi = $bs + $len;
        }

        return $hunks;
    }
}
