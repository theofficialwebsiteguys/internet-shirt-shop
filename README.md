# Internet Shirt Shop

Independently hosted, made-to-order apparel storefront: Angular 22 (SSR) + Express + PostgreSQL,
with Stripe for payments and Printify for fulfillment.

The whole system runs locally in **mock mode** with no Stripe, Printify or email credentials. Mock
orders never reach a real print provider.

## Layout

| Path                     | What it is                                                              |
| ------------------------ | ----------------------------------------------------------------------- |
| `apps/api`               | Express API, Sequelize models and migrations, background job worker       |
| `apps/storefront`        | Angular 22 storefront, server-rendered, serves the public site            |
| `packages/shared-types`  | Type-only API contract shared by both apps                               |
| `docker/postgres`        | Local Postgres init scripts                                              |

## Requirements

- Node 24 (`.nvmrc`)
- Docker (for local PostgreSQL)

## Getting started

```bash
cp .env.example .env          # defaults run everything in mock mode
npm install
npm run db:up                 # start PostgreSQL on port 5433
npm run db:migrate
npm run db:seed
npm run admin:create          # prints a generated admin password once
```

Then run the two apps in separate terminals:

```bash
npm run dev:api               # http://localhost:3000
npm run dev:web               # http://localhost:4200
```

The storefront dev server proxies `/api` and `/sitemap.xml` to the API, so the browser stays on one
origin. In production the SSR server does the same when `API_PROXY_TARGET` is set.

## Useful scripts

| Command                   | What it does                                        |
| ------------------------- | --------------------------------------------------- |
| `npm run build`           | Build the API and the storefront                    |
| `npm test`                | API and storefront unit tests                       |
| `npm run typecheck`       | Typecheck the API                                   |
| `npm run db:migrate`       | Apply pending migrations                            |
| `npm run db:rollback`      | Roll back the last migration                        |
| `npm run db:seed`          | Seed sample catalogue data                          |

## Routes that are fixed by contract

These storefront paths are referenced from outside the Angular app and must not be renamed without
updating the API too:

- `sitemap.xml` advertises `/`, `/shop`, `/products/:slug`, `/collections`, `/collections/:slug`,
  `/size-guide`, `/faq`, `/contact`, `/shipping-returns`, `/privacy`, `/terms`
- Stripe and the mock gateway redirect to `/checkout/success`, `/checkout/cancel`, `/checkout/mock`
- Order emails link to `/track/:token`

## Deployment notes

- The storefront is server-rendered, so it needs a Node process. It cannot be hosted on a
  static-only host.
- `security.allowedHosts` in `apps/storefront/angular.json` must list the public hostname, or the
  SSR server answers `400 Bad Request` to every request.
- Set `API_PROXY_TARGET` to the API origin so the storefront and API share one origin.

## Known gaps

- There is no admin web UI yet. Admin functions are available on the `/api/admin/*` endpoints.
- `npm run dev`, `npm run mockups:generate` and `npm run test:e2e` reference `scripts/dev.mjs`,
  `scripts/generate-mock-mockups.mjs` and `e2e/playwright.config.ts`, which do not exist yet.
