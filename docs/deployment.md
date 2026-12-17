# PayLink Deployment Guide
## Prerequisites
- Docker Desktop with Docker Compose
- Git
- Node.js 24 and npm
## Environment Configuration
Review api/.env.example. Configure strong JWT and database secrets. Never commit production secrets.
## Start Services
From the api directory run: docker compose up -d --build
Services: PayLink API, PostgreSQL 16, Redis 7. The API waits for database and Redis health checks.
## Database Migrations
Migrations are not automatically applied. For a fresh database, apply SQL files in filename order. For existing databases, apply only pending migrations.
## Health Check
Endpoint: GET /health
Test: Invoke-RestMethod http://localhost:3000/health
Check containers: docker compose ps
## CI/CD
GitHub Actions runs lint, build, tests, coverage, and Docker build on pushes and pull requests. Pushes to main publish the API image to GHCR. The workflow does not automatically deploy to production.
## Production Notes
Use strong secrets. Back up the database before migrations. Configure production PostgreSQL, Redis, and biller settings. Verify health and logs after deployment.
## Rollback
See rollback.md for rollback instructions and database migration precautions.
