-- Constraint tests for 0008. One transaction, rolled back. Any FAIL aborts the run (ON_ERROR_STOP).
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
 ('00000000-0000-4000-8000-0000000008a1','a8@example.test','A'),('00000000-0000-4000-8000-0000000008b2','b8@example.test','B');

-- usernames
SELECT pg_temp.expect_ok($$UPDATE users SET username='ann.lee_1' WHERE email='a8@example.test'$$,'valid username');
SELECT pg_temp.expect_error($$UPDATE users SET username='ann.lee_1' WHERE email='b8@example.test'$$,'23505','username is unique');
SELECT pg_temp.expect_error($$UPDATE users SET username='Ann' WHERE email='b8@example.test'$$,'23514','uppercase rejected (stored lowercase)');
SELECT pg_temp.expect_error($$UPDATE users SET username='ab' WHERE email='b8@example.test'$$,'23514','too short');
SELECT pg_temp.expect_error($$UPDATE users SET username=repeat('a',31) WHERE email='b8@example.test'$$,'23514','too long');
SELECT pg_temp.expect_error($$UPDATE users SET username='.abc' WHERE email='b8@example.test'$$,'23514','must start alphanumeric');
SELECT pg_temp.expect_error($$UPDATE users SET username='abc_' WHERE email='b8@example.test'$$,'23514','must end alphanumeric');
SELECT pg_temp.expect_error($$UPDATE users SET username='a..bc' WHERE email='b8@example.test'$$,'23514','no consecutive separators');
SELECT pg_temp.expect_error($$UPDATE users SET username='a b c' WHERE email='b8@example.test'$$,'23514','no spaces');

-- instagram proof
SELECT pg_temp.expect_error($$INSERT INTO external_profiles (user_id,platform,username,normalized_username,verification_status) VALUES ('00000000-0000-4000-8000-0000000008a1','instagram','ann','ann','verified')$$,'23514','verified needs provider id + timestamp');
SELECT pg_temp.expect_error($$INSERT INTO external_profiles (user_id,platform,username,normalized_username,verification_status,provider_user_id,verified_at) VALUES ('00000000-0000-4000-8000-0000000008a1','github','ann','ann','verified','1',now())$$,'23514','only instagram can be verified');
SELECT pg_temp.expect_error($$INSERT INTO external_profiles (user_id,platform,username,normalized_username,is_public) VALUES ('00000000-0000-4000-8000-0000000008a1','instagram','ann','ann',true)$$,'23514','unverified handle cannot be public');
SELECT pg_temp.expect_ok($$INSERT INTO external_profiles (user_id,platform,username,normalized_username,verification_status,provider_user_id,verified_at) VALUES ('00000000-0000-4000-8000-0000000008a1','instagram','ann','ann','verified','17841400000',now())$$,'verified instagram accepted');
SELECT pg_temp.expect_error($$INSERT INTO external_profiles (user_id,platform,username,normalized_username,verification_status,provider_user_id,verified_at) VALUES ('00000000-0000-4000-8000-0000000008b2','instagram','ann2','ann2','verified','17841400000',now())$$,'23505','one instagram account cannot be verified by two users');

-- oauth state
SELECT pg_temp.expect_error($$INSERT INTO instagram_oauth_states (user_id,state_hash,client,expires_at) VALUES ('00000000-0000-4000-8000-0000000008a1','RAW','web',now()+interval '10 minutes')$$,'23514','only hashes stored');
SELECT pg_temp.expect_error($$INSERT INTO instagram_oauth_states (user_id,state_hash,client,expires_at) VALUES ('00000000-0000-4000-8000-0000000008a1',repeat('a',64),'web',now()+interval '2 days')$$,'23514','state lifetime bounded');
SELECT pg_temp.expect_ok($$INSERT INTO instagram_oauth_states (user_id,state_hash,client,expires_at) VALUES ('00000000-0000-4000-8000-0000000008a1',repeat('a',64),'web',now()+interval '10 minutes')$$,'state stored');
SELECT pg_temp.expect_error($$INSERT INTO instagram_oauth_states (user_id,state_hash,client,expires_at) VALUES ('00000000-0000-4000-8000-0000000008b2',repeat('a',64),'web',now()+interval '10 minutes')$$,'23505','state hash unique');

-- link system is gone; live pair uniqueness now keys off initiated_by
SELECT pg_temp.expect_error($$SELECT 1 FROM invitations$$,'42P01','invitations table removed');
INSERT INTO relationships (source_user_id,target_user_id,relationship_type,initiated_by,request_note) VALUES ('00000000-0000-4000-8000-0000000008a1','00000000-0000-4000-8000-0000000008b2','colleague','00000000-0000-4000-8000-0000000008a1','hi');
SELECT pg_temp.expect_error($$INSERT INTO relationships (source_user_id,target_user_id,relationship_type,initiated_by) VALUES ('00000000-0000-4000-8000-0000000008b2','00000000-0000-4000-8000-0000000008a1','family','00000000-0000-4000-8000-0000000008b2')$$,'23505','no second live request-born relationship for a pair');
SELECT pg_temp.expect_error($$UPDATE relationships SET request_note=repeat('x',201)$$,'23514','note capped at 200');
ROLLBACK;
