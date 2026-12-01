-- Working hours are 10 am to 6 pm, with no grace period. Past days keep their marks.
INSERT INTO settings (key, value) VALUES ('shift_start', '10:00'), ('shift_end', '18:00')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
DELETE FROM settings WHERE key = 'grace_min';
