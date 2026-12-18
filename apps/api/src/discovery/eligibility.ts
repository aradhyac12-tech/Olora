// The ONE definition of "may this viewer be shown this person" and "may this member sit in the middle of a path".
// Every discovery, search, mutual-connection and university query builds on these fragments (and the same rules live in the database
// as wcim_discovery_eligible / wcim_can_connect_through, which the tests compare against). Do not re-write these conditions inline.
//
// Meaning of the restrictions (account_restrictions.kind):
//   suspend_temporary / suspend_permanent  - the account is out of discovery, and cannot connect or introduce anybody.
//   restrict_profile                       - the profile is hidden from discovery.
//   suspend_introductions                  - the person may still be found, but cannot carry or receive introductions, so they are never a middle of a path.
export const HIDING_RESTRICTIONS = `ARRAY['suspend_temporary','suspend_permanent','restrict_profile']`;
export const INTRO_BARRING_RESTRICTIONS = `ARRAY['suspend_temporary','suspend_permanent','suspend_introductions']`;

/** Eligible to be shown to the viewer: active, findable (one switch), has a username, no block in either direction, no hiding restriction. */
export function eligibleTarget(alias = 'u', viewer = '$1'): string {
  return `${alias}.id <> ${viewer} AND ${alias}.account_status = 'active' AND ${alias}.discoverable AND ${alias}.username IS NOT NULL
    AND NOT wcim_users_blocked(${alias}.id, ${viewer}) AND NOT wcim_has_restriction(${alias}.id, ${HIDING_RESTRICTIONS})`;
}
/** A member who may be the middle of a path: active, has not paused introductions through themselves (users.accepts_introductions, ON for everyone who never chose otherwise), not suspended. Whether one CONNECTION may carry introductions is its own allows_traversal flag. */
export function canConnectThrough(alias = 'm'): string {
  return `${alias}.account_status = 'active' AND ${alias}.accepts_introductions AND NOT wcim_has_restriction(${alias}.id, ${INTRO_BARRING_RESTRICTIONS})`;
}
