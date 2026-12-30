<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use App\Models\DriveShare;
use App\Models\DriveShareSession;
use App\Services\Jmap\JmapCapabilities;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

#[Group('MySQLParity')]
final class DriveShareSessionTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    private const SHARE_ROOT = '/users/bob/shared';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $token = $this->userBearerToken();
        $this->createDriveDirectory('/users/bob', 'shared');
        $this->createDriveFile($token, self::SHARE_ROOT, 'guest-note.md');
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_public_share_session_exchanges_for_guest_jwt_and_allows_view_routes(): void
    {
        $ownerToken = $this->userBearerToken();
        $share = $this->withBearer($ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'public',
            'defaultAccess' => 'view',
        ])->assertCreated();

        $publicToken = (string) $share->json('data.publicToken');

        $session = $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ]);
        $session->assertOk()
            ->assertJsonPath('role', 'guest');

        $guestJwt = (string) $session->json('access_token');
        $username = (string) $session->json('username');
        $this->assertMatchesRegularExpression('/^share:[a-f0-9]{32}$/', $username);

        $sessionKey = substr($username, strlen('share:'));
        $this->assertNotNull(
            DriveShareSession::query()->where('session_key', $sessionKey)->first(),
            'JWT sub must reference session_key, not primary key'
        );

        $this->withBearer($guestJwt)->getJson('/api/v1/files/children?path='.self::SHARE_ROOT)
            ->assertOk()
            ->assertJsonFragment(['name' => 'guest-note.md']);

        $this->withBearer($guestJwt)->getJson('/api/v1/files/children?path=/users/bob')
            ->assertNotFound();

        // Stars live on the member JMAP endpoint since #3222; a guest is refused there.
        $this->withBearer($guestJwt)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE, JmapCapabilities::FILENODE_STARS],
            'methodCalls' => [['FileNode/query', ['accountId' => 'bob', 'filter' => ['isStarred' => true]], 'q0']],
        ])->assertForbidden();

        $this->withBearer($guestJwt)->head('/api/v1/files/content?path='.self::SHARE_ROOT.'/guest-note.md')
            ->assertOk();

        $this->withBearer($guestJwt)->head('/api/v1/files/content?path='.self::SHARE_ROOT)
            ->assertNotFound();

        $this->withBearer($guestJwt)->postJson('/api/v1/files/directories?path='.self::SHARE_ROOT, [
            'name' => 'blocked.md',
            'type' => 'file',
        ])->assertNotFound();
    }

    public function test_public_share_password_protects_session_exchange(): void
    {
        $ownerToken = $this->userBearerToken();
        $share = $this->withBearer($ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'public',
            'defaultAccess' => 'view',
            'password' => 'super-secret',
        ])->assertCreated();

        $publicToken = (string) $share->json('data.publicToken');

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
            'password' => 'wrong',
        ])->assertUnauthorized()
            ->assertJsonPath('code', 'share_password_invalid');

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertUnauthorized()
            ->assertJsonPath('code', 'share_password_required');

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
            'password' => 'super-secret',
        ])->assertOk();
    }

    public function test_invalid_share_token_returns_unavailable(): void
    {
        $this->postJson('/api/v1/files/share-sessions', [
            'token' => 'deadbeefdeadbeefdeadbeefdeadbeef',
        ])->assertNotFound()
            ->assertJsonPath('code', 'share_unavailable');
    }

    public function test_revoked_public_share_returns_unavailable(): void
    {
        $ownerToken = $this->userBearerToken();
        $share = $this->withBearer($ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'public',
            'defaultAccess' => 'view',
            'password' => 'super-secret',
        ])->assertCreated();

        $publicToken = (string) $share->json('data.publicToken');
        $shareId = (string) $share->json('data.id');

        $this->withBearer($ownerToken)->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertOk();

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertStatus(410)
            ->assertJsonPath('code', 'share_unavailable')
            ->assertJsonPath('error', 'This share link is no longer available.');
    }

    public function test_public_token_is_hashed_and_column_dump_is_not_a_link(): void
    {
        $ownerToken = $this->userBearerToken();
        $share = $this->withBearer($ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'public',
            'defaultAccess' => 'view',
        ])->assertCreated();

        $publicToken = (string) $share->json('data.publicToken');
        $this->assertNotSame('', $publicToken);
        $this->assertNull($share->json('data.expiresAt'));

        $row = DriveShare::query()->where('id', (string) $share->json('data.id'))->first();
        $this->assertNotNull($row);
        $this->assertNull($row->getRawOriginal('public_token'));
        $this->assertSame(DriveShare::hashPublicToken($publicToken), (string) $row->public_token_hash);
        $this->assertSame($publicToken, $row->public_token_cipher);
        $this->assertNotSame($publicToken, (string) $row->getRawOriginal('public_token_cipher'));

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => $publicToken,
        ])->assertOk()->assertJsonPath('role', 'guest');

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => (string) $row->public_token_hash,
        ])->assertNotFound();

        $this->postJson('/api/v1/files/share-sessions', [
            'token' => (string) $row->getRawOriginal('public_token_cipher'),
        ])->assertNotFound();
    }
}
