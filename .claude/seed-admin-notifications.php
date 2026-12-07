<?php
// Seeds a mixed inbox for `admin` for notification UI iteration. Re-run replaces earlier seed rows.
$root = getenv("WGW_SEED_ROOT") ?: "/Users/woutervroege/Sites/sabre-installer/.claude/worktrees/notification-ui"; chdir($root);
require $root.'/packages/api/vendor/autoload.php';
$app = require $root.'/packages/api/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use App\Models\Notification; use Illuminate\Support\{Carbon, Str};
$p = 'admin';
Notification::query()->where('principal', $p)->where('dedupe_key', 'like', 'ui-seed:%')->get()->each->delete();
$now = Carbon::now();
$at = fn (int $min) => $now->copy()->subMinutes($min);
$soon = fn (int $min) => $now->copy()->addMinutes($min)->toIso8601String();
$rows = [
  // [minutesAgo, read?, domain, action, navigate, data]
  [1, false, 'chat', 'mentioned', '/meet/channels/52bcbc2b508d5541f97b437d7d19d4d0936296ca', ['actor'=>'Sanne de Vries','channelKind'=>'channel','channelName'=>'Administrators','snippet'=>'@Admin kun jij de release notes vandaag nog checken?','isDm'=>false]],
  [3, false, 'meet', 'started', '/meet/channels/nk9k-h4gd-mqke', ['actor'=>'Member','room'=>'Weekly sync']],
  [6, false, 'calendar', 'alert_due', '/calendar', ['summary'=>'Design review notificaties','start'=>$soon(10),'end'=>$soon(55)]],
  [12, false, 'docs', 'thread_activity', '/docs?file=groups%2Fadministrators%2FRoadmap%20Q1.md', ['actor'=>'Joris Bakker','path'=>'/groups/administrators/Roadmap Q1.md','fileName'=>'Roadmap Q1.md','kind'=>'suggestion','isReply'=>false,'snippet'=>'Misschien Pioneer-tier eerder in de lijst zetten?']],
  [25, false, 'calendar', 'invite', '/calendar', ['actor'=>'Lotte Jansen','summary'=>'Klantgesprek Gemeente Utrecht','start'=>$now->copy()->addDay()->setTime(10,0)->toIso8601String(),'end'=>$now->copy()->addDay()->setTime(11,0)->toIso8601String(),'location'=>'Meet']],
  [41, false, 'chat', 'message_posted', '/meet/dms/member', ['actor'=>'Member','channelKind'=>'dm','channelName'=>'Admin','snippet'=>'Heb je de nieuwe iconen al gezien? Ze staan op de branch.','isDm'=>true]],
  [70, false, 'tasks', 'status_changed', '/tasks', ['actor'=>'Member','summary'=>'Push-meldingen testen op iPhone','fromStatus'=>'in-process','toStatus'=>'completed']],
  [95, true, 'docs', 'shared', '/drive?path=%2Fusers%2Fmember%2FOfferte%202026.pdf', ['actor'=>'Member','path'=>'/users/member/Offerte 2026.pdf','fileName'=>'Offerte 2026.pdf']],
  [180, true, 'notes', 'shared', '/notes', ['actor'=>'Joris Bakker','notebookName'=>'Productideeën','access'=>'write']],
  [300, true, 'calendar', 'rsvp', '/calendar', ['actor'=>'Lotte Jansen','summary'=>'Teamlunch','participationStatus'=>'ACCEPTED','start'=>$now->copy()->addDays(2)->setTime(12,30)->toIso8601String(),'end'=>$now->copy()->addDays(2)->setTime(13,30)->toIso8601String()]],
  [60*26, true, 'tasks', 'alert_due', '/tasks', ['summary'=>'Factuur Soverin betalen','start'=>$now->copy()->subDay()->setTime(9,0)->toIso8601String()]],
  [60*24*3, true, 'tasks', 'list_shared', '/tasks', ['actor'=>'Sanne de Vries','listName'=>'Launch checklist','access'=>'write']],
  [60*24*9, true, 'docs', 'thread_activity', '/docs?file=groups%2Fadministrators%2FHandboek.md', ['actor'=>'Member','path'=>'/groups/administrators/Handboek.md','fileName'=>'Handboek.md','kind'=>'comment','isReply'=>true,'snippet'=>'Eens, ik pas het aan.']],
];
foreach ($rows as $i => [$min, $read, $domain, $action, $nav, $data]) {
  $id = (string) Str::ulid($at($min));
  Notification::query()->create([
    'id'=>$id, 'principal'=>$p, 'event_id'=>(string) Str::ulid(), 'domain'=>$domain, 'action'=>$action,
    'data'=>$data, 'title'=>'', 'body'=>null, 'navigate'=>$nav, 'tag'=>"ui-seed:$i",
    'dedupe_key'=>"ui-seed:$i", 'read_at'=>$read ? $at($min - 1) : null, 'created_at'=>$at($min),
  ]);
}
echo count($rows), " seed notifications for $p\n";
