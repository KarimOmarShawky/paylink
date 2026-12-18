# PayLink Web

Professional React + TypeScript frontend for the PayLink Express API. English only.

## Run locally

Start the backend first from the repository root:

```powershell
docker compose up --build
```

Then run the frontend:

```powershell
cd web
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` to `http://localhost:3000`, so no CORS change is needed in development.

## Verify

```powershell
npm run typecheck
npm test
npm run build
```

## UX architecture

Navigation is grouped by user job: **Money** first, **Work queues** second, **Control** last. Desktop uses a grouped sidebar; mobile uses a five-item bottom bar. Bill payment is preview-locked: changing biller, service, reference or amount invalidates the fee preview, and financial/destructive actions require an explicit confirmation dialog.

## Coverage

- Customer: register, login, dashboard, wallet top-up, ledger history, biller catalog, bill inquiry/fee preview, pay bill, payment lookup/history, refund request/list, notifications.
- Agent: agent-assisted payment screen with commission preview; commission crediting remains backend-owned.
- Support: user lookup/upgrade/block/unblock, Unknown payment resolution, pending refund review, undelivered notification retry.
- Admin: dynamic limits, daily totals, fee-rule activation, zero-fee promotions, biller list/create.
- Reports: daily totals, reconciliation report list/detail, audit log.

## Honest backend gaps

- No list-my-payments endpoint: payments open by reference.
- Biller service/input-field admin endpoints exist, but detailed management forms are a later increment.
- Settlement-file upload UI is not included yet; reconciliation reports are readable.
- Token is kept in `sessionStorage` for refresh persistence. A production deployment should prefer a secure HttpOnly cookie session from the backend.
