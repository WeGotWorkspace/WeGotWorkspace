<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Services\GoogleMigration\Google\DriveNaming;
use App\Services\Projects\ProjectService;

/**
 * Decision G (#2930): with the Projects choice, each top-level folder of a shared drive
 * becomes a Project of that Team, and the folder's content lands in the Project folder.
 * Projects are created as a team admin of the Team (a Google organizer of the drive).
 */
final class SharedDriveProjects
{
    public function __construct(private readonly ProjectService $projects) {}

    /**
     * @param  list<array<string, mixed>>  $topFolders
     * @return array<string, string> top-level path => Project folder storage key
     */
    public function ensure(MoveStep $step, string $teamSlug, string $teamAdmin, array $topFolders, DriveNaming $naming): array
    {
        if ($topFolders === []) {
            return [];
        }
        if ($teamAdmin === '') {
            $step->loss('Projects for Team '.$teamSlug, 'No organizer of this shared drive has an account, so no team admin can own the Projects. Folders stay folders.');

            return [];
        }
        $existing = [];
        foreach ($this->projects->list($teamAdmin, false) as $project) {
            if (($project['teamSlug'] ?? null) === $teamSlug && is_string($project['name'] ?? null)) {
                $existing[mb_strtolower($project['name'])] = $project;
            }
        }
        $map = [];
        foreach ($topFolders as $folder) {
            $name = (string) ($folder['name'] ?? '');
            try {
                $project = $existing[mb_strtolower($name)] ?? $this->projects->create($teamAdmin, ['teamSlug' => $teamSlug, 'name' => $name]);
                $path = self::folderPath($project);
                if ($path === null) {
                    throw new \RuntimeException('The Project has no folder.');
                }
                $map[$naming->pathOf((string) $folder['id'])] = ltrim($path, '/');
                $step->count('projects');
            } catch (\Throwable $e) {
                $step->loss("Project \"{$name}\"", $e->getMessage().' The folder stays a folder.');
            }
        }

        return $map;
    }

    /**
     * @param  array<string, mixed>  $project
     */
    private static function folderPath(array $project): ?string
    {
        $found = null;
        array_walk_recursive($project, static function (mixed $value, string|int $key) use (&$found): void {
            if ($key === 'driveFolderPath' && is_string($value) && $value !== '') {
                $found = $value;
            }
        });

        return $found;
    }
}
