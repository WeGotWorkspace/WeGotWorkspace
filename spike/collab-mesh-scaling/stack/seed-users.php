<?php
// Spike only: adds local test users spike01..spikeNN to the dev Team so N
// separate browsers can join one Docs room as N different people.
// Runs against the local dev database that `wgw:dev-install` created. Never on a live host.
declare(strict_types=1);

$api = realpath(__DIR__.'/../../../packages/api');
require $api.'/vendor/autoload.php';
$app = require $api.'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Models\User;
use App\Services\Admin\AdminGroupManagementService;
use App\Services\Installer\InstallerSeeder;

$count = (int) ($argv[1] ?? 20);
$password = 'storybook-dev';
$seeder = $app->make(InstallerSeeder::class);
$teams = $app->make(AdminGroupManagementService::class);
$names = [];
for ($i = 1; $i <= $count; $i++) {
    $name = sprintf('spike%02d', $i);
    $names[] = $name;
    if (! User::query()->where('username', $name)->exists()) {
        $seeder->seed($name, $password, 'Spike '.$i, $name.'@localhost', true, false);
    }
}
$members = array_merge(['admin', 'member'], $names);
$teams->update('team', null, $members);
echo 'team members: '.implode(',', $members).PHP_EOL;
