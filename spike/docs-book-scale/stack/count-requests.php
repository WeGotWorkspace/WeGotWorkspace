<?php
// Spike only (auto_prepend_file): one line per API request into $WGW_SPIKE_REQLOG,
// written at shutdown so it carries the status and the time PHP spent on it.
// Fields: start (epoch s), ms, status, method, path, browser id, user (unverified JWT claim), JMAP methods,
// request body bytes (added for the book-scale spike).
$__spikeLog = getenv('WGW_SPIKE_REQLOG');
$__spikeUri = $_SERVER['REQUEST_URI'] ?? '';
if ($__spikeLog && (str_starts_with($__spikeUri, '/api/') || str_starts_with($__spikeUri, '/files/'))) {
    $__spikeStart = microtime(true);
    // JMAP method names, so a POST /jmap says what it asked for.
    $jmap = '-';
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && str_starts_with($__spikeUri, '/api/v1/jmap')) {
        $calls = json_decode((string) file_get_contents('php://input'), true)['methodCalls'] ?? [];
        $jmap = implode('+', array_map(static fn ($c) => is_array($c) ? (string) ($c[0] ?? '?') : '?', is_array($calls) ? $calls : []));
    }
    register_shutdown_function(static function () use ($__spikeLog, $__spikeUri, $__spikeStart, $jmap): void {
        $user = '-';
        $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
        if (preg_match('/^Bearer\s+[^.]+\.([^.]+)\./', $auth, $m)) {
            $claims = json_decode((string) base64_decode(strtr($m[1], '-_', '+/')), true);
            if (is_array($claims)) {
                $user = (string) ($claims['username'] ?? $claims['sub'] ?? '-');
            }
        }
        $line = implode("\t", [
            sprintf('%.3f', $__spikeStart),
            (string) round((microtime(true) - $__spikeStart) * 1000, 1),
            (string) http_response_code(),
            $_SERVER['REQUEST_METHOD'] ?? '-',
            strtok($__spikeUri, '?'),
            $_SERVER['HTTP_X_WGW_BROWSER_ID'] ?? '-',
            $user,
            $jmap,
            (string) ($_SERVER['CONTENT_LENGTH'] ?? 0),
        ])."\n";
        file_put_contents($__spikeLog, $line, FILE_APPEND | LOCK_EX);
    });
}
