-- F-20-006: add locale column to invitations so the reminder cron can send
-- follow-up emails in the same language as the original invite.
-- Existing rows default to 'en'; new rows are set from the inviting user's locale.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS locale text NOT NULL DEFAULT 'en';
