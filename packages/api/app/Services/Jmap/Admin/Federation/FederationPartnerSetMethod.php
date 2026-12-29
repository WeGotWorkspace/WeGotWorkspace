<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Models\Partner;
use App\Services\Federation\Host\FederationAdminLimits;
use App\Services\Federation\Host\PartnerService;
use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminSetMethod;
use App\Services\Jmap\Admin\AdminStates;

/**
 * FederationPartner/set (#3232).
 *
 * - create `{address, registration?, clientId?, clientSecret?}`: fetches the discovery document
 *   once and stores the workspace as `pending`. Limited per admin before the fetch.
 * - update `{status: "approved", issuer}`: approve; the issuer must repeat the one shown, so
 *   nothing is trusted blind. `{status: "suspended"}`: suspend.
 * - destroy: remove, for good. Its people's access ends and open invitations are revoked.
 */
final class FederationPartnerSetMethod extends AdminSetMethod
{
    public function __construct(
        FederationPartnerType $type,
        AdminStates $states,
        AdminAccess $access,
        private readonly PartnerService $partners,
    ) {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationPartner/set';
    }

    protected function create(string $username, array $object): array
    {
        self::onlyProperties($object, ['address', 'registration', 'clientId', 'clientSecret']);
        $address = $object['address'] ?? null;
        if (! is_string($address) || strlen($address) > 255) {
            throw new ApiHttpException(400, 'Enter the address of a workspace, such as https://work.example.', 'bad_request', ['address']);
        }
        $registration = $object['registration'] ?? Partner::REGISTRATION_METADATA;
        if (! in_array($registration, [Partner::REGISTRATION_METADATA, Partner::REGISTRATION_MANUAL], true)) {
            throw new ApiHttpException(400, 'Unknown registration type.', 'invalid_registration', ['registration']);
        }
        $clientId = self::optionalString($object, 'clientId', 255);
        $clientSecret = self::optionalString($object, 'clientSecret', 1024);

        FederationAdminLimits::consumePartnerAdd($username);

        return FederationPartnerType::record($this->partners->add($address, $registration, $clientId, $clientSecret, $username));
    }

    protected function update(string $username, string $id, array $patch): array
    {
        self::onlyProperties($patch, ['status', 'issuer']);
        $partnerId = self::numericId($id, 'Workspace');
        $status = $patch['status'] ?? null;
        if ($status === Partner::APPROVED) {
            $issuer = $patch['issuer'] ?? null;
            if (! is_string($issuer) || $issuer === '' || strlen($issuer) > 2048) {
                throw new ApiHttpException(400, 'Approving repeats the issuer shown for this workspace.', 'bad_request', ['issuer']);
            }
            $partner = $this->partners->approve($partnerId, $issuer, $username);
        } elseif ($status === Partner::SUSPENDED && ! array_key_exists('issuer', $patch)) {
            $partner = $this->partners->suspend($partnerId);
        } else {
            throw new ApiHttpException(400, 'Set status to approved (with the issuer) or to suspended.', 'bad_request', ['status']);
        }
        $record = FederationPartnerType::record($partner);

        return ['approvedAt' => $record['approvedAt'], 'suspendedAt' => $record['suspendedAt']];
    }

    protected function destroy(string $username, string $id): void
    {
        $this->partners->remove(self::numericId($id, 'Workspace'));
    }

    /**
     * @param  array<string, mixed>  $object
     */
    private static function optionalString(array $object, string $property, int $maxBytes): ?string
    {
        $value = $object[$property] ?? null;
        if ($value !== null && (! is_string($value) || strlen($value) > $maxBytes)) {
            throw new ApiHttpException(400, $property.' must be a string of at most '.$maxBytes.' bytes.', 'bad_request', [$property]);
        }

        return $value;
    }
}
