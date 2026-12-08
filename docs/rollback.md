
# Deployment Rollback Guide

## 1. Purpose

This document explains how to roll back the PayLink API deployment if a new release causes errors or unexpected behavior.

## 2. When to Roll Back

Rollback may be required when:
- The deployed API fails to start.
- Health checks fail after deployment.
- Critical API endpoints return unexpected errors.
- The application causes serious database or payment processing issues.

## 3. Rollback Using Docker Image

The deployment pipeline publishes the latest API image to GitHub Container Registry (GHCR).

Before deploying a new release, record the currently working image tag or digest.

To roll back:

1. Identify the previously working image tag or digest.
2. Update the deployment configuration to use that image instead of the latest image.
3. Restart the API service.

Example:

```bash
docker pull ghcr.io/OWNER/REPOSITORY/api:PREVIOUS_TAG
```

Update the image in your deployment configuration:

```yaml
services:
  api:
    image: ghcr.io/OWNER/REPOSITORY/api:PREVIOUS_TAG
```

Then restart the service:

```bash
docker compose up -d api
```

Replace `OWNER`, `REPOSITORY`, and `PREVIOUS_TAG` with the actual repository details and previously working image tag.

## 4. Verify the Rollback

After restarting:

```bash
docker compose ps
docker compose logs api
```

Verify that:
- The API container is running and healthy.
- The health endpoint responds successfully.
- Critical API operations work as expected.

## 5. Database Considerations

Rolling back the API image does not automatically reverse database migrations.

Before deployment:
- Back up the database.
- Review migration changes.
- Ensure migrations are backward-compatible whenever possible.

Never manually delete or modify production data as part of a rollback without an approved recovery plan.

## 6. Post-Rollback Actions

- Notify the development team.
- Record the deployment failure and rollback reason.
- Investigate the root cause.
- Fix the issue and run tests before attempting another deployment.
