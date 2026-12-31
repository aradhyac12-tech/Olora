// Account controls: export own data, delete own account. Both scoped to the authenticated user only.
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { verifyPassword } from '../auth/password.ts';
import { asStr, fail, isUuid, ok, withTx, type Out, type SocialPool } from './db.ts';

export class AccountService {
  private readonly pool: SocialPool;
  private readonly log: Logger;
  constructor(pool: SocialPool, opts: { logger?: Logger } = {}) { this.pool = pool; this.log = opts.logger ?? noopLogger; }

  /** Everything Olora stores about the caller, as JSON. Other people appear only by display name; never by id or email. */
  async export(userId: string): Promise<Out<Record<string, unknown>>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      const q = (sql: string) => this.pool.query(sql, [userId]).then((r) => r.rows);
      const trust = await this.exportTrust(q);
      const [profile, identities, connections, blocks, reports, intros, consents] = await Promise.all([
        q(`SELECT email, username, display_name, avatar_url, headline, location_text, distinguishing_note, discoverable, accepts_introductions, show_trust_count, findable_by_name,
             show_contact_verified, show_identity_check, show_mutual_connections, show_account_age, allow_offnet_requests, last_active_on, created_at FROM users WHERE id=$1`),
        q(`SELECT platform, username, verification_status, verified_at, is_public, created_at FROM external_profiles WHERE user_id=$1 ORDER BY created_at`),
        q(`SELECT r.relationship_type, r.request_note, r.verification_status, r.created_at, r.confirmed_at, r.revoked_at, o.display_name AS other
             FROM relationships r JOIN users o ON o.id = CASE WHEN r.source_user_id=$1 THEN r.target_user_id ELSE r.source_user_id END
            WHERE r.source_user_id=$1 OR r.target_user_id=$1 ORDER BY r.created_at`),
        q(`SELECT u.display_name AS blocked, b.created_at FROM blocks b JOIN users u ON u.id=b.blocked_user_id WHERE b.blocker_user_id=$1 ORDER BY b.created_at`),
        q(`SELECT kind, reason, status, created_at FROM reports WHERE reporter_id=$1 ORDER BY created_at`),
        q(`SELECT status, message, created_at FROM introduction_requests WHERE requester_id=$1 ORDER BY created_at`),
        q(`SELECT consent_type, granted, granted_at, revoked_at FROM consents WHERE user_id=$1 ORDER BY consent_type`),
      ]);
      return ok({ exportedAt: new Date().toISOString(), profile: profile[0] ?? null, consents, externalIdentities: identities, connections, blocked: blocks, reportsFiled: reports, introductionsRequested: intros, ...trust });
    } catch (e) { this.log.error('account.export.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** Slice 5.3 data about the caller. Reviewer identities, internal notes, evidence pointers and other people's ids are never included. */
  private async exportTrust(q: (sql: string) => Promise<Array<Record<string, unknown>>>): Promise<Record<string, unknown>> {
    const parts: Record<string, string> = {
      contactVerification: `SELECT channel, method, verified_at FROM contact_verifications WHERE user_id=$1`,
      identityCheck: `SELECT status, method, checks, verified_name, reason_code, requested_at, verified_at, expires_at FROM identity_checks WHERE user_id=$1`,
      affiliations: `SELECT i.name AS institution, a.relation, a.method, a.status, a.claim_note, a.is_visible, a.created_at, a.verified_at, a.expires_at FROM affiliations a JOIN institutions i ON i.id=a.institution_id WHERE a.user_id=$1 ORDER BY a.created_at`,
      universities: `SELECT i.name AS institution, i.country, p.programme, p.faculty, p.department, p.start_year, p.end_year, p.current, p.visible FROM profile_universities p JOIN institutions i ON i.id = p.institution_id WHERE p.user_id=$1 ORDER BY p.created_at`,
      verificationHistory: `SELECT dimension, event, from_status, to_status, reason_code, created_at FROM verification_events WHERE user_id=$1 ORDER BY id`,
      communities: `SELECT c.name, m.role, m.status, m.show_membership, m.joined_at FROM community_members m JOIN communities c ON c.id=m.community_id WHERE m.user_id=$1 ORDER BY c.name`,
      invitationLinks: `SELECT kind, max_uses, use_count, created_at, expires_at, revoked_at FROM invite_links WHERE owner_id=$1 ORDER BY created_at`,
      invitationResponses: `SELECT outcome, new_account, created_at FROM invite_redemptions WHERE user_id=$1 ORDER BY created_at`,
      offNetworkRequests: `SELECT CASE WHEN requester_id=$1 THEN 'requester' ELSE 'connector' END AS your_role, status, target_name, target_context, message, created_at, expires_at, closed_at FROM offnet_requests WHERE requester_id=$1 OR connector_id=$1 ORDER BY created_at`,
      reportReplies: `SELECT reason, details, evidence_url, reporter_reply, status, created_at FROM reports WHERE reporter_id=$1 AND kind='impersonation' ORDER BY created_at`,
      moderationDecisionsAboutYou: `SELECT action, reason, created_at FROM moderation_actions WHERE subject_user_id=$1 AND action NOT IN ('dismiss','request_info') ORDER BY created_at`,
      appeals: `SELECT subject_type, reason, status, decision_note, created_at, decided_at FROM appeals WHERE user_id=$1 ORDER BY created_at`,
      offNetworkInvitationsYouAccepted: `SELECT status, created_at, closed_at FROM offnet_requests WHERE target_user_id=$1 ORDER BY created_at`,
      contactNumber: `SELECT phone, updated_at FROM user_contacts WHERE user_id=$1`,
      telegramAccount: `SELECT telegram_user_id, created_at FROM telegram_links WHERE user_id=$1 AND telegram_user_id IS NOT NULL`,
      passkeys: `SELECT name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id=$1 ORDER BY created_at`,
      profilePhoto: `SELECT encode(image, 'base64') AS jpeg_base64, updated_at FROM user_avatars WHERE user_id=$1`,
      termsAccepted: `SELECT version, adult_confirmed, accepted_at FROM policy_acceptances WHERE user_id=$1 ORDER BY accepted_at`,
      notifications: `SELECT event_type, created_at, read_at FROM notification_outbox WHERE recipient_user_id=$1 ORDER BY id`,
      introductionOutcomes: `SELECT outcome, created_at FROM introduction_outcomes WHERE user_id=$1 ORDER BY created_at`,
      staffRoles: `SELECT role, granted_at FROM staff_roles WHERE user_id=$1`,
    };
    const out: Record<string, unknown> = {};
    const later: Record<string, string> = { // tables of migration 0058: left out, not failed, on an older database
      photoAndAgeChecks: `SELECT dimension, status, reason_code, method, age_hold, shown, verified_at, expires_at, created_at FROM trust_checks WHERE user_id=$1 ORDER BY dimension`,
      reviewCases: `SELECT kind, status, doc_type, issuing_country, wants_identity, reason_code, appeal_note, member_note, created_at, submitted_at, decided_at FROM review_cases WHERE user_id=$1 ORDER BY created_at`,
      livePictureSessions: `SELECT purpose, status, result_code, created_at, finished_at FROM live_sessions WHERE user_id=$1 ORDER BY created_at`,
      genderYouEntered: `SELECT value, self_text, shown FROM profile_gender WHERE user_id=$1`,
    };
    if ((await q(`SELECT 1 WHERE $1::uuid IS NOT NULL AND to_regclass('public.app_feedback') IS NOT NULL`) as unknown[]).length) out.starsAndBugReports = await q(`SELECT kind, stars, body, place, device, status, created_at, updated_at FROM app_feedback WHERE user_id=$1 ORDER BY created_at`);
    for (const [name, sql] of Object.entries(parts)) out[name] = await q(sql);
    // Conversations (migration 0066). Your own words and plans; the other person appears by name only and their messages are theirs.
    if ((await q(`SELECT 1 WHERE $1::uuid IS NOT NULL AND to_regclass('public.messages') IS NOT NULL`) as unknown[]).length) {
      out.conversations = await q(`SELECT o.display_name AS other, k.created_at, m.muted FROM conversation_participants m JOIN conversations k ON k.id = m.conversation_id
        JOIN users o ON o.id = CASE WHEN k.user_lo = m.user_id THEN k.user_hi ELSE k.user_lo END WHERE m.user_id=$1 ORDER BY k.created_at`);
      out.messagesYouSent = await q(`SELECT o.display_name AS to, x.body, x.created_at FROM messages x JOIN conversations k ON k.id = x.conversation_id
        JOIN users o ON o.id = CASE WHEN k.user_lo = x.sender_id THEN k.user_hi ELSE k.user_lo END WHERE x.sender_id=$1 ORDER BY x.id`);
      out.plans = await q(`SELECT o.display_name AS other, p.proposer_id = $1 AS you_suggested, p.activity, p.custom_label, p.starts_at, p.time_zone, p.venue, p.note, p.status, p.created_at,
          (SELECT met FROM activity_confirmations c WHERE c.proposal_id = p.id AND c.user_id = $1) AS you_said_you_met
        FROM activity_proposals p JOIN conversations k ON k.id = p.conversation_id JOIN users o ON o.id = CASE WHEN k.user_lo = $1 THEN k.user_hi ELSE k.user_lo END
        WHERE $1::uuid IN (k.user_lo, k.user_hi) ORDER BY p.created_at`);
    }
    if ((await q(`SELECT 1 WHERE $1::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'review_cases' AND column_name = 'member_note')`) as unknown[]).length) for (const [name, sql] of Object.entries(later)) out[name] = await q(sql);
    return out;
  }

  /** Hard delete. Every owned row (sessions, relationships, Instagram proofs, blocks, consents, audit rows) goes with the user via ON DELETE CASCADE. */
  async deleteAccount(userId: string, password: string | undefined): Promise<Out<{ deleted: true }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      return await withTx<Out<{ deleted: true }>>(this.pool, async (c) => {
        const u = await c.query(`SELECT u.id, (SELECT password_hash FROM user_credentials WHERE user_id = u.id) AS hash FROM users u WHERE u.id=$1 FOR UPDATE`, [userId]);
        if (!u.rows[0]) return fail('NOT_FOUND');
        if (u.rows[0].hash !== null) { // password accounts must re-prove the password; OAuth-only accounts rely on the live session
          if (!password || !(await verifyPassword(password, asStr(u.rows[0].hash)))) return fail('INVALID_CREDENTIALS');
        }
        // Off-network requests that named this person: close them and remove the name and notes now, not at the next retention run.
        await c.query(`UPDATE offnet_requests SET status = CASE WHEN closed_at IS NULL THEN 'target_declined' ELSE status END, closed_at = coalesce(closed_at, now()),
                              target_name = NULL, target_context = NULL, message = NULL WHERE target_user_id = $1`, [userId]);
        await c.query('DELETE FROM auth_codes WHERE email = (SELECT email FROM users WHERE id = $1)', [userId]); // codes are kept by address
        await c.query('DELETE FROM users WHERE id=$1', [userId]);
        return ok({ deleted: true as const });
      });
    } catch (e) { this.log.error('account.delete.error', errFields(e)); return fail('INTERNAL'); }
  }
}
