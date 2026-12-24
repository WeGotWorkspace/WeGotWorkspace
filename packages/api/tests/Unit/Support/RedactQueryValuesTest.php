<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Support\Logging\RedactQueryValues;
use Illuminate\Database\QueryException;
use Illuminate\Log\Logger;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Monolog\Handler\TestHandler;
use Monolog\Level;
use Monolog\Logger as Monolog;
use Monolog\LogRecord;
use PDOException;
use Tests\TestCase;

final class RedactQueryValuesTest extends TestCase
{
    private const string SECRET = 'DESCRIPTION:meet me at the old harbour';

    public function test_reported_query_exception_keeps_the_sql_and_drops_the_values(): void
    {
        $error = $this->failedInsert();

        $record = $this->process($error->getMessage(), ['exception' => $error]);

        $this->assertStringNotContainsString(self::SECRET, $record->message);
        $this->assertStringNotContainsString(self::SECRET, $error->getMessage());
        $this->assertStringContainsString('SQL: insert into calendarobjects (calendardata, uri) values (?, ?))', $record->message);
        $this->assertSame($record->message, $error->getMessage());
        $this->assertSame([self::SECRET, 'a.ics'], $error->getBindings());
    }

    public function test_driver_message_value_is_dropped_from_the_previous_exception(): void
    {
        $error = $this->failedInsert("SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'alice-uid-42' for key 'uid'");

        $record = $this->process('write failed', ['exception' => $error]);

        $this->assertStringNotContainsString('alice-uid-42', (string) $error->getPrevious()?->getMessage());
        $this->assertStringNotContainsString('alice-uid-42', $error->getMessage());
        $this->assertStringContainsString("Duplicate entry '[values removed]' for key 'uid'", $error->getMessage());
        $this->assertSame('write failed', $record->message);
    }

    public function test_message_copied_into_context_is_redacted(): void
    {
        $error = $this->failedInsert();

        $record = $this->process('Note write failed.', [
            'error' => $error->getMessage(),
            'nested' => ['detail' => $error->getMessage()],
        ]);

        $this->assertStringNotContainsString(self::SECRET, $record->context['error']);
        $this->assertStringNotContainsString(self::SECRET, $record->context['nested']['detail']);
        $this->assertStringEndsWith(', SQL: [values removed])', $record->context['error']);
    }

    public function test_processing_twice_keeps_the_sql_template(): void
    {
        $error = $this->failedInsert();

        $first = $this->process($error->getMessage(), ['exception' => $error]);
        $second = (new RedactQueryValues)->process($first);

        $this->assertSame($first->message, $second->message);
    }

    public function test_other_log_lines_are_untouched(): void
    {
        $record = $this->process('Skipping calendar object with null calendardata.', ['objectUri' => 'a.ics', 'count' => 3]);

        $this->assertSame('Skipping calendar object with null calendardata.', $record->message);
        $this->assertSame(['objectUri' => 'a.ics', 'count' => 3], $record->context);
    }

    public function test_every_log_channel_carries_the_tap(): void
    {
        foreach (config('logging.channels') as $name => $channel) {
            if ($name === 'emergency' || ($channel['driver'] ?? null) === 'stack') {
                continue; // emergency is Laravel's fallback; a stack takes its channels' processors
            }
            $this->assertContains(RedactQueryValues::class, $channel['tap'] ?? [], "Log channel {$name} has no RedactQueryValues tap.");
        }
    }

    public function test_a_real_failed_query_reaches_the_log_without_its_values(): void
    {
        config(['logging.channels.redact-test' => [
            'driver' => 'monolog',
            'handler' => TestHandler::class,
            'tap' => [RedactQueryValues::class],
        ]]);
        $logger = Log::channel('redact-test');

        try {
            DB::connection('wgw')->insert('insert into wgw_no_such_table (body) values (?)', [self::SECRET]);
            $this->fail('The insert should fail.');
        } catch (QueryException $e) {
            $logger->error($e->getMessage(), ['exception' => $e]);
        }

        $this->assertInstanceOf(Logger::class, $logger);
        $monolog = $logger->getLogger();
        $this->assertInstanceOf(Monolog::class, $monolog);
        $handler = $monolog->getHandlers()[0];
        $this->assertInstanceOf(TestHandler::class, $handler);
        $logged = $handler->getRecords()[0];
        $this->assertStringNotContainsString(self::SECRET, $logged->message);
        $this->assertStringNotContainsString(self::SECRET, (string) $logged->formatted);
        $this->assertStringContainsString('values (?)', $logged->message);
    }

    private function failedInsert(string $driverMessage = 'SQLSTATE[HY000]: General error: 1205 Lock wait timeout exceeded'): QueryException
    {
        return new QueryException(
            'wgw',
            'insert into calendarobjects (calendardata, uri) values (?, ?)',
            [self::SECRET, 'a.ics'],
            new PDOException($driverMessage),
            ['driver' => 'mysql', 'host' => 'db', 'port' => 3306, 'database' => 'tenant'],
        );
    }

    /**
     * @param  array<string, mixed>  $context
     */
    private function process(string $message, array $context): LogRecord
    {
        $record = new LogRecord(new \DateTimeImmutable, 'test', Level::Error, $message, $context);

        return (new RedactQueryValues)->process($record);
    }
}
