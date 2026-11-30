# Security Specification — UNICA Firestore Rules

## 1. Data Invariants
1. Every `/organizations/{orgId}` document belongs to a single verified Google account (`ownerUid == request.auth.uid`), with `orgId == request.auth.uid` or verified ownership via `get()`.
2. Every subcollection document (`board_users`, `sessions`, `cycles`, `members`, `share_purchases`, `loan_accounts`, `loan_requests`, `loan_payments`, `interest_accruals`, `meetings`, `treasurer_counts`, `attendance`, `dietas`, `expenses`, `agreements`, `liquidations`, `early_withdrawals`, `audit_corrections`) MUST carry `ownerUid == request.auth.uid` and verify parent `/organizations/{orgId}` existence and ownership on writes.
3. No document contains unvalidated shadow fields (`data.keys().hasAll(...)` + `data.keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update).
4. All `createdAt` and `updatedAt` fields MUST equal `request.time`; `ownerUid` and `createdAt` are immutable after creation.
5. `audit_corrections` and `early_withdrawals` and `interest_accruals` are append-only immutable audit/ledger records (updates rejected; deletions allowed only during explicit organization wipe/member delete by the verified owner).
6. List queries NEVER invoke `get()` or `exists()` and ALWAYS evaluate `resource.data.ownerUid == request.auth.uid`.
7. `/member_portals/{portalId}` stores read-only individual member financial snapshots keyed by a 64-character lowercase hex SHA-256 hash of the normalized member phone (`isValidPortalId(portalId)`). Direct `list` is restricted strictly to the verified `ownerUid`; unauthenticated `get` requires knowing the exact 64-character SHA-256 `portalId` and contains no `dni`, `address`, or unmasked phone PII.

## 2. Dirty Dozen Adversarial Payloads (Must All Return `PERMISSION_DENIED`)
1. **Unauthenticated read/write**: Any request on `/organizations/...` or `/member_portals` `list`/writes with `request.auth == null`.
2. **Unverified email**: Write attempt with `request.auth.token.email_verified == false`.
3. **Identity spoofing on create**: Creating `/organizations/otherUid/members/1` or `/member_portals/{id}` with `ownerUid = "otherUid"`.
4. **Cross-tenant list scraping**: `list` on `/organizations/victimUid/members` or `/member_portals` without `resource.data.ownerUid == request.auth.uid`.
5. **Shadow field injection**: Creating a member or portal snapshot with extra field `isAdmin: true`.
6. **Update-Gap attack**: Updating `members/1` or `member_portals/{id}` to mutate `ownerUid`, `portal_id`, or `createdAt`.
7. **Timestamp spoofing**: Creating a share purchase or portal snapshot with a client-supplied past/future `createdAt` instead of `request.time`.
8. **Resource poisoning**: Creating a document with a 200KB string in `observations`, oversized array in `member_portals`, or `id` exceeding limits / invalid characters.
9. **Orphaned subcollection write**: Writing `/organizations/nonExistentOrg/members/1` or `/member_portals/{id}` without an existing parent organization document.
10. **Invalid enum injection**: Creating a `loan_requests` document with `status: "gratis"` or `member_portals` with invalid `status`.
11. **Immutable ledger tampering**: Attempting `update` on `audit_corrections/1`.
12. **PII leak via `get`**: Calling `get` on `/organizations/victimUid/members/1` as another signed-in user, or calling `get` on `/member_portals/badid` with non-64-hex ID.

## 3. Verification
Run `npx eslint DRAFT_firestore.rules` and `npx eslint firestore.rules` with `@firebase/eslint-plugin-security-rules` until 0 vulnerabilities remain, then deploy via `DeployRules`.
