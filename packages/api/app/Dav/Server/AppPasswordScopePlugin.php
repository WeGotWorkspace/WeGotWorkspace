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
 * The address book home hides the other books ({@see AppAddressBookHome}); this plugin
 * is the part that refuses. Someone signed in with no scope set is refused too: "not
 * set" never means `all`.
 *
 * A password for service `carddav` and one address book may only:
 * - OPTIONS anywhere (a probe that changes nothing);
 * - PROPFIND `/`, the person's own principal and home, and the book and its cards;
 * - REPORT on the book, of the kinds a contacts app syncs with;
 * - GET, HEAD, PUT and DELETE on cards in the book, and MOVE or COPY of a card when
 *   the source and the destination are both in the book;
 * - GET, HEAD on the book itself, which is read only: no DELETE, PROPPATCH or sharing
 *   change, and no new book.
 */
final class AppPasswordScopePlugin extends DAV\ServerPlugin
{
    /** Report kinds a contacts app syncs with. */
    private const array BOOK_REPORTS = ['sync-collection', 'addressbook-query', 'addressbook-multiget'];

    private DAV\Server $server;

    public function __construct(
        private readonly AuthPlugin $authPlugin,
        private readonly RequestAppPasswordScope $scope,
    ) {}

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

        return match ($scope->service) {
            AppPasswordScope::CARDDAV => $this->carddavAllowed($scope, $request, $method, $path, $username),
            AppPasswordScope::CALDAV => $this->withinArea($path, 'calendars/'.$username),
            AppPasswordScope::FILES => $this->withinArea($path, 'files'),
            default => false,
        };
    }

    private function carddavAllowed(AppPasswordScope $scope, RequestInterface $request, string $method, string $path, string $username): bool
    {
        $home = 'addressbooks/'.$username;
        if ($method === 'PROPFIND' && $path === $home) {
            return true;
        }

        if ($scope->collection === null) {
            return $this->withinArea($path, $home);
        }

        $book = $this->bookPath($home, $scope->collection, $username);
        if ($book === null) {
            return false;
        }
        if ($path === $book) {
            return in_array($method, ['PROPFIND', 'GET', 'HEAD'], true)
                || ($method === 'REPORT' && $this->isBookReport($request));
        }
        if (! str_starts_with($path, $book.'/')) {
            return false;
        }

        return match ($method) {
            'GET', 'HEAD', 'PUT', 'DELETE', 'PROPFIND' => true,
            'REPORT' => $this->isBookReport($request),
            'MOVE', 'COPY' => $this->destinationInBook($request, $book),
            default => false,
        };
    }

    private function withinArea(string $path, string $area): bool
    {
        return $path === $area || str_starts_with($path, $area.'/');
    }

    /**
     * The path of the scoped book in this person's home, or null when they no longer
     * reach it. The home is already filtered to the book, so it lists at most that one.
     */
    private function bookPath(string $home, string $addressBookId, string $username): ?string
    {
        $node = $this->server->tree->getNodeForPath($home);
        if (! $node instanceof DAV\ICollection) {
            return null;
        }
        foreach ($node->getChildren() as $child) {
            if (($child instanceof AppAddressBook || $child instanceof TeamAddressBook) && $child->addressBookId() === $addressBookId) {
                return $home.'/'.$child->getName();
            }
        }

        return null;
    }

    /**
     * MOVE and COPY name a second path. Sabre resolves it to a decoded, normalised
     * path inside this server, so `%7E`, `..`, a trailing slash or another host
     * cannot pass for the book.
     */
    private function destinationInBook(RequestInterface $request, string $book): bool
    {
        try {
            $info = $this->server->getCopyAndMoveInfo($request);
        } catch (DAV\Exception) {
            // No usable destination, or one in a collection this password cannot see.
            return false;
        }
        $destination = trim((string) $info['destination'], '/');

        return str_starts_with($destination, $book.'/');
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
