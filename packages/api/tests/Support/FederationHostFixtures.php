<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\FederatedIdentity;
use App\Models\Partner;
use App\Models\User;
use App\Services\Federation\Host\FederatedIdentityAcceptance;
use App\Services\Federation\Host\FederationInvites;
use App\Services\Federation\Host\PartnerDiscovery;
use App\Services\Federation\Host\PartnerService;

/**
 * Federation host fixtures (Epic #2569, chunk C): a fake home discovery, approved partners and
 * people who came in through an invitation. Use with {@see AdminTestFixtures}.
 */
trait FederationHostFixtures
{
    protected FakePartnerDiscovery $discovery;

    protected function setUpFederationHost(): void
    {
        $this->discovery = new FakePartnerDiscovery;
        $this->app->instance(PartnerDiscovery::class, $this->discovery);
        // The services are built once per container; drop any built before the fake was bound.
        $this->app->forgetInstance(PartnerService::class);
    }

    protected function approvedPartner(string $address = 'https://home.example'): Partner
    {
        $this->discovery->serve($address, FakePartnerDiscovery::documentFor($address));
        $service = $this->app->make(PartnerService::class);
        $partner = $service->add($address, Partner::REGISTRATION_METADATA, null, null, 'alice');

        return $service->approve($partner->id, $partner->issuer, 'alice');
    }

    /**
     * Invites and accepts: returns the identity with its generated `fed-` username.
     *
     * @param  list<string>  $teams
     */
    protected function federatedPerson(Partner $partner, string $homeUsername = 'anna', string $subject = 'sub-anna', array $teams = []): FederatedIdentity
    {
        $created = $this->app->make(FederationInvites::class)->create($partner, $homeUsername, $teams, 'alice');

        return $this->app->make(FederatedIdentityAcceptance::class)
            ->accept($partner, $created['token'], $subject, $homeUsername, 'Anna from Home');
    }

    protected function federatedUser(FederatedIdentity $identity): User
    {
        return User::query()->where('username', $identity->username)->firstOrFail();
    }
}
