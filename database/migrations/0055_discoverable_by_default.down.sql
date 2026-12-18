-- The defaults go back; accounts made discoverable by 0055 stay as they are (undoing that would silently hide people who now expect to be found).
ALTER TABLE users ALTER COLUMN discoverable SET DEFAULT true;
