<?php

declare(strict_types=1);

// Realistic-ish test data. Docs Markdown keeps a paragraph on one line (as Docs serialises it), so one typed
// character changes a whole line. Sheets are .ycsv: frontmatter + header + CSV rows with repeated formulas.

const WORDS = ['de', 'het', 'een', 'project', 'klant', 'offerte', 'planning', 'we', 'moeten', 'nog', 'voor', 'vrijdag',
    'budget', 'team', 'overleg', 'document', 'versie', 'afspraak', 'levering', 'factuur', 'review', 'concept', 'en',
    'met', 'naar', 'deze', 'week', 'status', 'actie', 'punt', 'besluit', 'risico', 'scope', 'sprint', 'release'];

function words(int $n): string
{
    $w = [];
    for ($i = 0; $i < $n; ++$i) {
        $w[] = WORDS[mt_rand(0, count(WORDS) - 1)];
    }

    return ucfirst(implode(' ', $w)) . '.';
}

function mdBlock(): array
{
    $r = mt_rand(0, 99);
    if ($r < 8) {
        return ['', '## ' . ucfirst(words(mt_rand(2, 6))), ''];
    }
    if ($r < 25) {
        $out = [];
        for ($i = mt_rand(2, 6); $i > 0; --$i) {
            $out[] = '- ' . words(mt_rand(4, 16));
        }

        return [...$out, ''];
    }
    if ($r < 28) {
        return ['| Taak | Wie | Status |', '| --- | --- | --- |', '| ' . words(3) . ' | Anna | open |', '| ' . words(4) . ' | Bram | klaar |', ''];
    }
    $p = [];
    for ($i = mt_rand(1, 5); $i > 0; --$i) {
        $p[] = words(mt_rand(6, 24));
    }

    return [implode(' ', $p), ''];
}

/** @return list<string> */
function mdLines(int $bytes): array
{
    $lines = ['# ' . ucfirst(words(4)), ''];
    $size = 0;
    while ($size < $bytes) {
        foreach (mdBlock() as $l) {
            $lines[] = $l;
            $size += strlen($l) + 1;
        }
    }

    return $lines;
}

const CLIENTS = ['Bakkerij de Vries', 'Jansen BV', 'Studio Noord', 'Gemeente Utrecht', 'Van Dijk Advies', 'Koffiebar 42', 'Atelier Zuid', 'Peters & Co'];
const PRODUCTS = ['Consult', 'Licentie', 'Support', 'Training', 'Hosting', 'Ontwerp', 'Workshop'];

function ycsvRow(int $i): string
{
    $client = CLIENTS[mt_rand(0, count(CLIENTS) - 1)];

    return sprintf('INV-%06d,2026-%02d-%02d,%s,%s,%d,%.2f,=@aantal*@prijs,%s', $i, mt_rand(1, 12), mt_rand(1, 28),
        str_contains($client, '&') ? '"' . $client . '"' : $client, PRODUCTS[mt_rand(0, count(PRODUCTS) - 1)],
        mt_rand(1, 40), mt_rand(100, 250000) / 100, mt_rand(0, 3) === 0 ? '' : words(mt_rand(1, 5)));
}

/** @return list<string> */
function ycsvLines(int $rows): array
{
    $lines = ['---', 'ycsv_version: 1', 'header: true', 'columns:', '  - ref: nummer', '  - ref: datum', '    type: date',
        '  - ref: klant', '  - ref: product', '  - ref: aantal', '    type: number', '  - ref: prijs', '    type: currency',
        '    currency: EUR', '  - ref: totaal', '    type: currency', '    currency: EUR', '  - ref: notitie', '---',
        'nummer,datum,klant,product,aantal,prijs,totaal,notitie'];
    for ($i = 1; $i <= $rows; ++$i) {
        $lines[] = ycsvRow($i);
    }
    $lines[] = ''; // trailing newline

    return $lines;
}

function bodyStart(array $lines): int
{
    $i = array_search('nummer,datum,klant,product,aantal,prijs,totaal,notitie', $lines, true);

    return $i === false ? 0 : $i + 1;
}

function editLine(string $line, bool $sheet): string
{
    if ($sheet) {
        $cells = str_getcsv($line, ',', '"', '');
        if (count($cells) < 8) {
            return ycsvRow(mt_rand(1, 999999));
        }
        $c = mt_rand(4, 7);
        $cells[$c] = $c === 7 ? words(mt_rand(1, 4)) : (string) mt_rand(1, 999);

        return implode(',', array_map(fn ($v) => str_contains($v, ',') || str_contains($v, '&') ? '"' . $v . '"' : $v, $cells));
    }
    if ($line === '') {
        return words(mt_rand(4, 12));
    }
    $pos = mt_rand(0, strlen($line));

    return substr($line, 0, $pos) . ' ' . WORDS[mt_rand(0, count(WORDS) - 1)] . substr($line, $pos);
}

/**
 * Applies an edit pattern. Patterns: few, scattered, insert, move, sort, paste.
 *
 * @param list<string> $lines
 *
 * @return list<string>
 */
function editPattern(array $lines, string $pattern, bool $sheet): array
{
    $lo = $sheet ? bodyStart($lines) : 2;
    $hi = count($lines) - ($sheet ? 1 : 0); // keep the trailing ''
    $n = $hi - $lo;
    $pick = fn () => mt_rand($lo, $hi - 1);
    switch ($pattern) {
        case 'few':
            for ($k = 0; $k < 3; ++$k) {
                $i = $pick();
                $lines[$i] = editLine($lines[$i], $sheet);
            }

            return $lines;
        case 'scattered':
            for ($k = 0, $c = $sheet ? 50 : 20; $k < $c; ++$k) {
                $i = $pick();
                $lines[$i] = editLine($lines[$i], $sheet);
            }

            return $lines;
        case 'insert':
            for ($k = 0; $k < 20; ++$k) {
                array_splice($lines, $pick(), 0, [$sheet ? ycsvRow(mt_rand(1, 999999)) : words(mt_rand(6, 30))]);
            }
            for ($k = 0; $k < 5; ++$k) {
                array_splice($lines, $pick(), 1);
            }

            return $lines;
        case 'move':
            $len = min(200, intdiv($n, 4));
            $from = mt_rand($lo, $hi - $len);
            $block = array_splice($lines, $from, $len);
            array_splice($lines, mt_rand($lo, count($lines) - ($sheet ? 1 : 0)), 0, $block);

            return $lines;
        case 'sort':
            $body = array_slice($lines, $lo, $n);
            usort($body, fn ($x, $y) => strcmp(explode(',', $x)[2] ?? $x, explode(',', $y)[2] ?? $y));

            return [...array_slice($lines, 0, $lo), ...$body, ...array_slice($lines, $hi)];
        case 'paste':
            $len = min(500, max(1, intdiv($n, 10)));
            $from = mt_rand($lo, $hi - $len);
            for ($i = $from; $i < $from + $len; ++$i) {
                $lines[$i] = $sheet ? ycsvRow(mt_rand(1, 999999)) : words(mt_rand(6, 30));
            }

            return $lines;
    }
    throw new InvalidArgumentException($pattern);
}

/** @return array{list<string>, bool} */
function makeFile(string $kind, int $size): array
{
    return $kind === 'md' ? [mdLines($size), false] : [ycsvLines($size), true];
}
