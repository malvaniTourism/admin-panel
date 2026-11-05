import apiService from 'src/services/apiService';

/**
 * One traveller, read from the six endpoints that already describe them.
 *
 * These calls live here rather than in the view for one concrete reason: the
 * analytics endpoints take `date_from`/`date_to` and the AI ones take
 * `from`/`to` for the same thing. Spread across a component that offers a
 * single date range, that difference becomes six chances to pass the range to
 * five endpoints and silently not to the sixth — which does not fail, it just
 * quietly answers about all time. Translating once, here, is the fix.
 *
 * `search` on `listUsers` is matched through an HMAC blind index, so it is
 * exact: name, email and mobile are encrypted at rest and a LIKE over
 * ciphertext matches nothing. Half an email finds no one, and the screen says
 * so rather than implying the account does not exist.
 */

/** Analytics endpoints: `date_from` / `date_to`. */
const withDates = (body, range) => ({
  ...body,
  ...(range?.date_from ? { date_from: range.date_from } : {}),
  ...(range?.date_to ? { date_to: range.date_to } : {}),
});

/** AI endpoints: the same range under different names. */
const withAiDates = (body, range) => ({
  ...body,
  ...(range?.date_from ? { from: range.date_from } : {}),
  ...(range?.date_to ? { to: range.date_to } : {}),
});

/** Candidates for a typed identity. A bare id is resolved by the caller. */
export const searchTravellers = (term) =>
  apiService('POST', 'listUsers', { apitype: 'dropdown', search: term });

/** Who they are, plus their activity, newest first. */
export const fetchTimeline = (userId, range, page = 1) =>
  apiService('POST', `analytics/userTimeline?page=${page}`, withDates({ user_id: userId, per_page: 30 }, range));

/** Which categories they actually look at. */
export const fetchInterests = (userId, range) =>
  apiService('POST', 'analytics/userInterests', withDates({ user_id: userId }, range));

/** What they saved. `favourite_toggle` is both add and remove. */
export const fetchFavourites = (userId, range) =>
  apiService('POST', 'analytics/favouriteActivity', withDates({ user_id: userId, per_page: 30 }, range));

/** Logins, logouts and the original registration. */
export const fetchLogins = (userId, range) =>
  apiService('POST', 'analytics/loginHistory', withDates({ user_id: userId, per_page: 30 }, range));

/** Trip-credit balance and ledger. Ignores the range: a balance is current. */
export const fetchCredits = (userId) =>
  apiService('POST', 'ai/userCredits', { user_id: userId });

/** The trips they asked the planner for. */
export const fetchAiLogs = (userId, range) =>
  apiService('POST', 'ai/logs', withAiDates({ user_id: userId }, range));
