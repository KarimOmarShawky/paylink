
# Deployment Rollback Guide

## 1. Purpose

This document explains how to roll back the PayLink API to a previously working version if a new release causes errors or unexpected behavior.

## 2. When to Roll Back

Rollback may be required when:
- The deployed API fails to start.
- Health checks fail after deployment.
- Critical API endpoints return unexpected errors.
- The application causes serious database or payment processing issues.

## 3. Rollback Using Docker Compose

This project uses Docker Compose to build the API image locally from the repository Dockerfile.

Before deploying a new release, record the commit SHA of the last known-good version.

To roll back:

### Step 1: Identify the Known-Good Commit

Find the commit SHA of the last stable version.

### Step 2: Switch to the Stable Version

From the repository root, run:

```bash
git switch --detach <known-good-commit-sha>
```

### Step 3: Build the API Image Locally

From the repository root (the root Compose file is the full stack,
including the mock billers), build the API service:

```bash
docker compose build app
```

### Step 4: Restart the API Service

```bash
docker compose up -d app
```

## 4. Verify the Rollback

Check the running containers:

```bash
docker compose ps
```

Check the API logs:

```bash
docker compose logs --tail=100 app
```

Check the API health endpoint:

```bash
curl http://localhost:3000/health
```

Verify that:
- The API container is running and healthy.
- The health endpoint responds successfully.
- Critical API operations work as expected.

## 5. Database Considerations

Rolling back the API code does not automatically reverse database migrations.

Before deployment:
- Back up the database.
- Review migration changes.
- Ensure migrations are backward-compatible whenever possible.

Never manually delete or modify production data as part of a rollback without an approved recovery plan.

Migration `012` only adds reconciliation outbox/report/resolution
tables and columns, a source-event unique index and the
`biller_mismatch` difference type;
older code can run against it, but it will not resolve Unknown
payments or relay unpublished settlement intakes. Do not drop the
intake/processed tables during rollback: they are the dedupe and
audit evidence that prevents a second report or money movement.

## 6. Post-Rollback Actions

- Notify the development team.
- Record the deployment failure and rollback reason.
- Investigate the root cause.
- Fix the issue and run tests before attempting another deployment.

## 7. Important Notes

- The API Docker Compose service name is `app`, not `api`.
- The API image is built locally using Docker Compose.
- This rollback procedure does not require pulling images from GHCR.
- Always verify the API health endpoint after rollback.
- After completing the rollback, return to the intended development branch when appropriate.
