-- Step 1: new columns. Run BEFORE deploying the code. Existing rows keep every value they had.
ALTER TABLE gym_packages ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'class';
ALTER TABLE gym_packages ADD COLUMN IF NOT EXISTS people INTEGER NOT NULL DEFAULT 1;
ALTER TABLE package_requests ADD COLUMN IF NOT EXISTS partner_user_id INTEGER;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS partner_user_id INTEGER;
UPDATE gym_packages SET category = 'pt' WHERE package_id IN (61, 89, 91);
