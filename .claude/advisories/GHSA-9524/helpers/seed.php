use App\Models\{User, Principal, GroupMember};
foreach (['outsider' => 'outsider@example.test', 'sharee' => 'sharee@example.test'] as $u => $mail) {
    if (! User::query()->where('username', $u)->exists()) {
        User::factory()->named($u)->withPassword('storybook-dev')->create();
        Principal::factory()->forUsername($u, ucfirst($u), $mail)->create();
    }
}
if (! Principal::query()->where('uri', 'principals/groups')->exists()) {
    Principal::factory()->create(['uri' => 'principals/groups', 'displayname' => 'Groups', 'email' => null]);
}
$team = Principal::query()->where('uri', 'principals/groups/probe')->first()
    ?? Principal::factory()->create(['uri' => 'principals/groups/probe', 'displayname' => 'Probe', 'email' => null]);
foreach (['admin', 'member'] as $u) {
    $p = Principal::forUsername($u);
    if (! GroupMember::query()->where('principal_id', $team->id)->where('member_id', $p->id)->exists()) {
        GroupMember::factory()->forGroupAndMember($team, $p)->create();
    }
}
echo "seeded\n";
