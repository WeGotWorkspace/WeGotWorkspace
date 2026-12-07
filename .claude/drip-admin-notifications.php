<?php
// Drips one unread notification for `admin` every few seconds, cycling apps, for toast/tray UI testing.
// Usage: WGW_SEED_ROOT=<checkout> tools/with-root-env.sh -- php .claude/drip-admin-notifications.php [seconds=60] [interval=3]
// Rows use the `ui-seed:` dedupe prefix, so seed-admin-notifications.php clears them on its next run.
$root = getenv("WGW_SEED_ROOT") ?: "/Users/woutervroege/Sites/sabre-installer"; chdir($root);
require $root.'/packages/api/vendor/autoload.php';
$app = require $root.'/packages/api/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use App\Models\Notification; use Illuminate\Support\{Carbon, Str};
$p = 'admin';
$seconds = (int) ($argv[1] ?? 60);
$interval = max(1, (int) ($argv[2] ?? 3));
$run = (string) time();
$soon = fn (int $min) => Carbon::now()->addMinutes($min)->toIso8601String();
// [domain, action, navigate, data]
$templates = [
  fn (int $n) => ['chat', 'message_posted', '/meet/dms/member', ['actor'=>'Member','channelKind'=>'dm','channelName'=>'Admin','snippet'=>"Testbericht $n: zie je deze toast?",'isDm'=>true]],
  fn (int $n) => ['calendar', 'invite', '/calendar', ['actor'=>'Lotte Jansen','summary'=>"Overleg $n",'start'=>$soon(60),'end'=>$soon(120),'location'=>'Meet']],
  fn (int $n) => ['tasks', 'status_changed', '/tasks', ['actor'=>'Sanne de Vries','summary'=>"Taak $n afronden",'fromStatus'=>'in-process','toStatus'=>'completed']],
  fn (int $n) => ['docs', 'thread_activity', '/docs?file=groups%2Fadministrators%2FRoadmap%20Q1.md', ['actor'=>'Joris Bakker','path'=>'/groups/administrators/Roadmap Q1.md','fileName'=>'Roadmap Q1.md','kind'=>'comment','isReply'=>false,'snippet'=>"Opmerking $n bij de roadmap."]],
  fn (int $n) => ['notes', 'shared', '/notes', ['actor'=>'Joris Bakker','notebookName'=>"Notitieboek $n",'access'=>'write']],
  fn (int $n) => ['docs', 'shared', '/drive?path=%2Fusers%2Fmember%2FOfferte%202026.pdf', ['actor'=>'Member','path'=>'/users/member/Offerte 2026.pdf','fileName'=>"Offerte $n.pdf"]],
  fn (int $n) => ['calendar', 'alert_due', '/calendar', ['summary'=>"Herinnering $n",'start'=>$soon(10),'end'=>$soon(40)]],
  fn (int $n) => ['chat', 'mentioned', '/meet/channels/52bcbc2b508d5541f97b437d7d19d4d0936296ca', ['actor'=>'Sanne de Vries','channelKind'=>'channel','channelName'=>'Administrators','snippet'=>"@Admin testvermelding $n",'isDm'=>false]],
];
$count = intdiv($seconds, $interval);
for ($i = 0; $i < $count; $i++) {
  [$domain, $action, $nav, $data] = $templates[$i % count($templates)]($i + 1);
  $now = Carbon::now();
  Notification::query()->create([
    'id'=>(string) Str::ulid($now), 'principal'=>$p, 'event_id'=>(string) Str::ulid(), 'domain'=>$domain, 'action'=>$action,
    'data'=>$data, 'title'=>'', 'body'=>null, 'navigate'=>$nav, 'tag'=>"ui-seed:drip-$run-$i",
    'dedupe_key'=>"ui-seed:drip-$run-$i", 'read_at'=>null, 'created_at'=>$now,
  ]);
  echo date('H:i:s'), " $domain/$action\n";
  if ($i < $count - 1) sleep($interval);
}
echo "$count drip notifications for $p\n";
