-- F-05-013: Add a CHECK constraint on invitations.role so that only valid
-- role values ('admin', 'member', 'viewer') can be inserted at the DB level.
--
-- invitations.role is a plain text column (deprecated path, will be removed
-- with ADR 0004 sunset in v0.2.0). Until then a CHECK is the cheapest guard
-- against accidental bad values surviving the Zod-only server-side validation.
--
-- Strategy: NOT VALID so that the ADD CONSTRAINT DDL is lock-free (does not
-- scan existing rows). A separate VALIDATE CONSTRAINT below acquires only a
-- SHARE UPDATE EXCLUSIVE lock and can run concurrently with reads/writes.

ALTER TABLE invitations
  ADD CONSTRAINT invitations_role_check
  CHECK (role IN ('admin', 'member', 'viewer'))
  NOT VALID;

-- Validate asynchronously (no long lock). Run this after deploy + during a
-- low-traffic window if the table is large. For most deployments the row count
-- is small enough that this completes in milliseconds.
ALTER TABLE invitations VALIDATE CONSTRAINT invitations_role_check;
