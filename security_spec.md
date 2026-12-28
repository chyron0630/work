# Security Specification — NWT0582 Traffic Violation & Analytics System

## 1. Data Invariants
1. **Default Deny**: All unmatched Firestore paths deny read and write (`match /{document=**} { allow read, write: if false; }`).
2. **Verified Identity Ownership**: All writes and scoped list queries to `/violations/{violationId}` and `/trafficFlowLogs/{logId}` require an authenticated, email-verified operator (`request.auth != null && request.auth.token.email_verified == true`), and `ownerId` must strictly equal `request.auth.uid`.
3. **Immutable Audit Fields**: `ownerId`, `cameraId`, `lawCode`, `createdAt`, and `screenshotUrl` cannot be altered after creation.
4. **Temporal Integrity**: `createdAt` on create and `updatedAt` on update must equal `request.time`.
5. **Terminal State Locking**: Once a violation record reaches a terminal review status (`confirmed` or `dismissed`), standard operators cannot mutate `status` again (only a verified admin override can correct mistaken adjudication).
6. **Strict Schema & Volumetric Bounds**: No shadow fields (`hasOnly`), strict string `.size()` limits matching `firebase-blueprint.json`, valid document IDs (`isValidId`), and bounded numeric ranges (`confidence` in `[0, 1]`, non-negative traffic counts).
7. **No Base64 Blobs in Firestore**: `screenshotUrl` is capped at 300 characters and stores only the relative evidence API path.

## 2. The Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated List Scrape**: Unauthenticated `list` on `/violations` -> DENIED.
2. **Cross-Tenant Read**: Operator B `get` on Operator A's `/violations/{id}` -> DENIED.
3. **Identity Spoofing on Create**: Operator A creates a violation with `ownerId: "victim-uid"` -> DENIED.
4. **Shadow Field Injection**: Create payload with extra field `isAdminApproved: true` -> DENIED (`hasOnly` check).
5. **ID Poisoning**: Document ID containing spaces/slashes or >128 chars -> DENIED (`isValidId`).
6. **Timestamp Forgery**: Create payload with backdated client `createdAt` != `request.time` -> DENIED.
7. **Base64 Payload Exhaustion**: `screenshotUrl` with 500KB data URI (>300 chars) -> DENIED.
8. **Invalid Law Code Injection**: `lawCode: "DROP TABLE"` failing `^TW-[0-9\-]+$` -> DENIED.
9. **Terminal State Re-opening**: Standard operator updating `status` from `confirmed` back to `pending` -> DENIED.
10. **Value Poisoning on Update**: Updating `status` to boolean `true` or invalid string `"hacked"` -> DENIED (`isValidViolationRecord` runs on update).
11. **Unverified Admin Email Spoof**: Request with admin email claim but `email_verified: false` -> DENIED.
12. **Flow Log Tampering**: Updating an immutable historical `/trafficFlowLogs/{logId}` entry -> DENIED (`allow update: if false`).
