<?php
// Spike only: router for `php -S` that logs each API request, then hands over to
// the real front controller. (`php -S` ignores auto_prepend_file for a router.)
require __DIR__.'/count-requests.php';
$__spikeAppRoot = getenv('WGW_SPIKE_APP_ROOT');
$__spikePath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if ($__spikePath !== '/' && is_file($__spikeAppRoot.$__spikePath) && ! str_ends_with($__spikePath, '.php')) {
    return false;
}
require $__spikeAppRoot.'/index.php';
