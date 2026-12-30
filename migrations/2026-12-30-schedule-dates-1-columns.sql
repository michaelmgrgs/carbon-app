-- Step 1: run BEFORE the new code goes live. Only adds empty columns; the old code ignores them.
-- A class runs from active_from to active_until (both included). Empty = no limit.
-- Old classes get an end date instead of being deleted: deleting a class also deletes its members' bookings.
ALTER TABLE classes_schedule ADD COLUMN IF NOT EXISTS active_from DATE;
ALTER TABLE classes_schedule ADD COLUMN IF NOT EXISTS active_until DATE;
