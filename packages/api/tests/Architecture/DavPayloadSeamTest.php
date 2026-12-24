<?php

declare(strict_types=1);

namespace Tests\Architecture;

use FilesystemIterator;
use PHPUnit\Framework\TestCase;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use SplFileInfo;

/**
 * Calendar, card and scheduling data is read and written through one seam
 * (#3037), so a later change to how it is stored, such as encryption, has
 * one place to go:
 *
 * - Eloquent: the DavPayload cast on CalendarObject, Card and SchedulingObject.
 * - Sabre: WgwCalPdo (WgwCalendarBackendFactory) and WgwCardBackend.
 *
 * This fails when code builds Sabre's own PDO backend, or touches the data
 * columns with a query builder or SQL outside the seam.
 */
final class DavPayloadSeamTest extends TestCase
{
    private const ISSUE = 'https://github.com/WeGotWorkspace/wegotworkspace/issues/3037';

    /** The only files that may hold SQL on the data columns or extend Sabre's PDO backends. */
    private const SEAM = [
        'app/Dav/Server/WgwCalPdo.php',
        'app/Dav/Server/WgwCardBackend.php',
    ];

    private const COLUMN = '/\b(?:calendardata|carddata)\b/';

    private const SABRE_PDO = '/\bnew\s+(?:CalPDO|CardPDO|\\\\?Sabre\\\\(?:CalDAV|CardDAV)\\\\Backend\\\\PDO)\s*\(|\bextends\s+(?:CalPDO|CardPDO|\\\\?Sabre\\\\(?:CalDAV|CardDAV)\\\\Backend\\\\PDO)\b/';

    private const TABLE = '/->table\(\s*[\'"](?:calendarobjects|cards|schedulingobjects)\b/';

    private const RAW_SQL = '/\b(?:prepare|select|statement|selectRaw|whereRaw|DB::raw|unprepared)\s*\(/';

    public function test_only_the_seam_builds_or_extends_sabres_pdo_backends(): void
    {
        $offenders = [];
        foreach ($this->appFiles() as $relative => $source) {
            if (! in_array($relative, self::SEAM, true) && preg_match(self::SABRE_PDO, $source) === 1) {
                $offenders[] = $relative;
            }
        }

        $this->assertSame([], $offenders, "These files build or extend Sabre's PDO backend:\n  ".implode("\n  ", $offenders)
            ."\nUse WgwCalendarBackendFactory::calBackend() or make(), or WgwCardBackend; see ".self::ISSUE);
    }

    public function test_no_query_builder_or_sql_touches_the_data_columns_outside_the_seam(): void
    {
        $offenders = [];
        foreach ($this->appFiles() as $relative => $source) {
            if (in_array($relative, self::SEAM, true) || preg_match(self::COLUMN, $source) !== 1) {
                continue;
            }
            if ($this->hasTableStatementNamingAColumn($source) || $this->hasSqlNamingAColumn($source)) {
                $offenders[] = $relative;
            }
        }

        $this->assertSame([], $offenders, "These files read or write calendardata or carddata around the seam:\n  ".implode("\n  ", $offenders)
            ."\nGo through the CalendarObject, Card or SchedulingObject model (DavPayload cast) or the seam backends; see ".self::ISSUE);
    }

    public function test_the_seam_files_exist(): void
    {
        $root = dirname(__DIR__, 2);
        foreach (self::SEAM as $relative) {
            $this->assertFileExists($root.'/'.$relative);
        }
    }

    /**
     * A query builder statement on one of the tables (up to its `;`) that
     * names a data column: a select, pluck, insert or update of the data.
     */
    private function hasTableStatementNamingAColumn(string $source): bool
    {
        if (preg_match_all(self::TABLE, $source, $matches, PREG_OFFSET_CAPTURE) === 0) {
            return false;
        }
        foreach ($matches[0] as [, $offset]) {
            $end = strpos($source, ';', $offset);
            $statement = substr($source, $offset, $end === false ? null : $end - $offset);
            if (preg_match(self::COLUMN, $statement) === 1) {
                return true;
            }
        }

        return false;
    }

    private function hasSqlNamingAColumn(string $source): bool
    {
        foreach (preg_split('/\R/', $source) ?: [] as $line) {
            if (preg_match(self::RAW_SQL, $line) === 1 && preg_match(self::COLUMN, $line) === 1 && preg_match('/[\'"][^\'"]*\b(?:calendardata|carddata)\b[^\'"]*\s[^\'"]*[\'"]/', $line) === 1) {
                return true;
            }
        }

        return false;
    }

    /**
     * @return array<string, string> path relative to packages/api => source
     */
    private function appFiles(): array
    {
        $root = dirname(__DIR__, 2);
        $files = [];
        $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root.'/app', FilesystemIterator::SKIP_DOTS));
        foreach ($iterator as $file) {
            if ($file instanceof SplFileInfo && $file->isFile() && $file->getExtension() === 'php') {
                $files[substr($file->getPathname(), strlen($root) + 1)] = (string) file_get_contents($file->getPathname());
            }
        }
        ksort($files);

        return $files;
    }
}
