use App\Models\{Principal, GroupMember};
$team = Principal::query()->where('uri', 'principals/groups/probe2')->first()
    ?? Principal::factory()->create(['uri' => 'principals/groups/probe2', 'displayname' => 'Probe 2', 'email' => null]);
foreach (['admin', 'sharee'] as $u) { $p = Principal::forUsername($u);
  if (! GroupMember::query()->where('principal_id', $team->id)->where('member_id', $p->id)->exists()) { GroupMember::factory()->forGroupAndMember($team, $p)->create(); } }
echo "sharee in probe2\n";
