<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * One IMAP4rev1 session (RFC 3501): greeting, STARTTLS, LOGIN, tagged
 * commands and bounded response reading. Capabilities are only read after
 * login; what the greeting or a pre-login CAPABILITY says is never kept,
 * because a server may show more (or less) once the user is known.
 */
final class ImapConnection
{
    /** Longest single response line accepted (a long UID SEARCH result). */
    public const MAX_LINE_BYTES = 1_048_576;

    /** Largest literal accepted; message bodies above the size cap are never fetched. */
    public const MAX_LITERAL_BYTES = 2_097_152;

    /** Largest whole response to one command. */
    public const MAX_RESPONSE_BYTES = 8_388_608;

    /** Most capability atoms kept; a server listing more is cut off. */
    private const MAX_CAPABILITIES = 256;

    private int $tagCounter = 0;

    private bool $connected = false;

    private bool $authenticated = false;

    /** @var list<string>|null upper-case, read after login */
    private ?array $capabilities = null;

    private int $literalLimit = self::MAX_LITERAL_BYTES;

    private int $responseLimit = self::MAX_RESPONSE_BYTES;

    public function __construct(private readonly ImapTransport $transport) {}

    /**
     * Run $command with higher size caps for one response (a message body
     * or an attachment the caller asked for by size), then restore them.
     *
     * @template T
     *
     * @param  callable(): T  $command
     * @return T
     */
    public function withLimits(int $literalBytes, int $responseBytes, callable $command): mixed
    {
        [$literal, $response] = [$this->literalLimit, $this->responseLimit];
        $this->literalLimit = max($literal, $literalBytes);
        $this->responseLimit = max($response, $responseBytes);
        try {
            return $command();
        } finally {
            [$this->literalLimit, $this->responseLimit] = [$literal, $response];
        }
    }

    /** Connect, upgrade to TLS when asked, and log in. */
    public function connect(ImapEndpoint $endpoint, string $login, string $password): void
    {
        $this->transport->open($endpoint);
        $this->connected = true;
        $this->authenticated = false;
        $this->capabilities = null;
        $greeting = $this->readLogicalLine(self::MAX_RESPONSE_BYTES);
        if (preg_match('/^\* (OK|PREAUTH)\b/i', $greeting) !== 1) {
            $this->close();

            throw new ImapException(ImapException::CONNECT_FAILED, 'The mail server refused the connection.');
        }
        if ($endpoint->security === ImapEndpoint::SECURITY_STARTTLS) {
            $this->command('STARTTLS', ImapException::TLS_FAILED);
            $this->transport->startTls();
        }
        $this->login($login, $password);
    }

    /**
     * Capabilities after login, upper-case. Taken from the LOGIN reply when
     * the server sent them there, otherwise asked once with CAPABILITY.
     *
     * @return list<string>
     */
    public function capabilities(): array
    {
        if (! $this->authenticated) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Capabilities are read only after login.');
        }
        if ($this->capabilities === null) {
            $this->capabilities = $this->capabilitiesFrom($this->command('CAPABILITY', ImapException::PROTOCOL_ERROR)) ?? [];
        }

        return $this->capabilities;
    }

    public function hasCapability(string $name): bool
    {
        return in_array(strtoupper($name), $this->capabilities(), true);
    }

    public function command(string $command, string $errorCode): ImapResponse
    {
        if (preg_match('/[\x00\r\n]/', $command) === 1) {
            throw new ImapException($errorCode, 'The command contains characters IMAP cannot send.');
        }
        $tag = $this->nextTag();
        $this->transport->write($tag.' '.$command."\r\n");

        return $this->readTagged($tag, $errorCode);
    }

    /**
     * Send `tag $command {n}`, wait for the continuation, then send $literal
     * (APPEND). Synchronizing, so a server that refuses never gets the bytes.
     */
    public function commandWithLiteral(string $command, string $literal, string $errorCode): ImapResponse
    {
        if (preg_match('/[\x00\r\n]/', $command) === 1 || str_contains($literal, "\x00")) {
            throw new ImapException($errorCode, 'The command contains characters IMAP cannot send.');
        }
        $tag = $this->nextTag();
        $this->transport->write($tag.' '.$command.' {'.strlen($literal)."}\r\n");
        $budget = self::MAX_RESPONSE_BYTES;
        do {
            // Untagged updates (`* 3 EXISTS`) may arrive before the continuation.
            $continuation = $this->readLogicalLine($budget);
            $budget -= strlen($continuation);
        } while (str_starts_with($continuation, '* ') && preg_match('/^\* BYE\b/i', $continuation) !== 1);
        if (preg_match('/^\* BYE\b/i', $continuation) === 1) {
            $this->close();

            throw new ImapException(ImapException::CONNECT_FAILED, 'The mail server closed the session.');
        }
        if (! str_starts_with($continuation, '+')) {
            if (str_starts_with($continuation, $tag.' ')) {
                $this->failTagged(substr($continuation, strlen($tag) + 1), $errorCode);
            }

            throw new ImapException($errorCode, 'The mail server did not accept the message.');
        }
        $this->transport->write($literal."\r\n");

        return $this->readTagged($tag, $errorCode);
    }

    public function logout(): void
    {
        if (! $this->connected) {
            return;
        }
        try {
            $this->command('LOGOUT', ImapException::PROTOCOL_ERROR);
        } catch (ImapException) {
            // Closing anyway.
        }
        $this->close();
    }

    public function close(): void
    {
        $this->transport->close();
        $this->connected = false;
        $this->authenticated = false;
    }

    /** A quoted string (RFC 3501 4.3); the caller has ruled out CR, LF and NUL. */
    public static function quote(string $value): string
    {
        return '"'.str_replace(['\\', '"'], ['\\\\', '\\"'], $value).'"';
    }

    private function login(string $login, string $password): void
    {
        $tag = $this->nextTag();
        $this->sendWithArguments($tag, 'LOGIN', [$login, $password], ImapException::AUTH_FAILED);
        $response = $this->readTagged($tag, ImapException::AUTH_FAILED);
        $this->authenticated = true;
        $this->capabilities = $this->capabilitiesFrom($response);
    }

    /**
     * From an untagged `* CAPABILITY` line or a `[CAPABILITY ...]` code.
     *
     * @return list<string>|null
     */
    private function capabilitiesFrom(ImapResponse $response): ?array
    {
        $text = null;
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* CAPABILITY (.*)$/i', $line, $match) === 1) {
                $text = $match[1];
            }
        }
        $text ??= $response->code('CAPABILITY');
        if ($text === null) {
            return null;
        }
        $atoms = [];
        foreach (preg_split('/\s+/', trim($text)) ?: [] as $atom) {
            if ($atom !== '' && preg_match('/^[\x21-\x7e]+$/', $atom) === 1) {
                $atoms[strtoupper($atom)] = true;
            }
            if (count($atoms) >= self::MAX_CAPABILITIES) {
                break;
            }
        }

        return array_keys($atoms);
    }

    /**
     * Send `tag NAME arg arg`, using a synchronizing literal for any argument
     * that a quoted string cannot carry (8-bit bytes).
     *
     * @param  list<string>  $arguments
     */
    private function sendWithArguments(string $tag, string $name, array $arguments, string $errorCode): void
    {
        $line = $tag.' '.$name;
        foreach ($arguments as $argument) {
            if (preg_match('/[\x00\r\n]/', $argument) === 1) {
                throw new ImapException($errorCode, 'The value contains characters IMAP cannot send.');
            }
            if (preg_match('/[\x80-\xff]/', $argument) !== 1) {
                $line .= ' '.self::quote($argument);

                continue;
            }
            $this->transport->write($line.' {'.strlen($argument)."}\r\n");
            $continuation = $this->readLogicalLine(self::MAX_LINE_BYTES);
            if (! str_starts_with($continuation, '+')) {
                throw new ImapException($errorCode, 'The mail server did not accept the value.');
            }
            $line = $argument;
        }
        $this->transport->write($line."\r\n");
    }

    private function readTagged(string $tag, string $errorCode): ImapResponse
    {
        $untagged = [];
        $budget = $this->responseLimit;
        while (true) {
            $line = $this->readLogicalLine($budget);
            $budget -= strlen($line);
            if (str_starts_with($line, $tag.' ')) {
                $rest = substr($line, strlen($tag) + 1);
                $status = strtoupper((string) strtok($rest, ' '));
                if ($status !== 'OK') {
                    $this->failTagged($rest, $errorCode);
                }

                return new ImapResponse($untagged, ltrim(substr($rest, 2)));
            }
            if (preg_match('/^\* BYE\b/i', $line) === 1) {
                $this->close();

                throw new ImapException(ImapException::CONNECT_FAILED, 'The mail server closed the session.');
            }
            if (str_starts_with($line, '* ')) {
                $untagged[] = $line;
            }
        }
    }

    /** `NO [CODE] text` or `BAD text` after the tag. */
    private function failTagged(string $rest, string $errorCode): never
    {
        $status = strtoupper((string) strtok($rest, ' '));
        $text = ltrim(substr($rest, strlen($status)));

        throw new ImapException($errorCode, 'The mail server answered '.$status.'.', ImapResponse::codeName($text));
    }

    /** One response line with any literals inline, without the final CRLF. */
    private function readLogicalLine(int $budget): string
    {
        $raw = '';
        while (true) {
            $line = $this->transport->readLine(self::MAX_LINE_BYTES);
            $raw .= $line;
            if (preg_match('/\{(\d{1,9})\+?\}\r?\n$/', $line, $match) !== 1) {
                break;
            }
            $size = (int) $match[1];
            if ($size > $this->literalLimit) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'The mail server sent a literal above the size cap.');
            }
            $raw .= $this->transport->read($size);
            if (strlen($raw) > $budget) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'The mail server response is too large.');
            }
        }
        if (strlen($raw) > $budget) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'The mail server response is too large.');
        }

        return rtrim($raw, "\r\n");
    }

    private function nextTag(): string
    {
        $this->tagCounter++;

        return 'W'.$this->tagCounter;
    }
}
