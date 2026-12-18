# Deployment Comparison

PayLink's submitted deployment is local: the root Docker Compose stack
(API, PostgreSQL 16, Redis 7, and the three mock billers) on a team
laptop, with the API image published to GHCR by CI. The brief asks how
this compares with two cloud options in cost, scaling, and risk.

| | Local Compose (submitted) | Cloud virtual machine | Managed container service |
|---|---|---|---|
| Cost | Zero hosting cost; runs on a laptop we already have | Fixed monthly rent for one VM, paid even when idle; cheapest cloud option that runs the same Compose file unchanged | Pay per running container/CPU/memory; small at low traffic, grows with use; managed database and Redis add separate monthly lines |
| Scaling | One machine only; the busiest-day target (100 payments/sec) is bounded by that laptop, and there is no second copy if it sleeps or dies | Still one machine unless we add a load balancer and more VMs by hand; vertical scaling (bigger VM) is easy, horizontal is manual | Horizontal scaling is built in: more API containers behind a load balancer; the modular monolith scales as one unit, and Redis Streams consumers can be added per module later |
| Risk | Highest availability risk: power, network, and one disk; fine for a demo, not for holding real customer money. Secrets stay on the laptop | We own patching, backups, and monitoring; a single VM is still a single point of failure, but it is always on and reachable | Lowest operational risk: managed restarts, health checks, and managed PostgreSQL backups; new risks are vendor lock-in, cost surprises, and needing real secret management and TLS before real money |
| Fit for PayLink | Right for this submission: free, reproducible from a clone, mock billers included | The natural first production step: same Compose stack, always on, predictable cost | The right step when traffic or availability requirements outgrow one machine; needs managed secrets finished first |

Our judgement: local Compose is correct for grading and demos, a cloud
VM is the cheapest honest production step because nothing in the stack
changes, and a managed container service is where the design goes when
scaling and availability matter more than cost. The module boundaries
and Redis Streams events were chosen so that step does not require
rewriting the payment flow.
