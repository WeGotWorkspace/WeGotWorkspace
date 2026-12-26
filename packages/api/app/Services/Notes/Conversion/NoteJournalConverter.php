<?php

declare(strict_types=1);

namespace App\Services\Notes\Conversion;

use App\Exceptions\ApiHttpException;
use App\Http\Support\OptimisticConcurrency;
use App\Models\CalendarObject;
use App\Services\Notes\NoteTag;
use App\Services\VObject\ICalendarDateTime;
use DateTimeImmutable;
use DateTimeZone;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VJournal;
use Sabre\VObject\Property;
use Sabre\VObject\Reader;

final class NoteJournalConverter
{
    public const MAX_MARKDOWN_BYTES = 2_097_152;

    /**
     * @param  array<string, mixed>  $note
     */
    public function toIcs(array $note, bool $allowStoredTags = false): string
    {
        $body = is_string($note['body'] ?? null) ? $note['body'] : '';
        $this->assertBodySize($body);

        $calendar = new VCalendar;
        $journal = $calendar->add('VJOURNAL', [
            'UID' => (string) $note['id'],
            'DTSTAMP' => (new DateTimeImmutable('now', new DateTimeZone('UTC'))),
        ]);
        if (! $journal instanceof VJournal) {
            throw new \LogicException('Expected a VJOURNAL component.');
        }
        $title = $note['title'] ?? null;
        if (is_string($title)) {
            $journal->SUMMARY = $title;
        }
        if ($body !== '') {
            $journal->DESCRIPTION = $body;
        }
        $categories = $allowStoredTags
            ? NoteTag::normalizeStored($note['categories'] ?? [])
            : NoteTag::normalizeList($note['categories'] ?? []);
        if ($categories !== []) {
            $journal->CATEGORIES = $categories;
        }
        $status = $note['status'] ?? null;
        if ($status === 'CANCELLED' || $status === 'FINAL') {
            $journal->STATUS = $status;
        }

        return $calendar->serialize();
    }

    /**
     * Read-modify-write: apply field patches without clobbering unspecified DESCRIPTION.
     *
     * @param  array<string, mixed>  $patch
     */
    public function mergeIntoIcs(string $ics, array $patch): string
    {
        if (array_key_exists('body', $patch) && is_string($patch['body'])) {
            $this->assertBodySize($patch['body']);
        }

        [$calendar, $journal] = $this->readJournal($ics);

        if (array_key_exists('title', $patch)) {
            $title = $patch['title'];
            if (is_string($title)) {
                $journal->SUMMARY = $title;
            } else {
                unset($journal->SUMMARY);
            }
        }
        if (array_key_exists('body', $patch)) {
            $body = is_string($patch['body']) ? $patch['body'] : '';
            // Only the first DESCRIPTION (the one WGW shows) is the note body. A
            // VJOURNAL may carry more (one per language); they and the first
            // one's parameters stay (NT-1, #1410).
            $first = $journal->select('DESCRIPTION')[0] ?? null;
            if ($body === '') {
                if ($first !== null) {
                    $journal->remove($first);
                }
            } elseif ($first !== null) {
                $first->setValue($body);
            } else {
                $journal->add('DESCRIPTION', $body);
            }
        }
        if (array_key_exists('categories', $patch) && is_array($patch['categories'])) {
            $categories = NoteTag::mergeForUpdate($patch['categories'], $this->categoryParts($journal));
            unset($journal->CATEGORIES);
            if ($categories !== []) {
                $journal->CATEGORIES = $categories;
            }
        }
        if (array_key_exists('status', $patch)) {
            $status = $patch['status'];
            if ($status === 'CANCELLED' || $status === 'FINAL') {
                $journal->STATUS = $status;
            } else {
                unset($journal->STATUS);
            }
        }

        return $calendar->serialize();
    }

    /**
     * Stamp LAST-MODIFIED for a metadata change. Body-only collab saves must
     * not call this: updatedAt is the offline ifInState token.
     * Property assignment is rejected by PHPStan (hyphenated Sabre property);
     * add() is the same write ChatMessageJournalConverter already uses.
     */
    public function touchLastModified(string $ics): string
    {
        [$calendar, $journal] = $this->readJournal($ics);
        unset($journal->{'LAST-MODIFIED'});
        $journal->add('LAST-MODIFIED', new DateTimeImmutable('now', new DateTimeZone('UTC')));

        return $calendar->serialize();
    }

    /**
     * @return array{0: VCalendar, 1: VJournal}
     */
    private function readJournal(string $ics): array
    {
        try {
            $calendar = Reader::read($ics);
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'Invalid journal payload.', 'bad_request');
        }
        if (! $calendar instanceof VCalendar) {
            throw new ApiHttpException(400, 'Invalid journal payload.', 'bad_request');
        }
        foreach ($calendar->select('VJOURNAL') as $component) {
            if ($component instanceof VJournal) {
                return [$calendar, $component];
            }
        }

        throw new ApiHttpException(400, 'Note is not a VJOURNAL.', 'bad_request');
    }

    /**
     * @return array<string, mixed>
     */
    public function fromObject(CalendarObject $object, string $notebookId, bool $starred = false): array
    {
        $raw = is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
        $note = $this->fromIcs($raw, (string) $object->uid);
        $note['notebookId'] = $notebookId;
        $note['etag'] = OptimisticConcurrency::formatEtag((string) $object->etag) ?? (string) $object->etag;
        $note['starred'] = $starred;
        if (! isset($note['updatedAt']) || ! is_string($note['updatedAt']) || $note['updatedAt'] === '') {
            $lastModified = (int) ($object->lastmodified ?? 0);
            if ($lastModified > 0) {
                $note['updatedAt'] = gmdate('Y-m-d\TH:i:s\Z', $lastModified);
            }
        }

        return $note;
    }

    /**
     * @return array<string, mixed>
     */
    public function fromIcs(string $ics, string $fallbackUid): array
    {
        try {
            $calendar = Reader::read($ics);
        } catch (\Throwable) {
            return [
                'id' => $fallbackUid,
                'title' => null,
                'body' => '',
                'categories' => [],
                'status' => null,
                'archived' => false,
            ];
        }

        $journal = null;
        if ($calendar instanceof VCalendar) {
            foreach ($calendar->select('VJOURNAL') as $component) {
                if ($component instanceof VJournal) {
                    $journal = $component;
                    break;
                }
            }
        }

        if (! $journal instanceof VJournal) {
            return [
                'id' => $fallbackUid,
                'title' => null,
                'body' => '',
                'categories' => [],
                'status' => null,
                'archived' => false,
            ];
        }

        $uid = isset($journal->UID) ? (string) $journal->UID : $fallbackUid;
        $title = isset($journal->SUMMARY) ? (string) $journal->SUMMARY : null;
        $body = isset($journal->DESCRIPTION) ? (string) $journal->DESCRIPTION : '';
        $categories = NoteTag::normalizeStored($this->categoryParts($journal));
        $status = isset($journal->STATUS) ? strtoupper((string) $journal->STATUS) : null;
        if ($status !== 'CANCELLED' && $status !== 'FINAL') {
            $status = null;
        }

        $note = [
            'id' => $uid !== '' ? $uid : $fallbackUid,
            'title' => $title,
            'body' => $body,
            'categories' => $categories,
            'status' => $status,
            'archived' => $status === 'CANCELLED',
        ];
        $updatedAt = $this->journalUpdatedAt($journal);
        if ($updatedAt !== null) {
            $note['updatedAt'] = $updatedAt;
        }

        return $note;
    }

    /**
     * Tags already stored on a journal, lowercased, including legacy values.
     *
     * @return list<string>
     */
    public function storedCategories(string $ics): array
    {
        $categories = $this->fromIcs($ics, '')['categories'] ?? [];
        if (! is_array($categories)) {
            return [];
        }
        $out = [];
        foreach ($categories as $tag) {
            if (is_string($tag)) {
                $out[] = $tag;
            }
        }

        return $out;
    }

    /**
     * @return list<string>
     */
    private function categoryParts(VJournal $journal): array
    {
        if (! isset($journal->CATEGORIES)) {
            return [];
        }
        $parts = [];
        foreach ($journal->CATEGORIES as $category) {
            foreach ($category->getParts() as $part) {
                if (is_string($part)) {
                    $parts[] = $part;
                }
            }
        }

        return $parts;
    }

    /**
     * LAST-MODIFIED, then DTSTAMP — same ICS pair Tasks maps to `updated`.
     */
    private function journalUpdatedAt(VJournal $journal): ?string
    {
        foreach (['LAST-MODIFIED', 'DTSTAMP'] as $name) {
            if (! isset($journal->{$name})) {
                continue;
            }
            $property = $journal->{$name};
            if (! $property instanceof Property) {
                continue;
            }
            $value = ICalendarDateTime::fromProperty($property)['value'];
            if ($value !== '') {
                return $value;
            }
        }

        return null;
    }

    public function assertBodySize(string $body): void
    {
        if (strlen($body) > self::MAX_MARKDOWN_BYTES) {
            throw new ApiHttpException(413, 'Note body exceeds the 2 MiB markdown limit.', 'payload_too_large');
        }
    }
}
