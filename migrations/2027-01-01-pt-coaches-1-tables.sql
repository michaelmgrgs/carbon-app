-- Step 1: run BEFORE the new code goes live. Only adds; the old code ignores all of it.
-- Each coach's cut of Personal Training sales (55 = 55%). Empty = not set.
ALTER TABLE coaches ADD COLUMN IF NOT EXISTS pt_percent NUMERIC(5,2) CHECK (pt_percent BETWEEN 0 AND 100);
-- Which coach trains each PT sale. Kept apart so member subscriptions are never touched.
CREATE TABLE IF NOT EXISTS pt_assignments (
  subscription_id INTEGER PRIMARY KEY REFERENCES user_subscriptions(subscription_id) ON DELETE CASCADE,
  coach_id INTEGER NOT NULL REFERENCES coaches(coach_id),
  assigned_by INTEGER,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- PT part of a monthly payment, saved as it was when calculated. total_amount = classes + PT.
ALTER TABLE coach_payments ADD COLUMN IF NOT EXISTS pt_amount NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE coach_payments ADD COLUMN IF NOT EXISTS pt_details JSONB NOT NULL DEFAULT '[]';
