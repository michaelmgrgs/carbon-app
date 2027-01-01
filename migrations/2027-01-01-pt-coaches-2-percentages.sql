-- Owner's percentages, 1 January 2027: Pola Adel and Mina Mohey 65%, everyone else 55%.
UPDATE coaches SET pt_percent = CASE WHEN coach_id IN (3, 6) THEN 65 ELSE 55 END WHERE pt_percent IS NULL AND active = TRUE;
