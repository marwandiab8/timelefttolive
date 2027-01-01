// The few Google Calendar API calls the activity calendar needs. They run as the functions' own service account, so no
// password or key is stored: it creates the calendar and shares it with the owner. The Calendar API has to be enabled
// once in the project (docs/activity-google-calendar.md).
const BASE_URL = "https://www.googleapis.com/calendar/v3";
const SCOPE = "https://www.googleapis.com/auth/calendar";
const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "calendarUsageLimits", "dailyLimitExceeded", "backendError"]);

class GoogleCalendarError extends Error {
  /** kind: "not-enabled" | "busy" (try again later) | "not-found" | "conflict" | "failed" */
  constructor(kind, status, message) {
    super(message);
    this.name = "GoogleCalendarError";
    this.kind = kind;
    this.status = status;
  }
}

function errorFrom(status, body) {
  const detail = body?.error || {};
  const reasons = (detail.errors || []).map((item) => item?.reason).filter(Boolean);
  const message = String(detail.message || `Google Calendar answered ${status}.`).slice(0, 300);
  const disabled = reasons.includes("accessNotConfigured")
    || (detail.details || []).some((item) => item?.reason === "SERVICE_DISABLED")
    || /has not been used in project|is disabled/i.test(message);
  if (disabled) return new GoogleCalendarError("not-enabled", status, "The Google Calendar API isn't turned on for this project yet.");
  if (status === 429 || status >= 500 || (status === 403 && reasons.some((reason) => RATE_REASONS.has(reason)))) {
    return new GoogleCalendarError("busy", status, message);
  }
  if (status === 404 || status === 410) return new GoogleCalendarError("not-found", status, message);
  if (status === 409) return new GoogleCalendarError("conflict", status, message);
  return new GoogleCalendarError("failed", status, message);
}

async function defaultAccessToken() {
  const { GoogleAuth } = require("google-auth-library");
  defaultAccessToken.auth ||= new GoogleAuth({ scopes: [SCOPE] });
  return defaultAccessToken.auth.getAccessToken();
}

function createGoogleCalendarClient({ fetchImpl = globalThis.fetch, getAccessToken = defaultAccessToken } = {}) {
  async function call(method, path, body) {
    const token = await getAccessToken();
    const response = await fetchImpl(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000)
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // An HTML error page from a proxy: the status says enough.
    }
    if (!response.ok) throw errorFrom(response.status, parsed);
    return parsed;
  }
  const calendarPath = (id) => `/calendars/${encodeURIComponent(id)}`;
  const eventPath = (calendarId, eventId) => `${calendarPath(calendarId)}/events/${encodeURIComponent(eventId)}`;

  return {
    createCalendar: ({ summary, description, timeZone }) => call("POST", "/calendars", { summary, description, timeZone }),
    getCalendar: (id) => call("GET", calendarPath(id)),
    /** Google emails the person a link that adds the calendar to their list. */
    shareCalendar: (id, email) => call("POST", `${calendarPath(id)}/acl?sendNotifications=true`, { role: "owner", scope: { type: "user", value: email } }),
    insertEvent: (calendarId, eventId, event) => call("POST", `${calendarPath(calendarId)}/events?sendUpdates=none`, { ...event, id: eventId }),
    // "confirmed" also brings back an event Google still holds as deleted.
    updateEvent: (calendarId, eventId, event) => call("PUT", `${eventPath(calendarId, eventId)}?sendUpdates=none`, { ...event, status: "confirmed" }),
    deleteEvent: (calendarId, eventId) => call("DELETE", `${eventPath(calendarId, eventId)}?sendUpdates=none`)
  };
}

module.exports = { createGoogleCalendarClient, GoogleCalendarError, SCOPE };
