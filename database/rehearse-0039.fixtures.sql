-- Legacy-shaped users as they exist BEFORE 0039 (discoverable/findable_by_name defaulted to false then).
INSERT INTO users (email, display_name, username, account_status, discoverable, findable_by_name) VALUES
 ('fx1@x.test','Default open',            'fx_01_open',           'active',  true,  true),
 ('fx2@x.test','Explicit private',        'fx_02_private',        'active',  false, false),
 ('fx3@x.test','Proven name opt-out',     'fx_03_audit_optout',   'active',  true,  false),
 ('fx4@x.test','Legacy default name off', 'fx_04_default_off',    'active',  true,  false),
 ('fx5@x.test','No username yet',         NULL,                   'active',  false, false),
 ('fx6@x.test','Suspended private',       'fx_06_suspended',      'suspended', false, false),
 ('fx7@x.test','Deleted legacy',          'fx_07_deleted',        'deleted', true,  false),
 ('fx8@x.test','Audit by someone else',   'fx_08_other_actor',    'active',  true,  false),
 ('fx9@x.test','Conflicting flags',       'fx_09_conflict',       'active',  false, true),
 ('fx10@x.test','Audit says name on',     'fx_10_audit_on',       'active',  true,  false),
 ('fx11@x.test','Other privacy change',   'fx_11_other_change',   'active',  true,  false),
 ('fx12@x.test','No audit history, open', 'fx_12_no_audit',       'active',  true,  true);
INSERT INTO trust_audit_events (event_type, actor_id, subject_type, metadata)
 SELECT 'trust_privacy_changed', id, 'user', '{"findableByName":"false"}'::jsonb FROM users WHERE username = 'fx_03_audit_optout';
INSERT INTO trust_audit_events (event_type, actor_id, subject_type, metadata)
 SELECT 'trust_privacy_changed', id, 'user', '{"findableByName":"false"}'::jsonb FROM users WHERE username = 'fx_01_open'; -- someone ELSE's audit row, attached to a different actor below
DELETE FROM trust_audit_events WHERE actor_id = (SELECT id FROM users WHERE username = 'fx_01_open');
INSERT INTO trust_audit_events (event_type, actor_id, subject_type, metadata)
 SELECT 'trust_privacy_changed', (SELECT id FROM users WHERE username = 'fx_01_open'), 'user', '{"findableByName":"false"}'::jsonb; -- fx_01 once opted out, later re-enabled (row exists, flags now true)
INSERT INTO trust_audit_events (event_type, actor_id, subject_type, metadata)
 SELECT 'trust_privacy_changed', id, 'user', '{"findableByName":"true"}'::jsonb FROM users WHERE username = 'fx_10_audit_on';
INSERT INTO trust_audit_events (event_type, actor_id, subject_type, metadata)
 SELECT 'trust_privacy_changed', id, 'user', '{"showTrustCount":"false"}'::jsonb FROM users WHERE username = 'fx_11_other_change';
