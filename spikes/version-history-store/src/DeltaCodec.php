<?php

declare(strict_types=1);

namespace Spike\VersionHistory;

/**
 * Serialises a hunk list as text and deflates it.
 *
 * Text form, one hunk after another: "start,delete,insertCount\n" followed by insertCount lines, each ending in
 * "\n". Lines come from explode("\n", $content), so they never contain "\n" themselves and implode("\n") restores
 * the content byte for byte (CRLF, trailing newline and missing trailing newline included).
 */
final class DeltaCodec
{
    /** @param list<array{int, int, list<string>}> $hunks */
    public static function encode(array $hunks, int $level = 6): string
    {
        $parts = [];
        foreach ($hunks as [$start, $del, $ins]) {
            $parts[] = $start . ',' . $del . ',' . \count($ins) . "\n";
            foreach ($ins as $line) {
                $parts[] = $line . "\n";
            }
        }

        return gzdeflate(implode('', $parts), $level);
    }

    /** @return list<array{int, int, list<string>}> */
    public static function decode(string $blob): array
    {
        $text = gzinflate($blob);
        if ($text === false) {
            throw new \UnexpectedValueException('Delta does not inflate');
        }
        $lines = explode("\n", $text);
        $hunks = [];
        $i = 0;
        $n = \count($lines) - 1; // text ends with "\n"
        while ($i < $n) {
            $head = explode(',', $lines[$i++]);
            if (\count($head) !== 3) {
                throw new \UnexpectedValueException('Bad hunk header');
            }
            $count = (int) $head[2];
            if ($i + $count > $n) {
                throw new \UnexpectedValueException('Truncated hunk');
            }
            $hunks[] = [(int) $head[0], (int) $head[1], \array_slice($lines, $i, $count)];
            $i += $count;
        }

        return $hunks;
    }

    public static function apply(string $content, string $blob): string
    {
        return implode("\n", LineDiff::apply(explode("\n", $content), self::decode($blob)));
    }
}
