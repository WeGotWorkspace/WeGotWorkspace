# Contract parity

## Source of truth

1. `packages/api/openapi/openapi.json` (paths, responses, security) plus the schemas under `packages/api/openapi/schemas/**`
2. PHPUnit feature tests (authoritative at merge time)
3. Legacy runtime — **behavior reference only**, not copy-paste source

## Where schemas live

Every schema lives in exactly one file under `openapi/schemas/<domain>/`. `openapi.json` keeps `components.schemas` empty. `App\Services\Api\OpenApiSpecSource` merges the two, and so do the served `/api/openapi.json`, the contract tests and the TypeScript typegen (`packages/openapi-types`). A schema name in two files, or a schema in `openapi.json`, throws. `ServedOpenApiDocumentTest` fails when a `$ref` in the served document points at nothing (#3082).

After changing a schema, run `pnpm --filter @wgw/openapi-types typegen` and commit `packages/openapi-types/generated/`.

## Rules

- Same path, method, status code, JSON keys as contract
- Do not break `packages/apps` generated types until OpenAPI is intentionally versioned

## Not required

- Same class names, folders, static methods, or `*Kernel` patterns as legacy
- `DomainRouteService`-style mega-dispatcher

Implement parity by **tests passing**, not by wrapping old handlers.
