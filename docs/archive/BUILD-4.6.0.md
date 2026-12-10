# Build 4.6.0 — development

Not ready for production. Based on 4.5.6.

Approved scope:
- Admin reset of non-admin accounts only; manual or generated temporary password, 24-hour expiry.
- All users can change own password with current password verification.
- Minimum 8 characters; no additional complexity requirement.
- Mandatory temporary password replacement with server-side business access restriction.
- Revoke old sessions and restrict old access tokens; require fresh sign-in.
- Display password status in User Management; audit operations without password values.
- New registrations sign in normally after existing approval process.
- Preserve existing modules, records, and five-minute idle timeout.

Implementation and integration tests pending. Do not merge or publish until verified.
