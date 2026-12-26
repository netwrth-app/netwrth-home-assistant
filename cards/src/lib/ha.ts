import {
  Account,
  AccountSeries,
  RangeKey,
  RecurringStream,
  SpendingSummary,
  SpendingTxn,
  StreamActual,
  StreamProjection,
} from "./types";

// The slice of the hass object the cards rely on.
export type Hass = {
  connection: {
    // home-assistant-js-websocket Connection. `connected` and the ready /
    // disconnected events are absent on the demo connection (always up).
    connected?: boolean;
    addEventListener?(event: "ready" | "disconnected", cb: () => void): void;
    removeEventListener?(event: "ready" | "disconnected", cb: () => void): void;
    sendMessagePromise<T>(msg: Record<string, unknown>): Promise<T>;
    subscribeMessage<T>(
      callback: (msg: T) => void,
      msg: Record<string, unknown>,
      options?: { resubscribe?: boolean }
    ): Promise<() => Promise<void>>;
  };
};

export type CensorChange = { entry_id: string; censored: boolean };

const RESUBSCRIBE_BASE_MS = 2_000;
const RESUBSCRIBE_MAX_MS = 60_000;

// Calls back whenever a key's censor state flips (a reveal from any card or
// device, a conceal, a service call, or window expiry), or with null when a
// flip may have been missed. Goes through the integration's own command: Home
// Assistant refuses bus subscriptions to custom events from non-admin users,
// which is what wall tablets usually are.
//
// The command only exists once the integration has loaded, and after a Home
// Assistant restart the socket is back before that. The library's automatic
// resubscribe tries once and gives up, so this handles reconnects itself and
// keeps trying.
export function onCensorChange(hass: Hass, cb: (change: CensorChange | null) => void): () => void {
  const conn = hass.connection;
  let closed = false;
  let socket = 0; // counts reconnects: a subscription dies with its socket
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsub: (() => Promise<void>) | null = null;

  const subscribe = () => {
    if (conn.connected === false) return; // "ready" picks it up
    const mine = socket;
    conn
      .subscribeMessage<CensorChange>(cb, { type: "netwrth/subscribe_censor" }, { resubscribe: false })
      .then((u) => {
        if (mine !== socket) return;
        if (closed) {
          u().catch(() => undefined);
          return;
        }
        unsub = u;
        if (failures > 0) cb(null);
        failures = 0;
      })
      .catch(() => {
        if (closed || mine !== socket) return;
        timer = setTimeout(subscribe, Math.min(RESUBSCRIBE_BASE_MS * 2 ** failures, RESUBSCRIBE_MAX_MS));
        failures += 1;
      });
  };
  const onReady = () => {
    socket += 1;
    clearTimeout(timer);
    unsub = null;
    failures = 0;
    subscribe();
  };

  conn.addEventListener?.("ready", onReady);
  subscribe();
  return () => {
    closed = true;
    clearTimeout(timer);
    conn.removeEventListener?.("ready", onReady);
    unsub?.().catch(() => undefined);
  };
}

export type Me = {
  label: string;
  scope: "read_censored" | "read_full";
  censored: boolean;
  revealed: boolean;
  reveal_expires: string | null;
  code_required: boolean;
  can_reveal: boolean;
};

export type Overview = {
  entry_id: string;
  me: Me;
  accounts: Account[];
  currency: string;
  default_reveal_ttl_minutes: number;
};

export type EntryInfo = { entry_id: string; title: string; scope: string | null };

export function fetchOverview(hass: Hass, entry?: string): Promise<Overview> {
  return hass.connection.sendMessagePromise<Overview>({
    type: "netwrth/overview",
    ...(entry ? { entry_id: entry } : {}),
  });
}

export function fetchSeries(
  hass: Hass,
  entry: string | undefined,
  range: RangeKey
): Promise<{ series: AccountSeries[]; censored: boolean }> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/series",
    range,
    ...(entry ? { entry_id: entry } : {}),
  });
}

// ---- Spending (per-user feature: the integration answers the distinct
// error code "not_enabled" when the key's netwrth account lacks it) ----

export type SpendingRecurring = {
  censored: boolean;
  month: string;
  today: string; // YYYY-MM-DD for the live month; "" for history
  streams: RecurringStream[];
  expected: StreamProjection[];
  actuals: StreamActual[];
};

export function fetchSpendingSummary(
  hass: Hass,
  entry: string | undefined,
  month?: string
): Promise<SpendingSummary> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/spending_summary",
    ...(month ? { month } : {}),
    ...(entry ? { entry_id: entry } : {}),
  });
}

export function fetchSpendingRecurring(
  hass: Hass,
  entry: string | undefined,
  month?: string
): Promise<SpendingRecurring> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/spending_recurring",
    ...(month ? { month } : {}),
    ...(entry ? { entry_id: entry } : {}),
  });
}

export function fetchSpendingTransactions(
  hass: Hass,
  entry: string | undefined,
  month?: string,
  theme?: string
): Promise<{ month: string; censored: boolean; transactions: SpendingTxn[] }> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/spending_transactions",
    ...(month ? { month } : {}),
    ...(theme ? { theme } : {}),
    ...(entry ? { entry_id: entry } : {}),
  });
}

export function listEntries(hass: Hass): Promise<EntryInfo[]> {
  return hass.connection.sendMessagePromise({ type: "netwrth/entries" });
}

export function reveal(
  hass: Hass,
  entry: string | undefined,
  code: string,
  ttlMinutes?: number
): Promise<{ ok: boolean; error?: string }> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/reveal",
    code,
    ...(ttlMinutes !== undefined ? { ttl_minutes: ttlMinutes } : {}),
    ...(entry ? { entry_id: entry } : {}),
  });
}

export function conceal(hass: Hass, entry?: string): Promise<{ ok: boolean }> {
  return hass.connection.sendMessagePromise({
    type: "netwrth/conceal",
    ...(entry ? { entry_id: entry } : {}),
  });
}

// Websocket errors arrive as {code, message} (result frames) or as a bare
// number (home-assistant-js-websocket's ERR_* codes, e.g. 3 = connection
// lost), not as Error objects: `e.message ?? String(e)` printed
// "[object Object]".
export function errorText(e: unknown): string {
  if (e == null) return "Unknown error";
  if (typeof e === "string") return e;
  if (typeof e === "number") return e === 3 ? "Connection lost" : `Error ${e}`;
  const o = e as { message?: unknown; error?: { message?: unknown } };
  if (typeof o.message === "string") return o.message;
  if (typeof o.error?.message === "string") return o.error.message;
  return String(e);
}

// The websocket error code ("not_enabled", "not_found", "netwrth_error", 3 …).
export function errorCode(e: unknown): string | number | undefined {
  if (typeof e === "number") return e;
  const o = e as { code?: unknown; error?: { code?: unknown } } | null;
  const c = o?.code ?? o?.error?.code;
  return typeof c === "string" || typeof c === "number" ? c : undefined;
}
