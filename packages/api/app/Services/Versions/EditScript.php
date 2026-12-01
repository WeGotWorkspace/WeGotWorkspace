<?php

declare(strict_types=1);

namespace App\Services\Versions;

/**
 * The line edit script shared by PHP and TS (spec § Edit script format):
 * `{"v":1,"ops":[["k",n],["d",n],["i",["line\n",…]]]}`. Content is split
 * after every LF with terminators kept; a final segment without LF is a line
 * without a terminator; an empty file has zero lines.
 *
 * Storage is the JSON raw-deflated at level 6; the wire carries plain JSON.
 */
final class EditScript
{
    /** @return list<string> */
    public static function lines(string $content): array
    {
        if ($content === '') {
            return [];
        }
        $out = [];
        $pos = 0;
        $len = strlen($content);
        while ($pos < $len) {
            $nl = strpos($content, "\n", $pos);
            if ($nl === false) {
                $out[] = substr($content, $pos);
                break;
            }
            $out[] = substr($content, $pos, $nl - $pos + 1);
            $pos = $nl + 1;
        }

        return $out;
    }

    /**
     * @param  list<array{int, int, list<string>}>  $hunks
     * @return array{v: 1, ops: list<array{0: 'k'|'d', 1: int}|array{0: 'i', 1: list<string>}>}
     */
    public static function fromHunks(array $hunks, int $baseLineCount): array
    {
        $ops = [];
        $count = static function (string $type, int $n) use (&$ops): void {
            $last = count($ops) - 1;
            if ($last >= 0 && $ops[$last][0] === $type) {
                $ops[$last][1] += $n;

                return;
            }
            $ops[] = [$type, $n];
        };
        $pos = 0;
        foreach ($hunks as [$start, $del, $ins]) {
            if ($start > $pos) {
                $count('k', $start - $pos);
            }
            if ($del > 0) {
                $count('d', $del);
            }
            if ($ins !== []) {
                $last = count($ops) - 1;
                if ($last >= 0 && $ops[$last][0] === 'i' && is_array($ops[$last][1])) {
                    $ops[$last][1] = [...$ops[$last][1], ...$ins];
                } else {
                    $ops[] = ['i', $ins];
                }
            }
            $pos = $start + $del;
        }
        if ($baseLineCount > $pos) {
            $count('k', $baseLineCount - $pos);
        }

        /** @var list<array{0: 'k'|'d', 1: int}|array{0: 'i', 1: list<string>}> $ops */
        return ['v' => 1, 'ops' => $ops];
    }

    /**
     * Applies a script strictly: positive integer counts, non-empty inserts of
     * non-empty lines, LF only at a line's end, only the last result line
     * without LF, no two adjacent ops of one type, every base line consumed.
     * Stops as soon as the output passes `$maxOutputBytes`.
     *
     * @throws InvalidEditScript
     */
    public static function apply(string $base, mixed $script, int $maxOutputBytes = PHP_INT_MAX): string
    {
        if (! is_array($script) || ($script['v'] ?? null) !== 1 || ! is_array($script['ops'] ?? null) || ! array_is_list($script['ops'])) {
            throw new InvalidEditScript('The script header is not {"v":1,"ops":[…]}.');
        }
        $a = self::lines($base);
        $n = count($a);
        $out = '';
        $pos = 0;
        $prev = null;
        $endedWithoutLf = false;
        foreach ($script['ops'] as $op) {
            if (! is_array($op) || ! array_is_list($op) || count($op) !== 2 || ! in_array($op[0], ['k', 'd', 'i'], true)) {
                throw new InvalidEditScript('An op is not k, d or i.');
            }
            if ($op[0] === $prev) {
                throw new InvalidEditScript('Two adjacent ops have the same type.');
            }
            $prev = $op[0];
            if ($op[0] === 'i') {
                if (! is_array($op[1]) || $op[1] === [] || ! array_is_list($op[1])) {
                    throw new InvalidEditScript('An insert carries no lines.');
                }
                foreach ($op[1] as $line) {
                    if ($endedWithoutLf) {
                        throw new InvalidEditScript('A line follows a line without LF.');
                    }
                    if (! is_string($line) || $line === '') {
                        throw new InvalidEditScript('An inserted line is empty.');
                    }
                    $lf = strpos($line, "\n");
                    if ($lf !== false && $lf !== strlen($line) - 1) {
                        throw new InvalidEditScript('An inserted line has LF inside it.');
                    }
                    $endedWithoutLf = $lf === false;
                    $out .= $line;
                }
                self::assertSize($out, $maxOutputBytes);

                continue;
            }
            if (! is_int($op[1]) || $op[1] < 1) {
                throw new InvalidEditScript('A count is not a positive integer.');
            }
            if ($pos + $op[1] > $n) {
                throw new InvalidEditScript('A count runs past the end of the base.');
            }
            if ($op[0] === 'k') {
                if ($endedWithoutLf) {
                    throw new InvalidEditScript('A line follows a line without LF.');
                }
                for ($i = $pos; $i < $pos + $op[1]; $i++) {
                    $out .= $a[$i];
                }
                $endedWithoutLf = ! str_ends_with($a[$pos + $op[1] - 1], "\n");
                self::assertSize($out, $maxOutputBytes);
            }
            $pos += $op[1];
        }
        if ($pos !== $n) {
            throw new InvalidEditScript('The script does not consume every base line.');
        }

        return $out;
    }

    /**
     * Raw deflate of the JSON, level 6 (storage encoding).
     *
     * @param  array<string, mixed>  $script
     */
    public static function encode(array $script): string
    {
        $deflated = gzdeflate(json_encode($script, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), 6);
        if ($deflated === false) {
            throw new \RuntimeException('Could not deflate an edit script.');
        }

        return $deflated;
    }

    /** @throws InvalidEditScript */
    public static function decode(string $stored): mixed
    {
        $json = @gzinflate($stored);
        if ($json === false) {
            throw new InvalidEditScript('A stored script does not inflate.');
        }
        try {
            return json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new InvalidEditScript('A stored script is not JSON.');
        }
    }

    private static function assertSize(string $out, int $max): void
    {
        if (strlen($out) > $max) {
            throw InvalidEditScript::tooLarge();
        }
    }
}
