<?php

declare(strict_types=1);

namespace App\Support\Logging;

use Illuminate\Database\QueryException;
use Illuminate\Log\Logger;
use Monolog\Logger as Monolog;
use Monolog\LogRecord;
use PDOException;
use ReflectionProperty;
use Throwable;

/**
 * Keeps the values bound to a failed query out of the log.
 *
 * Laravel writes a failed query into the QueryException message with every
 * bound value filled in, so a failed write of an event, card, chat message or
 * note put that content in the log. The database's own message can quote a
 * value too ("Duplicate entry '...'"). This tap adds a processor to a channel
 * that rewrites those messages to the SQL with its `?` placeholders: in the log
 * line, in the reported exception and its previous ones, and in any copy of the
 * message passed as context.
 *
 * The exception itself is changed, since Monolog prints it from the object.
 * Its message is only text for people; callers read the SQL, bindings and
 * error code through their own getters, which stay as they were.
 */
final class RedactQueryValues
{
    private const string CONNECTION = ' (Connection: ';

    private const string SQL = ', SQL: ';

    private const string REMOVED = '[values removed]';

    public function __invoke(Logger $logger): void
    {
        $monolog = $logger->getLogger();
        if ($monolog instanceof Monolog) {
            $monolog->pushProcessor($this->process(...));
        }
    }

    public function process(LogRecord $record): LogRecord
    {
        $rewritten = [];
        foreach ($record->context as $value) {
            if ($value instanceof Throwable) {
                $this->redactChain($value, $rewritten);
            }
        }

        return $record->with(
            message: $this->redactText($record->message, $rewritten),
            context: $this->redactContext($record->context, $rewritten),
        );
    }

    /**
     * @param  array<string, string>  $rewritten  original message => redacted message
     */
    private function redactChain(Throwable $error, array &$rewritten): void
    {
        for ($e = $error; $e !== null; $e = $e->getPrevious()) {
            if ($e instanceof QueryException) {
                $this->setMessage($e, $this->withSqlTemplate($e), $rewritten);
            } elseif ($e instanceof PDOException) {
                $this->setMessage($e, $this->redactDriverMessage($e->getMessage()), $rewritten);
            } else {
                continue;
            }
            // Already redacted, by this record or an earlier one: keep it as it is.
            $rewritten[$e->getMessage()] = $e->getMessage();
        }
    }

    /**
     * @param  array<string, string>  $rewritten
     */
    private function setMessage(Throwable $e, string $message, array &$rewritten): void
    {
        $original = $e->getMessage();
        if ($original === $message) {
            return;
        }
        $rewritten[$original] = $message;
        (new ReflectionProperty(\Exception::class, 'message'))->setValue($e, $message);
    }

    private function withSqlTemplate(QueryException $e): string
    {
        $message = $e->getMessage();
        $at = $this->sqlOffset($message);
        if ($at === null) {
            return $this->redactDriverMessage($message);
        }

        return $this->redactDriverMessage(substr($message, 0, $at)).self::SQL.$e->getSql().')';
    }

    /**
     * @param  array<string, string>  $rewritten
     */
    private function redactText(string $text, array $rewritten): string
    {
        if (isset($rewritten[$text])) {
            return $rewritten[$text];
        }
        $at = $this->sqlOffset($text);
        if ($at === null) {
            return $text;
        }

        // A copy of the message without its exception: the SQL template is not known.
        return $this->redactDriverMessage(substr($text, 0, $at)).self::SQL.self::REMOVED.')';
    }

    /**
     * @param  array<array-key, mixed>  $context
     * @param  array<string, string>  $rewritten
     * @return array<array-key, mixed>
     */
    private function redactContext(array $context, array $rewritten): array
    {
        foreach ($context as $key => $value) {
            if (is_string($value)) {
                $context[$key] = $this->redactText($value, $rewritten);
            } elseif (is_array($value)) {
                $context[$key] = $this->redactContext($value, $rewritten);
            }
        }

        return $context;
    }

    private function sqlOffset(string $text): ?int
    {
        $connection = strpos($text, self::CONNECTION);
        if ($connection === false) {
            return null;
        }
        $sql = strpos($text, self::SQL, $connection);

        return $sql === false ? null : $sql;
    }

    /** MySQL and MariaDB quote the offending value in a few errors. */
    private function redactDriverMessage(string $message): string
    {
        return (string) preg_replace(
            "/(Duplicate entry |Incorrect [a-z]+ value: )'(?:[^'\\\\]|\\\\.)*'/i",
            "$1'".self::REMOVED."'",
            $message,
        );
    }
}
