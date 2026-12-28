<?php

declare(strict_types=1);

namespace App\Services\Threads;

use App\Events\EventDispatch;

/**
 * Inbox notices for thread entries (#2173 chunk D, mentions first; #2591).
 *
 * A mentioned person gets the subject type's `mentioned` action: one inbox row
 * per person per subject, updated in place (`supersede`), so a busy thread
 * never spams. Recipients are only mentions the repository already kept after
 * checking the audience, minus the author, capped at {@see MAX_RECIPIENTS}.
 * The row keeps the subject's id, the entry's id and the author's username
 * (#3034); the label and the snippet are read when the row is shown.
 * Nobody outside the audience is ever a recipient.
 */
final class ThreadNotifier
{
    public const MAX_RECIPIENTS = 20;

    public const SNIPPET_MAX = 140;

    public function __construct(private readonly EventDispatch $events) {}

    /**
     * @param  list<array{id: string, displayName: string}>  $mentions  already in the audience
     */
    public function mentioned(ThreadSubjectType $type, ThreadSubject $subject, string $actor, string $body, array $mentions, ?string $entryId = null): void
    {
        $recipients = [];
        foreach ($mentions as $mention) {
            $id = strtolower($mention['id']);
            if ($id !== '' && $id !== strtolower($actor)) {
                $recipients[$id] = $id;
            }
        }
        $recipients = array_slice(array_values($recipients), 0, self::MAX_RECIPIENTS);
        if ($recipients === []) {
            return;
        }
        $action = $type->notificationActions()['mentioned'];
        [$domain, $verb] = array_pad(explode('.', $action, 2), 2, '');
        if ($domain === '' || $verb === '') {
            return;
        }
        $facts = $type->notificationFacts($subject);
        $names = ThreadAuthorNames::lookup([$actor]);
        $snippet = mb_substr(trim($body), 0, self::SNIPPET_MAX);
        $dedupe = $action.':'.$subject->id;

        $this->events->fireMutation($actor, $domain, $verb, $subject->type.'/'.$subject->id, [
            'recipients' => $recipients,
            'actor' => $names[$actor] ?? $actor,
            'actorUsername' => $actor,
            'entryId' => $entryId,
            'summary' => $facts['label'],
            'subjectId' => $subject->id,
            'snippet' => $snippet === '' ? null : $snippet,
            'navigate' => $type->navigate($subject),
            'tag' => $dedupe,
            'dedupe_key' => $dedupe,
            'supersede' => true,
            'projectId' => $facts['projectId'],
            'groupSlug' => $facts['groupSlug'],
        ]);
    }
}
