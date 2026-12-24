// Amounts arrive in the netwrth account's base currency. Formatters are made
// per currency instead of switching one global, because two connections with
// different base currencies can share a dashboard.
export type Formatters = {
  money: (v: number, cents?: boolean) => string;
  // Axis-friendly short notation: $950K, $1.2M.
  moneyCompact: (v: number) => string;
  signedMoney: (v: number) => string;
  // Spending amounts: masked while censored, cents only under 100.
  amt: (v: number, censored: boolean) => string;
};

const cache = new Map<string, Formatters>();

function make(currency: string): Formatters {
  const nf = (o: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency, ...o });
  const whole = nf({ maximumFractionDigits: 0 });
  const cents = nf({});
  const compact = nf({ notation: "compact", maximumFractionDigits: 1 });
  const money = (v: number, c = false) => (c ? cents : whole).format(v);
  return {
    money,
    moneyCompact: (v) => compact.format(v),
    signedMoney: (v) => `${v >= 0 ? "+" : ""}${whole.format(v)}`,
    amt: (v, censored) => (censored ? MASK : money(v, Math.abs(v) < 100)),
  };
}

export function formatters(currency: string | null | undefined): Formatters {
  // Intl throws on a malformed code; a wrong symbol beats a dead card.
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : "USD";
  let f = cache.get(code);
  if (!f) {
    f = make(code);
    cache.set(code, f);
  }
  return f;
}

// Placeholder shown instead of dollar amounts while censor mode is on. The
// backend only serves rescaled values then, so this is cosmetic on top of
// server-side redaction, not the redaction itself.
export const MASK = "•••••";

export function pct(v: number): string {
  if (!isFinite(v)) return "–";
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
}

export function shortDate(ts: number, withTime = false): string {
  const d = new Date(ts);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}
