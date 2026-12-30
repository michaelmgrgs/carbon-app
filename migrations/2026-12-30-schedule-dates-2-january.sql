-- Step 2: run AFTER the new code is live (older code ignores the dates and would show both schedules).
-- January 2027 schedule, Sheraton. Nothing is deleted; old classes end on 31 December 2026. Safe to run twice.
-- Coaches for the four new slots are not decided: coach_id can't be empty so it holds the owner (1), and
-- class_coaches gets no row, so the schedule page shows no coach until one is chosen with Edit.
BEGIN;
-- Sat 6:30 PM Strength & Conditioning, Mon + Wed 8 PM Box/Bootcamp, Tue 9 PM Mobility
UPDATE classes_schedule SET active_until = '2026-12-31', updated_at = NOW()
WHERE class_id IN (28, 7, 10, 17, 19, 44) AND active_until IS NULL;

WITH wanted(class_name, coach_id, day_of_week, start_time, end_time, capacity) AS (VALUES
  ('Strength & Conditioning', 5, 'Saturday', TIME '10:30', TIME '11:30', NULL::int),
  ('Hinge & Pull / Squat & Push', 1, 'Monday', TIME '20:00', TIME '21:00', 20),
  ('Hinge & Pull / Squat & Push', 1, 'Wednesday', TIME '20:00', TIME '21:00', 20),
  ('Box', 1, 'Tuesday', TIME '21:00', TIME '22:00', NULL),
  ('Bootcamp', 1, 'Tuesday', TIME '21:00', TIME '22:00', NULL)
), added AS (
  INSERT INTO classes_schedule (class_name, coach_id, branch_name, day_of_week, start_time, end_time, capacity, active_from)
  SELECT w.class_name, w.coach_id, 'Sheraton', w.day_of_week, w.start_time, w.end_time, w.capacity, DATE '2027-01-01'
  FROM wanted w
  WHERE NOT EXISTS (SELECT 1 FROM classes_schedule s WHERE s.branch_name = 'Sheraton' AND s.class_name = w.class_name
                    AND s.day_of_week = w.day_of_week AND s.start_time = w.start_time AND s.active_until IS NULL)
  RETURNING class_id, coach_id
)
INSERT INTO class_coaches (class_id, coach_id) SELECT class_id, coach_id FROM added WHERE coach_id <> 1;
COMMIT;
