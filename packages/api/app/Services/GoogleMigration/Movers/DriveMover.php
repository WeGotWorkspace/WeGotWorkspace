<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Models\GoogleMigrationJob;
use App\Services\Drive\DriveShareService;
use App\Services\GoogleMigration\Google\DriveNaming;
use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;
use App\Services\GoogleMigration\Wgw\WgwDriveWriter;

/**
 * Drive files (#2930), streamed through a temp file, never held in memory.
 *
 * - type `drive`: files the person owns → `Google Drive/…` in their own Drive. Shares with
 *   colleagues become WGW shares where WGW allows them; the rest is reported.
 * - type `shared_drive`: one shared drive → the root of its Team Drive. With the Projects
 *   choice, each top-level folder lands in a Project folder of that Team.
 *
 * Native Docs/Sheets/Slides are exported as Office files (decision F); Drawings as SVG.
 */
final class DriveMover implements GoogleMover
{
    public const PREFIX = 'Google Drive';

    public function __construct(
        private readonly GoogleWorkspaceReader $google,
        private readonly WgwDriveWriter $drive,
        private readonly WgwCollectionWriter $items,
        private readonly DriveShareService $shares,
        private readonly SharedDriveProjects $projects,
    ) {}

    public function step(MoveStep $step): bool
    {
        $job = $step->job;
        $team = $job->type === 'shared_drive';
        if (! isset($step->cursor['fi'])) {
            $this->plan($step, $team);
        }
        $manifest = $step->getJson('drive.json');
        $owner = $job->username;
        $actor = $team ? (string) ($step->cursor['actor'] ?? '') : $owner;
        while ($step->cursor['fi'] < count($manifest)) {
            if (! $step->timeLeft()) {
                return false;
            }
            $entry = (array) $manifest[$step->cursor['fi']];
            $step->cursor['fi']++;
            $this->moveOne($step, $entry, $owner, $team, $actor);
        }
        if (! $team && ! ($step->cursor['shared'] ?? false)) {
            $this->carryShares($step);
            $step->cursor['shared'] = true;
        }
        @unlink($step->scratch('drive.json'));

        return true;
    }

    private function plan(MoveStep $step, bool $team): void
    {
        $job = $step->job;
        $subject = $job->google_email;
        if ($team) {
            $files = $this->google->sharedDriveFiles($subject, $job->target);
            $rootIds = [$job->target];
            $prefix = '';
        } else {
            $files = $this->google->ownedFiles($subject);
            $rootIds = [$this->google->driveRootId($subject)];
            $prefix = self::PREFIX;
        }
        usort($files, static fn (array $a, array $b): int => [(string) ($a['name'] ?? ''), (string) $a['id']] <=> [(string) ($b['name'] ?? ''), (string) $b['id']]);
        $rootKey = $this->drive->root($job->username, $team);
        $naming = new DriveNaming($files, $rootIds, $prefix);

        // Shared drive with the Projects choice: top-level folders become Project folders.
        $projectFolders = [];
        if ($team && (bool) ($step->cursor['projects'] ?? false)) {
            $tops = array_values(array_filter($files, static fn (array $f): bool => ($f['mimeType'] ?? '') === DriveNaming::FOLDER
                && in_array((string) (($f['parents'] ?? [])[0] ?? ''), $rootIds, true)));
            $projectFolders = $this->projects->ensure($step, $job->username, (string) ($step->cursor['actor'] ?? ''), $tops, $naming);
        }

        $manifest = [];
        $shared = [];
        foreach ($files as $f) {
            $id = (string) $f['id'];
            $mime = (string) ($f['mimeType'] ?? '');
            $path = $naming->pathOf($id);
            $key = self::keyFor($rootKey, $path, $projectFolders);
            if ($mime === DriveNaming::FOLDER) {
                $manifest[] = ['id' => $id, 'kind' => 'dir', 'key' => $key, 'path' => $path];

                continue;
            }
            if ($mime === DriveNaming::SHORTCUT) {
                $step->count('shortcuts_skipped');
                $step->loss($path, 'Shortcuts are not moved; the file they point to moves with its owner.');

                continue;
            }
            $kind = 'file';
            if (str_starts_with($mime, 'application/vnd.google-apps.')) {
                if (! isset(DriveNaming::EXPORTS[$mime])) {
                    $step->count('native_unsupported');
                    $step->loss($path, 'Google '.substr($mime, strlen('application/vnd.google-apps.')).' files cannot be exported.');

                    continue;
                }
                $kind = 'export';
            }
            $manifest[] = [
                'id' => $id,
                'kind' => $kind,
                'mime' => $kind === 'export' ? DriveNaming::EXPORTS[$mime][0] : $mime,
                'key' => $key,
                'path' => $path,
                'fp' => hash('sha256', ($f['modifiedTime'] ?? '').'|'.($f['md5Checksum'] ?? '').'|'.($f['size'] ?? '').'|'.$path),
            ];
            if (! $team && ($f['shared'] ?? false) === true) {
                $shared[] = ['id' => $id, 'key' => $key, 'path' => $path];
            }
        }
        // Folders first, parents before children.
        usort($manifest, static fn (array $a, array $b): int => [$a['kind'] === 'dir' ? 0 : 1, substr_count($a['key'], '/')] <=> [$b['kind'] === 'dir' ? 0 : 1, substr_count($b['key'], '/')]);
        $step->putJson('drive.json', $manifest);
        $step->putJson('shared.json', $shared);
        $step->cursor['fi'] = 0;
        $step->cursor['planned'] = count($manifest);
    }

    /**
     * @param  array<string, string>  $projectFolders  top-level path => Project folder key
     */
    private static function keyFor(string $rootKey, string $path, array $projectFolders): string
    {
        foreach ($projectFolders as $top => $folderKey) {
            if ($path === $top || str_starts_with($path, $top.'/')) {
                return $folderKey.substr($path, strlen($top));
            }
        }

        return $rootKey.'/'.$path;
    }

    /**
     * @param  array<string, mixed>  $entry
     */
    private function moveOne(MoveStep $step, array $entry, string $owner, bool $team, string $actor): void
    {
        $job = $step->job;
        if ($entry['kind'] === 'dir') {
            $this->drive->ensureDir($entry['key'], $actor);
            $step->count('folders');

            return;
        }
        $type = $team ? 'drive_team' : 'drive';
        $item = $this->items->item($owner, $type, $entry['id']);
        if ($item !== null && $item->fingerprint === $entry['fp'] && $item->ref === $entry['key']) {
            $step->count('files_already_there');

            return;
        }
        $tmp = tempnam(sys_get_temp_dir(), 'wgw-gdrive-');
        if ($tmp === false) {
            throw new \RuntimeException('No temp file for the download.');
        }
        try {
            $bytes = $entry['kind'] === 'export'
                ? $this->google->exportFile($job->google_email, $entry['id'], $entry['mime'], $tmp)
                : $this->google->downloadFile($job->google_email, $entry['id'], $tmp);
            $this->drive->putFromFile($entry['key'], $tmp, $actor);
            $this->items->remember($owner, $type, $entry['id'], $entry['fp'], $entry['key']);
            $step->count($entry['kind'] === 'export' ? 'exports' : 'files');
            $step->count('bytes', $bytes);
        } catch (\Throwable $e) {
            $step->count('files_failed');
            $reason = $e->getMessage();
            if ($entry['kind'] === 'export' && str_contains($reason, 'exportSizeLimitExceeded')) {
                $reason = 'Larger than Google\'s 10 MB export limit; download it from Google as a file.';
            }
            $step->loss($entry['path'], $reason);
        } finally {
            @unlink($tmp);
        }
    }

    /** Colleague shares on personal items become WGW shares; outside shares are reported (#2930). */
    private function carryShares(MoveStep $step): void
    {
        $job = $step->job;
        $people = (array) ($step->cursor['people'] ?? []);
        foreach ($step->getJson('shared.json') as $entry) {
            $shareWith = [];
            foreach ($this->google->permissions($job->google_email, (string) $entry['id']) as $perm) {
                if ($perm['role'] === 'owner') {
                    continue;
                }
                $username = $perm['type'] === 'user' ? ($people[$perm['email']] ?? null) : null;
                if (! is_string($username)) {
                    $step->loss((string) $entry['path'], "Was shared with {$perm['type']} {$perm['email']} ({$perm['role']}); not carried over.");

                    continue;
                }
                $shareWith[$username] = ['access' => in_array($perm['role'], ['writer', 'fileOrganizer', 'organizer'], true) ? 'edit' : 'view'];
            }
            if ($shareWith === []) {
                continue;
            }
            ksort($shareWith);
            $fp = hash('sha256', $entry['key'].'|'.json_encode($shareWith, JSON_THROW_ON_ERROR));
            $known = $this->items->item($job->username, 'drive_share', (string) $entry['id']);
            if ($known !== null && $known->fingerprint === $fp) {
                $step->count('shares_already_there', count($shareWith));

                continue;
            }
            try {
                $this->shares->createShare($job->username, ['path' => '/'.$entry['key'], 'shareWith' => $shareWith], notifySharees: false);
                $this->items->remember($job->username, 'drive_share', (string) $entry['id'], $fp, (string) $entry['key']);
                $step->count('shares', count($shareWith));
            } catch (\Throwable $e) {
                $step->loss((string) $entry['path'], 'Share with '.implode(', ', array_keys($shareWith)).' not carried over: '.$e->getMessage());
            }
        }
        @unlink($step->scratch('shared.json'));
    }

    public static function isDriveJob(GoogleMigrationJob $job): bool
    {
        return in_array($job->type, ['drive', 'shared_drive'], true);
    }
}
