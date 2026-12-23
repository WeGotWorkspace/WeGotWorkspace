<?php

declare(strict_types=1);

namespace Tests\Architecture;

use FilesystemIterator;
use PHPUnit\Framework\TestCase;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use SplFileInfo;

/**
 * No query searches inside raw calendar or card data (#3036).
 *
 * `calendardata` and `carddata` hold whole iCalendar and vCard files. A
 * `LIKE` on them reads every blob, gets slower as data grows, and stops
 * working once the column is encrypted. Look things up in a column or table
 * filled from the parsed data instead, such as CalendarObjectFacts or
 * CardKindIndex.
 */
final class NoTextScanOnDavDataTest extends TestCase
{
    private const ISSUE = 'https://github.com/WeGotWorkspace/wegotworkspace/issues/3036';

    /** `where('calendardata', 'like', …)`, `orWhere("carddata", 'not like', …)` */
    private const BUILDER_PATTERN = '/[\'"](?:[a-z_]+\.)?(?:calendardata|carddata)[\'"]\s*,\s*[\'"](?:not\s+)?i?like[\'"]/i';

    /** `whereRaw('calendardata LIKE ?')`, `o.carddata ILIKE …` */
    private const RAW_PATTERN = '/\b(?:calendardata|carddata)\s+(?:not\s+)?i?like\b/i';

    public function test_no_query_searches_inside_raw_calendar_or_card_data(): void
    {
        $offenders = [];
        foreach ($this->phpFiles(dirname(__DIR__, 2).'/app') as $path) {
            $source = (string) file_get_contents($path);
            foreach (preg_split('/\R/', $source) ?: [] as $index => $line) {
                if (preg_match(self::BUILDER_PATTERN, $line) === 1 || preg_match(self::RAW_PATTERN, $line) === 1) {
                    $offenders[] = substr($path, strlen(dirname(__DIR__, 2)) + 1).':'.($index + 1);
                }
            }
        }

        $this->assertSame(
            [],
            $offenders,
            "These lines search inside calendardata or carddata:\n  "
                .implode("\n  ", $offenders)
                ."\nUse a column or table filled from the parsed data instead; see ".self::ISSUE
        );
    }

    public function test_the_patterns_catch_the_query_shapes_they_guard(): void
    {
        foreach ([
            "->where('calendardata', 'like', '%BEGIN:VALARM%')",
            "->orWhere('carddata', 'like', '%'.\$marker.'%')",
            "->where('o.calendardata', 'not like', '%x%')",
        ] as $line) {
            $this->assertSame(1, preg_match(self::BUILDER_PATTERN, $line), $line);
        }
        foreach ([
            "->whereRaw(\"calendardata LIKE ? ESCAPE '!'\", [\$pattern])",
            "->whereRaw('o.carddata ilike ?')",
        ] as $line) {
            $this->assertSame(1, preg_match(self::RAW_PATTERN, $line), $line);
        }
        foreach ([
            "->where('c.components', 'like', '%VTODO%')",
            "->get(['uri', 'carddata'])",
            '// calendardata is parsed below',
        ] as $line) {
            $this->assertSame(0, preg_match(self::BUILDER_PATTERN, $line) + preg_match(self::RAW_PATTERN, $line), $line);
        }
    }

    /**
     * @return list<string>
     */
    private function phpFiles(string $root): array
    {
        $files = [];
        $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS));
        foreach ($iterator as $file) {
            if ($file instanceof SplFileInfo && $file->isFile() && $file->getExtension() === 'php') {
                $files[] = $file->getPathname();
            }
        }
        sort($files);

        return $files;
    }
}
