// The one list of things worth telling a person about. In-app, phone, browser and email all read it, so an event is described and routed in a single place.
// Notices never carry a name, a message or any detail that came from a person: a phone shows them on a locked screen.
import type { PgQueryable } from '../graph/pgStore.ts';

export type Open = 'introductions' | 'connections' | 'communities' | 'verification' | 'reviews' | 'messages' | 'home';
export interface EventInfo {
  /** The sentence a phone or browser shows; null = never pushed. */ push: string | null;
  /** Worth an email when the person allows optional email. */ email: boolean;
  /** Needs this person's answer (as opposed to news). Cannot be hidden with "progress updates". */ action: boolean;
  /** The screen a tap opens. */ open: Open;
}
export const EVENTS: Record<string, EventInfo> = {
  welcome: { push: null, email: true, action: false, open: 'home' },
  connection_requested: { push: 'Someone wants to connect with you.', email: true, action: true, open: 'connections' },
  connection_confirmed: { push: 'Your connection request was accepted.', email: true, action: false, open: 'connections' },
  connection_declined: { push: 'Your connection request was not accepted.', email: false, action: false, open: 'connections' },
  introduction_requested: { push: 'Someone you know asked you for an introduction.', email: true, action: true, open: 'introductions' },
  introduction_consent_needed: { push: 'An introduction is waiting for your answer.', email: true, action: true, open: 'introductions' },
  introduction_accepted: { push: 'Good news: your introduction was accepted.', email: true, action: false, open: 'introductions' },
  introduction_declined: { push: 'Your introduction request did not go ahead.', email: false, action: false, open: 'introductions' },
  introduction_cancelled: { push: null, email: false, action: false, open: 'introductions' },
  introduction_expired: { push: 'An introduction request closed without an answer.', email: false, action: false, open: 'introductions' },
  community_request: { push: 'Someone asked to join your community.', email: false, action: true, open: 'communities' },
  community_approved: { push: 'You are in: a community accepted your request.', email: true, action: false, open: 'communities' },
  community_declined: { push: 'A community did not accept your request.', email: false, action: false, open: 'communities' },
  check_decided: { push: 'There is news about your verification.', email: true, action: false, open: 'verification' },
  check_waiting: { push: 'A verification is waiting for a reviewer.', email: true, action: false, open: 'reviews' },
  // Conversations (payload.ref = the conversation). The sentence never carries a name, a message, a time or a place.
  message_received: { push: 'You have a new message.', email: false, action: false, open: 'messages' },
  activity_proposed: { push: 'Someone you know suggested meeting.', email: false, action: true, open: 'messages' },
  activity_accepted: { push: 'A plan you suggested was accepted.', email: false, action: false, open: 'messages' },
  activity_declined: { push: 'A plan was not accepted.', email: false, action: false, open: 'messages' },
  activity_rescheduled: { push: 'Another time was suggested for a plan.', email: false, action: true, open: 'messages' },
  activity_cancelled: { push: 'A plan was cancelled.', email: false, action: false, open: 'messages' },
};
export const CHAT_EVENTS = ['message_received', 'activity_proposed', 'activity_accepted', 'activity_declined', 'activity_rescheduled', 'activity_cancelled'] as const;
export const EMAILED = Object.keys(EVENTS).filter((k) => EVENTS[k]!.email);
export const NEVER_PUSHED = Object.keys(EVENTS).filter((k) => EVENTS[k]!.push === null);
export const eventInfo = (event: string): EventInfo => EVENTS[event] ?? { push: 'You have a new update.', email: false, action: false, open: 'home' };

/** SQL: an event that asks for an answer is only worth sending while that answer is still missing. `n` = outbox row, `r` = its introduction request. */
export const STILL_OPEN = `(n.request_id IS NULL OR n.event_type NOT IN ('introduction_requested','introduction_consent_needed')
  OR (r.expires_at > now() AND ((n.event_type = 'introduction_requested' AND r.status = 'pending_connector') OR (n.event_type = 'introduction_consent_needed' AND r.status = 'pending_target'))))`;
/** SQL: a community event is still true. payload.ref = the community. */
export const COMMUNITY_OK = `(n.request_id IS NULL AND EXISTS (SELECT 1 FROM communities k JOIN community_members m ON m.community_id = k.id AND m.user_id = n.recipient_user_id
    WHERE k.id = (n.payload->>'ref')::uuid AND k.status = 'approved' AND (
      (n.event_type = 'community_request' AND m.role = 'admin' AND m.status = 'active' AND EXISTS (SELECT 1 FROM community_members w WHERE w.community_id = k.id AND w.status = 'pending'))
      OR (n.event_type = 'community_approved' AND m.status = 'active') OR (n.event_type = 'community_declined' AND m.status = 'rejected'))))`;

/** SQL: a conversation notice is still worth sending: the recipient is in it, has not muted it, the two are not blocked, and (for messages) something is unread. payload.ref = the conversation. */
export const CHAT_OK = `(n.request_id IS NULL AND n.event_type = ANY(ARRAY['${CHAT_EVENTS.join("','")}']) AND EXISTS (
    SELECT 1 FROM conversations k JOIN conversation_participants m ON m.conversation_id = k.id AND m.user_id = n.recipient_user_id
     WHERE k.id = (n.payload->>'ref')::uuid AND NOT m.muted AND NOT wcim_users_blocked(k.user_lo, k.user_hi)
       AND (n.event_type <> 'message_received' OR EXISTS (SELECT 1 FROM messages x WHERE x.conversation_id = k.id AND x.sender_id <> m.user_id AND x.id > m.last_read_id))))`;

/** Records an event inside the caller's transaction. A notice must never undo what it is about: if it cannot be written (for example on a database without migration 0057) only the notice is lost.
 *  `quietWhileWaiting`: the same event for the same thing is not repeated while an earlier one has not been sent yet. */
export async function notify(c: PgQueryable, event: string, recipientId: string, ref: string): Promise<void> {
  await c.query('SAVEPOINT notice');
  try {
    await c.query(`INSERT INTO notification_outbox (event_type, recipient_user_id, payload) SELECT $1, $2::uuid, jsonb_build_object('ref', $3::text)
      WHERE NOT EXISTS (SELECT 1 FROM notification_outbox o WHERE o.recipient_user_id = $2::uuid AND o.event_type = $1 AND o.payload->>'ref' = $3::text AND o.pushed_at IS NULL AND o.created_at > now() - interval '1 day')`, [event, recipientId, ref]);
    await c.query('RELEASE SAVEPOINT notice');
  } catch { await c.query('ROLLBACK TO SAVEPOINT notice'); }
}
