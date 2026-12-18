<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Services\GoogleMigration\Google\GoogleItemConverter;
use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;

/** Keep notes → Notes with the tag google-keep; checklists as Markdown (#2930). */
final class KeepMover implements GoogleMover
{
    public function __construct(private readonly GoogleWorkspaceReader $google, private readonly WgwCollectionWriter $wgw) {}

    public function step(MoveStep $step): bool
    {
        $job = $step->job;
        if (! isset($step->cursor['ni'])) {
            $step->putJson('keep.json', $this->google->keepNotes($job->google_email));
            $step->cursor = ['ni' => 0];
        }
        $notes = $step->getJson('keep.json');
        while ($step->cursor['ni'] < count($notes)) {
            if (! $step->timeLeft()) {
                return false;
            }
            $note = (array) $notes[$step->cursor['ni']];
            $step->cursor['ni']++;
            $title = is_string($note['title'] ?? null) && $note['title'] !== '' ? $note['title'] : null;
            try {
                $step->count('notes_'.$this->wgw->upsertNote($job->username, GoogleItemConverter::keepId($note), $title, GoogleItemConverter::keepMarkdown($note)));
            } catch (\Throwable $e) {
                $step->count('notes_failed');
                $step->loss('note "'.mb_substr((string) $title, 0, 80).'"', $e->getMessage());
            }
            $attachments = count((array) ($note['attachments'] ?? []));
            if ($attachments > 0) {
                $step->loss('note "'.mb_substr((string) $title, 0, 80).'"', "{$attachments} attachment(s) are not moved yet.");
            }
        }
        @unlink($step->scratch('keep.json'));

        return true;
    }
}
