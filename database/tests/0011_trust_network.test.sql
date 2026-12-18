-- Constraint tests for 0011. One transaction, rolled back. Any FAIL aborts the run (ON_ERROR_STOP).
BEGIN;
CREATE FUNCTION pg_temp.expect_error(stmt text, state text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = state THEN RAISE NOTICE 'PASS: %', label; RETURN; END IF;
    RAISE EXCEPTION 'FAIL: % — expected SQLSTATE % but got % (%)', label, state, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'FAIL: % — statement succeeded but should have failed', label;
END $$;
CREATE FUNCTION pg_temp.expect_ok(stmt text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'FAIL: % — unexpected error % (%)', label, SQLSTATE, SQLERRM; END;
  RAISE NOTICE 'PASS: %', label;
END $$;


INSERT INTO users (id, email, display_name) VALUES
 ('00000000-0000-4000-8000-0000000011a1','a11@example.test','A'),('00000000-0000-4000-8000-0000000011b2','b11@example.test','B'),
 ('00000000-0000-4000-8000-0000000011c3','c11@example.test','C');

-- private by default
SELECT pg_temp.expect_ok($q$DO $x$ BEGIN IF EXISTS (SELECT 1 FROM users WHERE findable_by_name OR show_contact_verified OR show_identity_check OR show_mutual_connections OR show_account_age) THEN RAISE EXCEPTION 'not private'; END IF; END $x$$q$,'every new display flag defaults to off');

-- identity: "verified" needs evidence
SELECT pg_temp.expect_error($$INSERT INTO identity_checks (user_id,status) VALUES ('00000000-0000-4000-8000-0000000011a1','verified')$$,'23514','verified without method/checks refused');
SELECT pg_temp.expect_error($$INSERT INTO identity_checks (user_id,status,method,verified_name,verified_at,expires_at,checks) VALUES ('00000000-0000-4000-8000-0000000011a1','verified','live_video_document_check','A',now(),now()+interval '1 year',ARRAY['document_viewed_live'])$$,'23514','verified with only a document view refused');
SELECT pg_temp.expect_ok($$INSERT INTO identity_checks (user_id,status,method,verified_name,verified_at,expires_at,checks) VALUES ('00000000-0000-4000-8000-0000000011a1','verified','live_video_document_check','A',now(),now()+interval '1 year',ARRAY['document_viewed_live','person_matches_document','name_matches_profile'])$$,'complete evidence accepted');
SELECT pg_temp.expect_ok($$UPDATE users SET display_name='Someone Else' WHERE email='a11@example.test'$$,'rename allowed');
SELECT pg_temp.expect_ok($q$DO $x$ BEGIN IF (SELECT status FROM identity_checks WHERE user_id='00000000-0000-4000-8000-0000000011a1') <> 'revoked' THEN RAISE EXCEPTION 'still verified'; END IF; END $x$$q$,'rename revokes the identity check');
SELECT pg_temp.expect_error($$UPDATE verification_events SET to_status='verified' WHERE user_id='00000000-0000-4000-8000-0000000011a1'$$,'23514','verification history is append-only');

-- institutions / affiliations
INSERT INTO institutions (id,name,type) VALUES ('00000000-0000-4000-8000-000000001101','Test University','university');
SELECT pg_temp.expect_error($$INSERT INTO institutions (name,type) VALUES (' test university ','university')$$,'23505','duplicate institution name');
SELECT pg_temp.expect_error($$INSERT INTO institution_domains VALUES ('Bad Domain','00000000-0000-4000-8000-000000001101')$$,'23514','domain format');
SELECT pg_temp.expect_error($$INSERT INTO affiliations (user_id,institution_id,relation,method,status) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-000000001101','student','institution_email','pending')$$,'23514','email method needs an email hash');
SELECT pg_temp.expect_error($$INSERT INTO affiliations (user_id,institution_id,relation,method,status) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-000000001101','student','manual_review','verified')$$,'23514','verified needs dates');
SELECT pg_temp.expect_ok($$INSERT INTO affiliations (user_id,institution_id,relation,method,status,email_hash,verified_at,expires_at) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-000000001101','student','institution_email','verified',repeat('a',64),now(),now()+interval '1 year')$$,'verified affiliation');
SELECT pg_temp.expect_error($$INSERT INTO affiliations (user_id,institution_id,relation,method,status,email_hash,verified_at,expires_at) VALUES ('00000000-0000-4000-8000-0000000011b2','00000000-0000-4000-8000-000000001101','student','institution_email','verified',repeat('a',64),now(),now()+interval '1 year')$$,'23505','one mailbox vouches for one account');

-- communities never create edges
INSERT INTO communities (id,name,type,description,status,join_method) VALUES ('00000000-0000-4000-8000-000000001102','Alumni Circle','alumni_network','A community for testing.','approved','open');
SELECT pg_temp.expect_ok($$INSERT INTO community_members (community_id,user_id,status,joined_at) VALUES ('00000000-0000-4000-8000-000000001102','00000000-0000-4000-8000-0000000011a1','active',now()),('00000000-0000-4000-8000-000000001102','00000000-0000-4000-8000-0000000011b2','active',now())$$,'two members join');
SELECT pg_temp.expect_ok($q$DO $x$ BEGIN IF EXISTS (SELECT 1 FROM relationships) THEN RAISE EXCEPTION 'edge created'; END IF; END $x$$q$,'membership creates no relationship');
SELECT pg_temp.expect_error($$INSERT INTO communities (name,type,description,status,join_method,is_verified) VALUES ('X Y Z','workplace','A community for testing.','pending','open',true)$$,'23514','unapproved community cannot be verified');
SELECT pg_temp.expect_error($$INSERT INTO communities (name,type,description,join_method,status) VALUES ('Q Q','college','A community for testing.','affiliation','pending')$$,'23514','affiliation join needs an institution');

-- reports
SELECT pg_temp.expect_ok($$INSERT INTO reports (reporter_id,reported_user_id,kind,reason) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-0000000011b2','impersonation','impersonating_me')$$,'impersonation report');
SELECT pg_temp.expect_error($$INSERT INTO reports (reporter_id,reported_user_id,kind,reason) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-0000000011b2','impersonation','fake_identity')$$,'23505','one open impersonation report per pair');
SELECT pg_temp.expect_error($$UPDATE reports SET evidence_url='http://x.example' WHERE kind='impersonation'$$,'23514','evidence link must be https');

-- moderation history and restrictions
INSERT INTO moderation_actions (id,subject_user_id,actor_id,action,reason) VALUES ('00000000-0000-4000-8000-000000001103','00000000-0000-4000-8000-0000000011b2','00000000-0000-4000-8000-0000000011c3','suspend_permanent','test reason');
SELECT pg_temp.expect_error($$UPDATE moderation_actions SET reason='rewritten' WHERE id='00000000-0000-4000-8000-000000001103'$$,'23514','decision history cannot be rewritten');
SELECT pg_temp.expect_error($$INSERT INTO account_restrictions (user_id,action_id,kind) VALUES ('00000000-0000-4000-8000-0000000011b2','00000000-0000-4000-8000-000000001103','suspend_temporary')$$,'23514','temporary suspension needs an end');
INSERT INTO account_restrictions (user_id,action_id,kind) VALUES ('00000000-0000-4000-8000-0000000011b2','00000000-0000-4000-8000-000000001103','suspend_permanent');
SELECT pg_temp.expect_error($$INSERT INTO introduction_requests (requester_id,connector_id,target_id,message,expires_at) VALUES ('00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-0000000011b2','00000000-0000-4000-8000-0000000011c3','hi',now()+interval '1 day')$$,'23514','restricted party cannot be introduced');
SELECT pg_temp.expect_ok($$DELETE FROM users WHERE email='b11@example.test'$$,'suspended account can still be deleted');
SELECT pg_temp.expect_error($$INSERT INTO users (email,display_name) VALUES ('b11@example.test','Again')$$,'23505','permanently suspended email cannot re-register');
SELECT pg_temp.expect_ok($$DELETE FROM users WHERE email='c11@example.test'$$,'reviewer account deletion nulls actor, keeps history');
SELECT pg_temp.expect_ok($q$DO $x$ BEGIN IF (SELECT count(*) FROM moderation_actions WHERE id='00000000-0000-4000-8000-000000001103' AND actor_id IS NULL AND subject_user_id IS NULL) <> 1 THEN RAISE EXCEPTION 'history lost'; END IF; END $x$$q$,'history retained without personal references');

-- invitation links and off-network requests
INSERT INTO users (id,email,display_name) VALUES ('00000000-0000-4000-8000-0000000011d4','d11@example.test','D');
INSERT INTO offnet_requests (id,requester_id,connector_id,target_name,message,expires_at) VALUES ('00000000-0000-4000-8000-000000001104','00000000-0000-4000-8000-0000000011a1','00000000-0000-4000-8000-0000000011d4','Rahul','hello',now()+interval '30 days');
SELECT pg_temp.expect_error($$UPDATE offnet_requests SET status='target_joined' WHERE id='00000000-0000-4000-8000-000000001104'$$,'23514','cannot skip connector consent');
SELECT pg_temp.expect_ok($$UPDATE offnet_requests SET status='connector_declined', closed_at=now() WHERE id='00000000-0000-4000-8000-000000001104'$$,'connector declines');
SELECT pg_temp.expect_error($$UPDATE offnet_requests SET status='connector_accepted', closed_at=NULL WHERE id='00000000-0000-4000-8000-000000001104'$$,'23514','closed is terminal');
INSERT INTO invite_links (id,owner_id,kind,token_hash,max_uses,expires_at) VALUES ('00000000-0000-4000-8000-000000001105','00000000-0000-4000-8000-0000000011a1','personal',repeat('b',64),1,now()+interval '7 days');
SELECT pg_temp.expect_error($$INSERT INTO invite_links (owner_id,kind,token_hash,max_uses,expires_at) VALUES ('00000000-0000-4000-8000-0000000011a1','personal',repeat('c',64),1,now()+interval '90 days')$$,'23514','expiry is bounded');
SELECT pg_temp.expect_error($$INSERT INTO invite_links (owner_id,kind,token_hash,max_uses,expires_at) VALUES ('00000000-0000-4000-8000-0000000011a1','personal','plaintext-token',1,now()+interval '1 day')$$,'23514','only a hash can be stored');
SELECT pg_temp.expect_error($$UPDATE invite_links SET use_count=2 WHERE id='00000000-0000-4000-8000-000000001105'$$,'23514','use limit enforced');
SELECT pg_temp.expect_ok($$UPDATE invite_links SET revoked_at=now() WHERE id='00000000-0000-4000-8000-000000001105'$$,'revoke');
SELECT pg_temp.expect_error($$UPDATE invite_links SET revoked_at=NULL WHERE id='00000000-0000-4000-8000-000000001105'$$,'23514','revocation is permanent');
ROLLBACK;
