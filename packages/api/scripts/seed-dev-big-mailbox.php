<?php

declare(strict_types=1);

/*
 * Fill a dev Dovecot mailbox with a large mailbox (#401 chunk H): many folders, thousands of
 * messages spread over ten years, and a few long threads. Only for the local dev Dovecot from
 * the compose file; `docker restart` of that container puts its seed back.
 *
 *   php scripts/seed-dev-big-mailbox.php [user] [password] [messages] [folders]
 *   php scripts/seed-dev-big-mailbox.php alice alice-imap-test 5000 30
 *
 * Prints counts only.
 */

use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;

require __DIR__.'/../vendor/autoload.php';

$user = $argv[1] ?? 'alice@example.test';
$password = $argv[2] ?? 'alice-imap-test';
$total = (int) ($argv[3] ?? 5000);
$folderCount = (int) ($argv[4] ?? 30);
$host = getenv('WGW_DEV_IMAP_HOST') ?: '127.0.0.1';
$port = (int) (getenv('WGW_DEV_IMAP_PORT') ?: 1993);

$client = new ImapClient(new ImapSocketTransport);
$client->connect(new ImapEndpoint('imap.wgw.test', $host, $port, ImapEndpoint::SECURITY_SSL, false), $user, $password);
$delimiter = $client->folders()[0]->delimiter ?? '.';

$folders = ['INBOX'];
for ($n = 1; $n <= $folderCount; $n++) {
    $name = $n % 5 === 0 ? 'Big'.$delimiter.'Projects'.$delimiter.'Project '.$n : 'Big'.$delimiter.'Folder '.$n;
    foreach ([$n % 5 === 0 ? 'Big'.$delimiter.'Projects' : null, 'Big'] as $parent) {
        if ($parent !== null) {
            try {
                $client->createFolder($parent);
            } catch (Throwable) {
            }
        }
    }
    try {
        $client->createFolder($name);
    } catch (Throwable) {
    }
    $folders[] = $name;
}

$domain = 'big.example.test';
$start = strtotime('-10 years');
$span = time() - $start - 3600;
$threads = 4;
$threadLength = 60;
$appended = 0;
$roots = [];
for ($i = 0; $i < $total; $i++) {
    $when = $start + (int) ($span * $i / max(1, $total - 1));
    $date = gmdate('D, d M Y H:i:s +0000', $when);
    $id = "<big-{$i}@{$domain}>";
    $headers = "From: Sender {$i} <sender".($i % 97)."@example.test>\r\nTo: {$user}\r\nDate: {$date}\r\nMessage-ID: {$id}\r\n";
    // The newest messages carry a few long threads (replies chain on References).
    $thread = $i >= $total - $threads * $threadLength ? intdiv($total - 1 - $i, $threadLength) : null;
    if ($thread !== null) {
        $subject = 'Big thread '.($thread + 1);
        if (isset($roots[$thread])) {
            $headers .= 'In-Reply-To: '.$roots[$thread]['last']."\r\nReferences: ".$roots[$thread]['root'].' '.$roots[$thread]['last']."\r\n";
            $subject = 'Re: '.$subject;
            $roots[$thread]['last'] = $id;
        } else {
            $roots[$thread] = ['root' => $id, 'last' => $id];
        }
        $folder = 'INBOX';
    } else {
        $subject = "Big message {$i} of {$total}";
        $folder = $folders[$i % count($folders)];
    }
    $body = "Message {$i} in {$folder}.\r\n".str_repeat('Some words to make a preview. ', 1 + $i % 7)."\r\n";
    $client->append($folder, $headers."Subject: {$subject}\r\n\r\n".$body, $i % 3 === 0 ? ['\\Seen'] : [], new DateTimeImmutable('@'.$when));
    $appended++;
}
$client->logout();
fwrite(STDOUT, json_encode(['appended' => $appended, 'folders' => count($folders), 'threads' => $threads, 'thread_length' => $threadLength])."\n");
