-- Every person has their own shift (India time), 10 am to 6 pm unless changed under People.
ALTER TABLE users ADD COLUMN shift_start TEXT NOT NULL DEFAULT '10:00';
ALTER TABLE users ADD COLUMN shift_end TEXT NOT NULL DEFAULT '18:00';
-- Check-out reminders now follow each person's shift, so they're tracked per day and person.
ALTER TABLE attendance ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0;
UPDATE attendance SET reminded = 1 WHERE date <= (SELECT value FROM settings WHERE key = 'reminders_sent_on');
