<?php

declare(strict_types=1);

namespace Spike\VersionHistory;

/**
 * Linear-space Myers line diff (divide and conquer on the middle snake), with an edit cap and a time budget.
 *
 * Lines are interned to int ids before comparing. Memory is O(N + M) for the ids plus O(cap) for the two V
 * arrays of the current middle-snake search; no trace is kept. Time is O((N + M) * D).
 *
 * The result is a list of hunks against the old text: [oldStart, deleteCount, insertLines]. Null means the
 * edit distance exceeds the cap or the time budget ran out; the caller then stores a full copy.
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
     * @param list<string> $old
     * @param list<string> $new
     *
     * @return list<array{int, int, list<string>}>|null
     */
    public static function diff(array $old, array $new, int $maxEdits = 4000, float $budgetSeconds = 2.0): ?array
    {
        $self = new self();
        $ids = [];
        foreach ($old as $line) {
            $self->a[] = $ids[$line] ??= \count($ids);
        }
        foreach ($new as $line) {
            $self->b[] = $ids[$line] ??= \count($ids);
        }
        unset($ids);
        $self->deadline = hrtime(true) / 1e9 + $budgetSeconds;

        try {
            $self->solve(0, \count($self->a), 0, \count($self->b), $maxEdits);
        } catch (OverBudget) {
            return null;
        }

        return $self->hunks($new);
    }

    /**
     * Number of deleted + inserted lines in a hunk list.
     *
     * @param list<array{int, int, list<string>}> $hunks
     */
    public static function editCount(array $hunks): int
    {
        $d = 0;
        foreach ($hunks as [, $del, $ins]) {
            $d += $del + \count($ins);
        }

        return $d;
    }

    /**
     * @param list<string> $old
     * @param list<array{int, int, list<string>}> $hunks
     *
     * @return list<string>
     */
    public static function apply(array $old, array $hunks): array
    {
        $out = [];
        $pos = 0;
        $n = \count($old);
        foreach ($hunks as [$start, $del, $ins]) {
            if ($start < $pos || $start + $del > $n) {
                throw new \UnexpectedValueException('Hunk out of range');
            }
            for ($i = $pos; $i < $start; ++$i) {
                $out[] = $old[$i];
            }
            foreach ($ins as $line) {
                $out[] = $line;
            }
            $pos = $start + $del;
        }
        for ($i = $pos; $i < $n; ++$i) {
            $out[] = $old[$i];
        }

        return $out;
    }

    private function solve(int $aLo, int $aHi, int $bLo, int $bHi, int $dBound): void
    {
        $a = $this->a;
        $b = $this->b;
        $start = $aLo;
        $bStart = $bLo;
        while ($aLo < $aHi && $bLo < $bHi && $a[$aLo] === $b[$bLo]) {
            ++$aLo;
            ++$bLo;
        }
        if ($aLo > $start) {
            $this->matches[] = [$start, $bStart, $aLo - $start];
        }
        $end = $aHi;
        while ($aLo < $aHi && $bLo < $bHi && $a[$aHi - 1] === $b[$bHi - 1]) {
            --$aHi;
            --$bHi;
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
     * Finds the middle snake of the shortest edit path. Returns [x, y, u, v, halfD] where (x, y)–(u, v) is the
     * snake in absolute coordinates and halfD bounds the edit distance of either half.
     *
     * @return array{int, int, int, int, int}
     */
    private function middleSnake(int $aLo, int $aHi, int $bLo, int $bHi, int $dBound): array
    {
        if ((++$this->calls & 63) === 0 && hrtime(true) / 1e9 > $this->deadline) {
            throw new OverBudget();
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

        for ($d = 0; $d <= $lim; ++$d) {
            if (($d & 255) === 255 && hrtime(true) / 1e9 > $this->deadline) {
                throw new OverBudget();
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
                    ++$x;
                    ++$y;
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
                    ++$x;
                    ++$y;
                }
                $vb[$off + $k] = $x;
                if (!$odd) {
                    $kf = $delta - $k;
                    if ($kf >= -$d && $kf <= $d && $vf[$off + $kf] + $x >= $n) {
                        return [$aHi - $x, $bHi - ($x - $k), $aHi - $sx, $bHi - ($sx - $k), $d];
                    }
                }
            }
        }

        throw new OverBudget();
    }

    /**
     * @param list<string> $new
     *
     * @return list<array{int, int, list<string>}>
     */
    private function hunks(array $new): array
    {
        $hunks = [];
        $ai = 0;
        $bi = 0;
        $this->matches[] = [\count($this->a), \count($this->b), 0];
        foreach ($this->matches as [$as, $bs, $len]) {
            if ($as > $ai || $bs > $bi) {
                $hunks[] = [$ai, $as - $ai, $bs > $bi ? \array_slice($new, $bi, $bs - $bi) : []];
            }
            $ai = $as + $len;
            $bi = $bs + $len;
        }

        return $hunks;
    }
}

/** @internal */
final class OverBudget extends \RuntimeException
{
}
