# Mock billers

One dependency-free Node program (`server.js`), run three times by the
root `docker-compose.yml`:

| Service | Port | Protocol |
|---|---|---|
| `electroco-mock` | 4001 | REST/JSON v2, amounts in piastres, `x-signature` HMAC-SHA256 |
| `aquaco-mock` | 4002 | SOAP-style XML at `/soap`, rejects payments above the bill |
| `topupnet-mock` | 4003 | REST/JSON, answers `accepted`, then calls the callback URL |

Inquiry bills are fixed: ElectroCo 350.00 EGP, AquaCo 180.50 EGP,
TopUpNet the requested top-up amount (default 50.00 EGP).

Deterministic failure triggers, by account/bill reference suffix:

- `...0000` — payment refused (hard case 3)
- `...9999` — answer delayed 12s, past the 10s biller timeout (hard case 2)
- `...7777` — TopUpNet sends the same callback twice (hard case 6)

Environment: `BILLER`, `PORT`, `ELECTROCO_HMAC_SECRET`,
`TOPUPNET_CALLBACK_URL`, `TOPUPNET_CALLBACK_SECRET`,
`MOCK_CALLBACK_DELAY_MS` (default 2000), `MOCK_SLOW_DELAY_MS`
(default 12000).

Run one locally without Docker:

```bash
BILLER=topupnet PORT=4003 node mocks/server.js
curl localhost:4003/health
```
