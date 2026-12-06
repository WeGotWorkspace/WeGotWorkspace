<?php
// usage: php convert.php in.vcf out.ndjson  — truth: the server converter.
require __DIR__.'/../../packages/api/vendor/autoload.php';
use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;
$in = file_get_contents($argv[1]);
$conv = new VCardJsContactConverter;
$out = fopen($argv[2], 'w');
$t = microtime(true); $n = 0; $err = 0;
foreach (ContactCardVcfImportSupport::splitVcards($in) as $block) {
    try {
        $card = $conv->cardFromVCard($block);
        fwrite($out, json_encode($card, JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_PRESERVE_ZERO_FRACTION)."\n");
    } catch (\Throwable $e) {
        $err++;
        fwrite($out, json_encode(['__error' => $e->getMessage()])."\n");
    }
    $n++;
}
fprintf(STDERR, "php: %d cards, %d errors, %.2fs\n", $n, $err, microtime(true)-$t);
