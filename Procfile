# Heroku process types for the API.
#
# The web process also runs the background job worker in-process (see
# apps/api/src/server.ts), so one dyno is enough. To split them, set
# JOB_PROCESSING_ENABLED=false and scale the worker process below.
#
# Migrations run in the release phase, so a failed migration aborts the release
# instead of leaving a new dyno running against an old schema.
release: npm run db:migrate:prod -w @iss/api
web: npm start
worker: node apps/api/dist/worker.js
