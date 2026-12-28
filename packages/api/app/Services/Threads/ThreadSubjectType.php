<?php

declare(strict_types=1);

namespace App\Services\Threads;

/**
 * What an app implements to get threads (#2173, docs/architecture/threads.md,
 * "Adding threads to another app"). The shared service asks it everything it
 * needs to know about the subject; it never looks at the app's data itself.
 */
interface ThreadSubjectType
{
    /** The `subjectType` of a ThreadEntry and the `X-WGW-SUBJECT-TYPE` value, such as `task`. */
    public function type(): string;

    /** Null when $username cannot see the subject; ThreadEntry then answers notFound. */
    public function resolve(string $username, string $subjectId): ?ThreadSubject;

    /**
     * The subject stored under `$scope` and `$localKey`, resolved for $username like
     * {@see resolve()}: null when $username cannot see it now, or when no subject is
     * there any more. ThreadEntry/get and /set find an entry's subject this way (#3224).
     */
    public function resolveByKey(string $username, string $scope, string $localKey): ?ThreadSubject;

    /**
     * Everyone who can see the subject now. Mentions outside it are not stored,
     * and nobody outside it is notified.
     *
     * @return list<string> usernames
     */
    public function audience(ThreadSubject $subject): array;

    /**
     * The people who always hear about new comments (for tasks, the assignees).
     *
     * @return list<string> usernames
     */
    public function followers(ThreadSubject $subject): array;

    /**
     * The scopes $username can read now, for the push state.
     *
     * @return list<string>
     */
    public function readableScopes(string $username): array;

    /**
     * The app's own notification actions.
     *
     * @return array{activity: string, mentioned: string}
     */
    public function notificationActions(): array;

    /** The web app path a notification about the subject opens. */
    public function navigate(ThreadSubject $subject): string;

    /**
     * What a notice about the subject shows, for people in its audience only:
     * a short label (a task's title) and the Project and Team it belongs to.
     *
     * @return array{label: string, projectId: string|null, groupSlug: string|null}
     */
    public function notificationFacts(ThreadSubject $subject): array;
}
