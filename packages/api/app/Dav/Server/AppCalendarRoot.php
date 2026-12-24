<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Dav\Auth\RequestAppPasswordScope;
use Sabre\CalDAV\Backend\BackendInterface;
use Sabre\CalDAV\CalendarRoot;
use Sabre\DAV;
use Sabre\DAV\Auth\Plugin as AuthPlugin;
use Sabre\DAVACL\PrincipalBackend\BackendInterface as PrincipalBackend;

/**
 * {@see CalendarRoot} with per-request listing limited to the authenticated account.
 * {@see getChild} still resolves a known account home so the CalDAV schedule plugin
 * can deliver local iTIP to that user's inbox. Listing ({@see getChildren}) stays
 * least-privilege — this is not a calendar-home directory dump.
 */
final class AppCalendarRoot extends CalendarRoot
{
    public function __construct(
        PrincipalBackend $principalBackend,
        BackendInterface $caldavBackend,
        private readonly AuthPlugin $authPlugin,
        string $principalPrefix = 'principals',
        private readonly ?RequestAppPasswordScope $scope = null,
    ) {
        parent::__construct($principalBackend, $caldavBackend, $principalPrefix);
    }

    /**
     * @return list<DAV\INode>
     */
    public function getChildren(): array
    {
        if ($this->disableListing) {
            throw new DAV\Exception\MethodNotAllowed('Listing members of this collection is disabled');
        }
        $current = $this->authPlugin->getCurrentPrincipal();
        if ($current === null || $current === '') {
            return [];
        }
        $principalInfo = $this->principalBackend->getPrincipalByPath($current);
        if (! $principalInfo || ! AccountPrincipalFilter::isAccountPrincipal($principalInfo)) {
            return [];
        }

        return [$this->getChildForPrincipal($principalInfo)];
    }

    /**
     * @param  array<string, mixed>  $principal
     */
    public function getChildForPrincipal(array $principal): AppCalendarHome
    {
        $viewer = $this->authPlugin->getCurrentPrincipal();

        return new AppCalendarHome($this->caldavBackend, $principal, is_string($viewer) ? $viewer : null, $this->scope);
    }

    public function getChild($name): DAV\INode
    {
        $principalInfo = $this->principalBackend->getPrincipalByPath($this->principalPrefix.'/'.$name);
        if (! $principalInfo || ! AccountPrincipalFilter::isAccountPrincipal($principalInfo)) {
            throw new DAV\Exception\NotFound('Principal with name '.$name.' not found');
        }

        return $this->getChildForPrincipal($principalInfo);
    }

    public function childExists($name): bool
    {
        $principalInfo = $this->principalBackend->getPrincipalByPath($this->principalPrefix.'/'.$name);
        if (! $principalInfo) {
            return false;
        }

        return AccountPrincipalFilter::isAccountPrincipal($principalInfo);
    }
}
