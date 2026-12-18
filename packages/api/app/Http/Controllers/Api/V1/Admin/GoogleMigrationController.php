<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Models\GoogleMigrationRun;
use App\Services\GoogleMigration\Client\GoogleAuthException;
use App\Services\GoogleMigration\Client\GoogleRequestException;
use App\Services\GoogleMigration\GoogleConnection;
use App\Services\GoogleMigration\GoogleMigrationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Admin endpoints for moving a whole Google Workspace organization (Epic #2930). */
final class GoogleMigrationController
{
    public function __construct(private GoogleConnection $connection, private GoogleMigrationService $migration) {}

    public function show(): JsonResponse
    {
        $run = GoogleMigrationRun::query()->orderByDesc('id')->first();

        return response()->json([
            'connection' => $this->connection->summary(),
            'run' => $run === null ? null : $this->migration->progress($run),
            'tabDriveLimitBytes' => GoogleMigrationService::tabDriveLimit(),
        ]);
    }

    public function connect(Request $request): JsonResponse
    {
        $key = $request->input('key');
        $admin = $request->input('adminEmail');
        $hosted = $this->connection->isHosted();
        if (! is_string($admin) || filter_var($admin, FILTER_VALIDATE_EMAIL) === false || (! $hosted && (! is_string($key) || $key === ''))) {
            throw new ApiHttpException(400, $hosted ? 'Send the email of a Google super admin.' : 'Send the service-account key file and the email of a Google super admin.', 'bad_request');
        }
        try {
            $this->connection->save(is_string($key) ? $key : null, $admin);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->json(['connection' => $this->connection->summary()]);
    }

    public function disconnect(): JsonResponse
    {
        $this->connection->forget();

        return response()->json(['ok' => true]);
    }

    public function test(): JsonResponse
    {
        return $this->google(fn (): array => $this->migration->testAccess());
    }

    public function inventory(): JsonResponse
    {
        return $this->google(fn (): array => $this->migration->inventory());
    }

    public function start(Request $request): JsonResponse
    {
        $principal = (array) $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $options = $request->input('options');
        if (! is_array($options)) {
            throw new ApiHttpException(400, 'options is required.', 'bad_request');
        }

        return $this->google(function () use ($principal, $options): array {
            $run = $this->migration->start((string) ($principal['username'] ?? ''), $options);

            return $this->migration->progress($run);
        }, 201);
    }

    public function showRun(string $runId): JsonResponse
    {
        return response()->json($this->migration->progress($this->run($runId)));
    }

    public function step(string $runId): JsonResponse
    {
        $run = $this->run($runId);
        $seconds = (float) config('wgw.google_migration.step_seconds', 20);
        $limit = (int) ini_get('max_execution_time');
        if ($limit > 0) {
            $seconds = min($seconds, $limit * 0.5);
        }

        return $this->google(fn (): array => $this->migration->step($run, $seconds));
    }

    public function cancel(string $runId): JsonResponse
    {
        $run = $this->run($runId);
        $this->migration->cancel($run);

        return response()->json($this->migration->progress($run->refresh()));
    }

    public function report(string $runId): JsonResponse
    {
        return response()->json($this->migration->report($this->run($runId)));
    }

    private function run(string $runId): GoogleMigrationRun
    {
        return GoogleMigrationRun::query()->find((int) $runId)
            ?? throw new ApiHttpException(404, 'Move not found.', 'not_found');
    }

    /** @param \Closure(): array<string, mixed> $call */
    private function google(\Closure $call, int $status = 200): JsonResponse
    {
        try {
            return response()->json($call(), $status);
        } catch (GoogleAuthException $e) {
            throw new ApiHttpException(422, $e->getMessage(), 'google_auth');
        } catch (GoogleRequestException $e) {
            throw new ApiHttpException(502, $e->getMessage(), 'google_unavailable');
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        } catch (\RuntimeException $e) {
            if ($e instanceof ApiHttpException) {
                throw $e;
            }
            throw new ApiHttpException(409, $e->getMessage(), 'conflict');
        }
    }
}
