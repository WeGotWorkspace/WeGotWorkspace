<?php

declare(strict_types=1);

namespace Tests\Support;

use Illuminate\Testing\TestResponse;

/** Framed bodies of the collab log routes (#2446). */
trait SendsCollabLog
{
    /**
     * @param  array<string, mixed>  $header
     */
    protected static function logFrame(array $header, string $yjs, ?string $text = null): string
    {
        $header['yjsLen'] = strlen($yjs);
        if ($text !== null) {
            $header['textLen'] = strlen($text);
        }
        $json = json_encode($header, JSON_THROW_ON_ERROR);

        return pack('n', strlen($json)).$json.$yjs.($text ?? '');
    }

    /**
     * @param  array<string, string>  $headers
     */
    protected function sendLog(string $method, string $url, string $body, array $headers = []): TestResponse
    {
        $headers = array_merge([
            'CONTENT_LENGTH' => (string) strlen($body),
            'CONTENT_TYPE' => 'application/octet-stream',
            'Accept' => 'application/json',
            'X-Wgw-Collab-Epoch' => 'e0',
        ], $headers);

        return $this->call($method, $url, [], [], [], $this->transformHeadersToServerVars($headers), $body);
    }

    /**
     * @return array{header: array<string, mixed>, base: string, entries: list<string>}
     */
    protected static function readLogFrame(string $body): array
    {
        $len = unpack('n', substr($body, 0, 2))[1];
        /** @var array<string, mixed> $header */
        $header = json_decode(substr($body, 2, $len), true, 512, JSON_THROW_ON_ERROR);
        $offset = 2 + $len;
        $base = substr($body, $offset, (int) $header['baseLen']);
        $offset += (int) $header['baseLen'];
        $entries = [];
        foreach ($header['entries'] as $entryLen) {
            $entries[] = substr($body, $offset, (int) $entryLen);
            $offset += (int) $entryLen;
        }

        return ['header' => $header, 'base' => $base, 'entries' => $entries];
    }
}
