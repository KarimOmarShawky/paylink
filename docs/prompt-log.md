# Prompt Log

| Date | Author | Stage | Tool and model | Prompt | Summary of answer | Verdict (accepted/fixed/rejected) and why |
|---|---|---|---|---|---|---|
| 2026-11-22 | Karim | Setup | Instinct assistant | Walk me step by step through Phase 1: set up GitHub and Docker and give me a prompt for each step | Step-by-step plan: private repo, clone, folder structure, prompt log, then Docker and NestJS | Accepted: steps were clear and matched the brief |
| 2026-11-22 | Karim | Implementation | Instinct assistant | Give me the commands to create the NestJS skeleton for PayLink on a feature branch | git checkout -b feat/nest-skeleton, npx @nestjs/cli new api, plus advice on the setup questions (CJS with Jest, skip extras) | Accepted: lint, build and test passed |
| 2026-11-22 | Karim | Implementation | Instinct assistant | Add a GET /health endpoint and a unit test for it | HealthController returning { status: 'ok' } and a plain unit test that created the controller with new | Fixed: the test failed with "Must use import to load ES Module" (Jest and Nest 12 ESM). I asked again with the error and the jest config. The fix was to write the test with Test.createTestingModule like the scaffold test. Better prompt: include the error output and the jest.config.ts |
| 2026-11-22 | Karim | Implementation | Instinct assistant | Commit the skeleton and push it | git add ., commit and push commands, with no .gitignore | Fixed: node_modules and the build cache were committed. I noticed it myself, added .gitignore, ran git reset --soft main and recommitted clean. Better prompt: ask for the .gitignore as part of the skeleton step |
| 2026-11-24 | Nada Nabil | Requirements: problem summary and stakeholders | Claude (Sonnet 5.5) | **Role:** Senior Requirements Engineer and Product Owner.<br>**Context:** I attach the PayLink Year Work Project Student Brief. PayLink is a bill-payment and wallet backend for Egypt.<br>**Task:** Write a problem summary in natural words and list all stakeholders with their roles.<br>**Constraints:** Use only the attached brief. Do not invent features. Mention the modules, the billers, the payment life cycle and the ElectroCo v2 change.<br>**Output:** Section "Problem Summary" in short paragraphs, then a table "Stakeholders" with columns Stakeholder and Role. | The problem summary and stakeholders list are accurate and cover the main requirements of the PayLink project. I agree with the answer overall. I only made a small modification by removing the last two stakeholders (Engineering Team and Instructors & TAs), as they are project-related participants rather than direct system stakeholders. | **Accepted:** The answer is clear, comprehensive, and aligned with the project brief. Only minor edits were made to the stakeholder list. |
| 2026-11-24 | Nada Nabil | Requirements: 25 user stories | Claude (Sonnet 5.5) | **Role:** Senior Requirements Engineer and Product Owner.<br>**Context:** PayLink brief, section 3.2 (FR-1 to FR-28) and section 2.7 (8 hard cases).<br>**Task:** Turn the functional requirements into 25 user stories (US-01 to US-25) with priorities and acceptance criteria.<br>**Constraints:** Use only the brief. Priorities Must, Should or Could as in the brief. Acceptance criteria must be strictly Given / When / Then. Cover all 28 FR items.<br>**Output:** For each story: ID, title, priority, "As a / I want / so that", and a list of acceptance criteria.<br> | The 25 user stories were reviewed against the original PayLink brief. Three actual issues were corrected: an unsupported duplicate-registration criterion was removed from US-01, the payment failure and hold-release wording was corrected in US-08, and the notification wording was clarified in US-19. The remaining criteria were kept unchanged. | **Fixed:** Only the criteria containing actual errors were modified, while preserving the original structure and requirements. |
| 2026-11-24 | Nada Nabil | Requirements: non-functional requirements, ambiguities and decisions | Claude (Sonnet 5.5) | **Role:** Senior Requirements Engineer and Product Owner.<br>**Context:** PayLink brief, section 3.3 (quality targets) and section 2.6 (business rules).<br>**Task:** Write at least 6 measurable non-functional requirements with priorities, then list the ambiguities found in the brief and the decision for each.<br>**Constraints:** Use only the brief. Each NFR needs an exact number or target and a way to measure it. Priority Must, Should or Could. Decisions must follow the brief and not add outside features.<br>**Output:** A table "Non-Functional Requirements" (ID, quality, target, how measured, priority) and a numbered list "Ambiguities and Decisions".<br> | The first draft produced 9 non-functional requirements and 16 ambiguity items were reviewed against the PayLink brief. Performance was upgraded to Must, auditability was tightened to require an independent audit record per money movement with no shared records, unsupported simulated-provider and push-retry assumptions were removed, and the ambiguities were consolidated into 8 brief-grounded items with clear decisions. | **Fixed:** Only NFRs and ambiguities containing errors or unsupported assumptions were corrected, while preserving the structure and brief-grounded requirements. | | 2026-11-24 | OmarRagab | Design: Use Case Diagram | Antigravity | You are a Senior Software Architect and designing an use case diagram for paylink system.
**Task:**
Design a comprehensive, production-grade UML Use Case Diagram for the "PayLink" digital wallet and bill-payment backend system. You must deliver the diagram using valid Mermaid.js flowchart syntax, fully traced to all functional requirements (FR-1 through FR-28) and the two-phase payment commitment lifecycle.
**Actors:**
Customer, Agent, Admin, Support employee, Billers (external: ElectroCo, AquaCo, TopUpNet, NetCo optional), SMS/push provider (external), Scheduler/time.
**Input / Requirements:**
- A customer can register and has a basic verification level.
- A customer can be upgraded to verified, which raises limits.
- A customer can view wallet balance (available and held) and transaction history.
- A customer can top up the wallet (simulated card or agent cash).
- Every balance change creates a ledger entry; balances are computed from the ledger.
- An admin can add, edit and disable billers and services.
- A customer can see the list of billers and the input fields each requires.
- A customer can run a bill inquiry and see the amount, fee and total before paying.
- A customer can pay a bill from the wallet. A repeated request with the same idempotency key returns the original result.
- A payment follows the life cycle in section 2.5 and no other transitions.
- Funds are held before the biller is called and released if the payment fails.
- A payment that times out becomes Unknown and is re-queried by the retry rule.
- The system accepts asynchronous callbacks from TopUpNet and ignores duplicates.
- The system supports at least 3 billers with different formats (ElectroCo, AquaCo, TopUpNet).
- Fees follow the rules in section 2.6, including the promotion period.
- An agent can pay on behalf of a customer and earns commission.
- Payments above the single-payment limit or the daily limit are rejected with a clear reason.
- More than 5 payments in 60 seconds blocks the account for 10 minutes.
- A support employee can search a payment by reference and see its full history.
- A support employee can block and unblock an account.
- A customer receives an SMS and a push message on completion and on failure.
- Failed notifications are retried 3 times then marked undelivered.
- An admin can edit fee and limit values without redeploying.
- Every money movement and admin action is written to an audit log.
- The system produces a daily reconciliation report from a settlement file.
- A customer can request a refund of a completed payment; support approves it.
- An admin can view daily totals: payments, fees earned, commissions paid, failures per biller.
**Constraints:**
Notation & Tool: Valid Mermaid.js (flowchart LR).
UML Syntax Compliance: Use stadium/oval shapes for all use cases (["UC Name"]) and quoted labels for relationships |"<<include>>"| and |"<<extend>>"|.
Keep the design simple.
**Expected Output:**
Mermaid file for use case diagram. | It returned the Mermaid file for Use Case Diagram, covered all the requirements and the actors. | **Fixed:** There were some design issues, such as the background and some of the lines, but I fixed them manually. |