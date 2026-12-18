-- 0055: everyone is discoverable by default. Profiles stay locked until a connection is confirmed; this only lets people be FOUND by name or username so introductions can start.
-- Existing accounts that sit at discoverable = false are mostly old defaults (0001 shipped with false), which made searches for real, correct members return nothing.
-- A person who switched it off themselves stays private: that choice is recorded (relationship_audit_events 'privacy_changed' with metadata.discoverable = false, or the older trust audit).
-- Nothing else about a profile changes. Nobody who explicitly opted out is exposed.
UPDATE users u SET discoverable = true, findable_by_name = true, discovery_notice_pending = false
 WHERE NOT u.discoverable AND u.account_status = 'active' AND u.username IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM relationship_audit_events e WHERE e.event_type = 'privacy_changed' AND e.actor_id = u.id AND e.metadata ->> 'discoverable' = 'false')
   AND NOT EXISTS (SELECT 1 FROM trust_audit_events e WHERE e.event_type = 'trust_privacy_changed' AND e.actor_id = u.id AND e.metadata ->> 'discoverable' = 'false');
ALTER TABLE users ALTER COLUMN discoverable SET DEFAULT true;
ALTER TABLE users ALTER COLUMN findable_by_name SET DEFAULT true;
