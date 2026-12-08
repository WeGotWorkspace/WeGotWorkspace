<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

/**
 * Numbers of one source's conversion and import. Never says "done" unless the
 * numbers add up: every contact in the file is converted, skipped as empty or
 * failed with a typed reason, and every card handed to the importer is
 * imported, already there, or failed with a code.
 */
final class ConversionReport
{
    /** @param array<string, int> $counters */
    public function __construct(private array $counters = []) {}

    /** @param array<string, int> $counters */
    public function add(array $counters): void
    {
        foreach ($counters as $key => $n) {
            $this->counters[$key] = ($this->counters[$key] ?? 0) + $n;
        }
    }

    /** @return array<string, int> */
    public function counters(): array
    {
        return $this->counters;
    }

    private function n(string $key): int
    {
        return $this->counters[$key] ?? 0;
    }

    /** @return array<string, int> reason => count for every counter under $prefix. */
    private function under(string $prefix): array
    {
        $out = [];
        foreach ($this->counters as $key => $n) {
            if (str_starts_with($key, $prefix.'.') && $n > 0) {
                $out[substr($key, strlen($prefix) + 1)] = $n;
            }
        }
        ksort($out);

        return $out;
    }

    /** @return array<string, mixed> */
    public function toArray(bool $finished): array
    {
        $failed = $this->under('failed');
        $importFailed = $this->under('import_failed');
        $cardsOut = $this->n('contacts.converted') + $this->n('cards.group');
        $contactsBalanced = $this->n('contacts.in_file') === $this->n('contacts.converted') + $this->n('contacts.skipped_empty') + array_sum($failed);
        $groupsBalanced = $this->n('groups.in_file') === $this->n('groups.converted') + $this->n('groups.skipped_catch_all') + $this->n('groups.empty');
        $importBalanced = $this->n('import.sent') === $this->n('import.imported') + $this->n('import.already_there') + array_sum($importFailed);

        return [
            'contactsInFile' => $this->n('contacts.in_file'),
            'contactsConverted' => $this->n('contacts.converted'),
            'contactsSkippedEmpty' => $this->n('contacts.skipped_empty'),
            'cardsFailed' => $failed,
            'groupsInFile' => $this->n('groups.in_file'),
            'groupsConverted' => $this->n('groups.converted'),
            'groupsSkippedCatchAll' => $this->n('groups.skipped_catch_all'),
            'groupsEmpty' => $this->n('groups.empty'),
            'groupMembers' => $this->n('groups.members'),
            'groupCardsSplit' => $this->n('groups.split_extra_cards'),
            'photosEmbedded' => $this->n('photos.embedded'),
            'photosFromThumbnail' => $this->n('photos.from_thumbnail'),
            'photosReduced' => $this->n('photos.reduced'),
            'photosMissing' => $this->n('photos.missing'),
            'unconvertedFields' => $this->under('unconverted'),
            'cardsSent' => $this->n('import.sent'),
            'imported' => $this->n('import.imported'),
            'alreadyThere' => $this->n('import.already_there'),
            'importFailed' => $importFailed,
            'cardsConverted' => $cardsOut,
            'balanced' => $finished && $contactsBalanced && $groupsBalanced && $importBalanced && $this->n('import.sent') === $cardsOut,
        ];
    }
}
