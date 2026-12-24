<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Dav\Auth\RequestAppPasswordScope;
use App\Services\Auth\AppPasswordScope;
use Sabre\DAV;
use Sabre\DAV\Auth\Plugin as AuthPlugin;
use Sabre\DAV\Exception\Forbidden;
use Sabre\DAV\INode;
use Sabre\DAV\PropFind;
use Sabre\HTTP\RequestInterface;
use Sabre\HTTP\ResponseInterface;

/**
 * Holds an app password to its scope (#2511). Runs after the auth plugin has matched
 * the password and refuses everything the scope does not name with 403.
 *
 * The address book and calendar homes hide what the scope does not reach
 * ({@see AppAddressBookHome}, {@see AppCalendarHome}); this plugin is the part that
 * refuses. Someone signed in with no scope set is refused too: "not set" never means all.
 *
 * Each app has its own area, and an owner (the person's own things, or one Team's) narrows it:
 * - Contacts: `addressbooks/{person}`. With Contacts as the only app and an owner chosen, the
 *   password may only: PROPFIND and REPORT (sync-collection, addressbook-query,
 *   addressbook-multiget) on the books of that owner, GET, HEAD, PUT and DELETE on their cards,
 *   and MOVE or COPY of a card when the source and the destination are both in one book. The
 *   books themselves are read only.
 * - Calendar, Tasks, Notes: `calendars/{person}`, collection by collection, by the kind of
 *   each (event calendar, task list, notebook). The scheduling collections (inbox, outbox,
 *   notifications) go with Calendar and with the person's own things. A new collection can
 *   be made only with all three kinds and the person's own things.
 * - Drive: `files`; the person's own are `files/users/{person}`, a Team's `files/groups/{slug}`.
 * A Team's collections in the home are named `team~{slug}~…`; every other one is the person's own.
 * Everywhere: OPTIONS, and PROPFIND on `/` and the person's own principal, so a client can
 * find its way. No REPORT on principals, no Team membership in discovery.
 */
final class AppPasswordScopePlugin extends DAV\ServerPlugin
{
    /** Report kinds a contacts app syncs with. */
    private const array BOOK_REPORTS = ['sync-collection', 'addressbook-query', 'addressbook-multiget'];

    private const array SCHEDULING = ['inbox', 'outbox', 'notifications'];

    private DAV\Server $server;

    private readonly CalendarKinds $kinds;

    public function __construct(
        private readonly AuthPlugin $authPlugin,
        private readonly RequestAppPasswordScope $scope,
    ) {
        $this->kinds = new CalendarKinds;
    }

    public function getPluginName(): string
    {
        return 'app-password-scope';
    }

    public function initialize(DAV\Server $server): void
    {
        $this->server = $server;
        // After the auth plugin (priority 10), which is what sets the scope.
        $server->on('beforeMethod:*', $this->beforeMethod(...), 15);
        $server->on('propFind', $this->propFind(...), 1);
    }

    public function beforeMethod(RequestInterface $request, ResponseInterface $response): void
    {
        $principal = $this->authPlugin->getCurrentPrincipal();
        if (! is_string($principal) || $principal === '') {
            return;
        }

        $scope = $this->scope->get();
        if ($scope === null) {
            throw new Forbidden('This sign-in has no known scope.');
        }
        if ($scope->isAll()) {
            return;
        }

        $username = str_starts_with($principal, 'principals/') ? substr($principal, strlen('principals/')) : '';
        if ($username === '' || ! $this->allowed($scope, $request, $username)) {
            throw new Forbidden('This app password cannot do that.');
        }
    }

    /**
     * A scoped sign-in does not learn which Teams the person is in.
     */
    public function propFind(PropFind $propFind, INode $node): void
    {
        $scope = $this->scope->get();
        if ($scope === null || $scope->isAll()) {
            return;
        }
        $propFind->set('{DAV:}group-membership', null, 403);
    }

    private function allowed(AppPasswordScope $scope, RequestInterface $request, string $username): bool
    {
        $method = strtoupper($request->getMethod());
        if ($method === 'OPTIONS') {
            return true;
        }
        $path = trim($request->getPath(), '/');
        if ($method === 'PROPFIND' && ($path === '' || $path === 'principals/'.$username)) {
            return true;
        }

        if ($scope->isContactsOnly() && $scope->owner !== null) {
            return $this->booksAllowed($scope, $request, $method, $path, $username);
        }
        if (! $this->pathAllowed($scope, $method, $path, $username)) {
            return false;
        }
        if ($method === 'MOVE' || $method === 'COPY') {
            $destination = $this->destination($request);

            return $destination !== null && $this->pathAllowed($scope, $method, $destination, $username);
        }

        return true;
    }

    /**
     * Whether `$path` is inside an area the scope reaches (not the one-book case).
     */
    private function pathAllowed(AppPasswordScope $scope, string $method, string $path, string $username): bool
    {
        $contacts = 'addressbooks/'.$username;
        $calendars = 'calendars/'.$username;

        if ($this->within($path, $contacts)) {
            return $scope->has(AppPasswordScope::CONTACTS) && $this->ownerOfChild($scope, $path, $contacts);
        }
        if ($this->within($path, $calendars)) {
            return $this->calendarPathAllowed($scope, $method, $path, $calendars);
        }
        if ($this->within($path, 'files')) {
            return $scope->has(AppPasswordScope::DRIVE) && $this->filesOwnerAllowed($scope, $path, $username);
        }

        return false;
    }

    /**
     * Whether the collection `$path` names inside `$home` belongs to an owner the scope reaches.
     * The home itself always does; its listing is filtered by the home.
     */
    private function ownerOfChild(AppPasswordScope $scope, string $path, string $home): bool
    {
        if ($scope->owner === null || $path === $home) {
            return true;
        }
        $name = explode('/', substr($path, strlen($home) + 1), 2)[0];

        return $scope->allowsOwner(TeamCollectionName::parse($name)['slug'] ?? null);
    }

    /**
     * Drive: with no owner chosen, the whole files tree; otherwise only the person's own folder
     * (`files/users/{person}`) or the Team's (`files/groups/{slug}`), and the two roots above them.
     */
    private function filesOwnerAllowed(AppPasswordScope $scope, string $path, string $username): bool
    {
        if ($scope->owner === null || $path === 'files') {
            return true;
        }
        $parts = explode('/', $path);
        if (count($parts) === 2) {
            return in_array($parts[1], ['users', 'groups'], true);
        }
        if ($parts[1] === 'users') {
            return $parts[2] === $username && $scope->allowsOwner(null);
        }

        return $parts[1] === 'groups' && $scope->allowsOwner($parts[2]);
    }

    private function calendarPathAllowed(AppPasswordScope $scope, string $method, string $path, string $home): bool
    {
        $kinds = $scope->calendarKinds();
        if ($kinds === []) {
            return false;
        }
        if ($path === $home) {
            // The listing is filtered by the home itself.
            return $method === 'PROPFIND' || $method === 'REPORT';
        }
        $name = explode('/', substr($path, strlen($home) + 1), 2)[0];
        if (in_array($name, self::SCHEDULING, true)) {
            return $scope->has(AppPasswordScope::CALENDAR) && $scope->allowsOwner(null);
        }
        $teamSlug = TeamCollectionName::parse($name)['slug'] ?? null;
        if (! $scope->allowsOwner($teamSlug)) {
            return false;
        }

        try {
            $node = $this->server->tree->getNodeForPath($home.'/'.$name);
        } catch (DAV\Exception\NotFound) {
            // Making a new collection fixes its kind by what it holds: only a password that
            // reaches all three kinds may do that.
            return in_array($method, ['MKCALENDAR', 'MKCOL'], true)
                && $path === $home.'/'.$name
                && count($kinds) === 3
                && $scope->allowsOwner(null);
        }
        $kind = $this->kinds->kindOf($node);

        return $kind !== null && in_array($kind, $kinds, true);
    }

    /**
     * Contacts as the only app, limited to an owner (the person's own books, or one Team's).
     */
    private function booksAllowed(AppPasswordScope $scope, RequestInterface $request, string $method, string $path, string $username): bool
    {
        $home = 'addressbooks/'.$username;
        if ($method === 'PROPFIND' && $path === $home) {
            return true;
        }
        $book = $this->bookContaining($home, $path);
        if ($book === null) {
            return false;
        }
        if ($path === $book) {
            return in_array($method, ['PROPFIND', 'GET', 'HEAD'], true)
                || ($method === 'REPORT' && $this->isBookReport($request));
        }

        return match ($method) {
            'GET', 'HEAD', 'PUT', 'DELETE', 'PROPFIND' => true,
            'REPORT' => $this->isBookReport($request),
            'MOVE', 'COPY' => ($destination = $this->destination($request)) !== null
                && $this->bookContaining($home, $destination) === $book
                && $destination !== $book,
            default => false,
        };
    }

    private function within(string $path, string $area): bool
    {
        return $path === $area || str_starts_with($path, $area.'/');
    }

    /**
     * The path of the book (one the home shows this password) that contains `$path`, or null.
     * The home is already filtered to the owner, so it lists only the books this password reaches.
     */
    private function bookContaining(string $home, string $path): ?string
    {
        $node = $this->server->tree->getNodeForPath($home);
        if (! $node instanceof DAV\ICollection) {
            return null;
        }
        foreach ($node->getChildren() as $child) {
            if (! $child instanceof AppAddressBook && ! $child instanceof TeamAddressBook) {
                continue;
            }
            $book = $home.'/'.$child->getName();
            if ($path === $book || str_starts_with($path, $book.'/')) {
                return $book;
            }
        }

        return null;
    }

    /**
     * MOVE and COPY name a second path. Sabre resolves it to a decoded, normalised
     * path inside this server, so `%7E`, `..`, a trailing slash or another host
     * cannot pass for the place it must be in. Null when there is no usable destination,
     * or one in a collection this password cannot see.
     */
    private function destination(RequestInterface $request): ?string
    {
        try {
            $info = $this->server->getCopyAndMoveInfo($request);
        } catch (DAV\Exception) {
            return null;
        }

        return trim((string) $info['destination'], '/');
    }

    private function isBookReport(RequestInterface $request): bool
    {
        $body = $request->getBodyAsString();
        $request->setBody($body);
        if ($body === '') {
            return false;
        }
        $reader = new \XMLReader;
        $previous = libxml_use_internal_errors(true);
        try {
            if (! $reader->XML($body, null, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING)) {
                return false;
            }
            while ($reader->read()) {
                if ($reader->nodeType === \XMLReader::ELEMENT) {
                    return in_array($reader->localName, self::BOOK_REPORTS, true);
                }
            }
        } finally {
            $reader->close();
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }

        return false;
    }
}
