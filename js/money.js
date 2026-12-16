// Money math for Easy-Split. Everything is in paise (integers) so totals always add up exactly.

export const SPLIT_TYPES = {
  equal: 'Equal',
  exact: 'Unequal',
  parts: 'By parts',
  percent: 'By percent',
};

/** "1,234.50" or "1234.5" -> 123450 paise. Returns NaN for junk. */
export function toPaise(value) {
  if (typeof value === 'number') return Math.round(value * 100);
  const s = String(value ?? '').replace(/[,\s₹]/g, '');
  if (s === '' || !/^-?\d*\.?\d*$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}

export function toNumber(value) {
  const s = String(value ?? '').replace(/[,\s%]/g, '');
  if (s === '' || !/^-?\d*\.?\d*$/.test(s)) return NaN;
  return parseFloat(s);
}

const fmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function formatINR(paise, { sign = false } = {}) {
  const n = Number(paise) || 0;
  const s = '₹' + fmt.format(Math.abs(n) / 100);
  if (n < 0) return '−' + s;
  return sign && n > 0 ? '+' + s : s;
}
export const rupees = (paise) => Math.round(Number(paise)) / 100;

/**
 * Split `total` paise in proportion to `weights` (largest remainder method).
 * The result always adds up to exactly `total`.
 */
export function allocate(total, weights) {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (!(sumW > 0)) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sumW);
  const out = raw.map((r) => Math.floor(r));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .filter((x) => weights[x.i] > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left > 0 && order.length; k++, left--) out[order[k % order.length].i] += 1;
  return out;
}

/**
 * Work out who owes what for one expense.
 * input = {
 *   subtotal: paise (amount before extra charges),
 *   type: 'equal' | 'exact' | 'parts' | 'percent',
 *   people: [{ id, included: bool, value: string }]   value = rupees / parts / percent
 *   charges: [{ label, percent }]   e.g. GST 18, service charge 10, discount -10
 * }
 * returns { ok, error, total, chargeTotal, charges: [{label, percent, amount}], shares: [{id, amount, base}] }
 */
export function computeSplit({ subtotal, type, people, charges = [] }) {
  const res = { ok: false, error: '', total: 0, chargeTotal: 0, charges: [], shares: [] };
  if (!Number.isFinite(subtotal) || subtotal <= 0) return { ...res, error: 'Enter the amount' };

  // Extra charges. Discounts (negative %) come off the bill first; GST, service charge, tip etc.
  // are then worked out on the discounted amount, like on a real bill.
  const clean = charges
    .map((c) => ({ label: (c.label || 'Charge').trim() || 'Charge', percent: toNumber(c.percent) }))
    .filter((c) => Number.isFinite(c.percent) && c.percent !== 0);
  let discounted = subtotal;
  for (const c of clean.filter((c) => c.percent < 0)) {
    const amount = Math.round((subtotal * c.percent) / 100);
    discounted += amount;
    res.charges.push({ ...c, amount });
  }
  for (const c of clean.filter((c) => c.percent > 0)) {
    res.charges.push({ ...c, amount: Math.round((discounted * c.percent) / 100) });
  }
  res.chargeTotal = res.charges.reduce((a, c) => a + c.amount, 0);
  res.total = subtotal + res.chargeTotal;
  if (res.total < 0) return { ...res, error: 'Charges make the total negative' };

  const active = people.filter((p) => p.included);
  if (!active.length) return { ...res, error: 'Pick at least one person' };

  let weights;
  if (type === 'equal') {
    weights = active.map(() => 1);
  } else if (type === 'exact') {
    weights = active.map((p) => toPaise(p.value || 0));
    if (weights.some((w) => !Number.isFinite(w) || w < 0)) return { ...res, error: 'Check the amounts' };
    const sum = weights.reduce((a, b) => a + b, 0);
    if (sum !== subtotal) {
      const diff = subtotal - sum;
      return { ...res, error: `Amounts add up to ${formatINR(sum)}. ${diff > 0 ? formatINR(diff) + ' left to assign' : formatINR(-diff) + ' too much'}` };
    }
  } else if (type === 'parts') {
    weights = active.map((p) => toNumber(p.value === '' || p.value == null ? 1 : p.value));
    if (weights.some((w) => !Number.isFinite(w) || w < 0)) return { ...res, error: 'Parts must be numbers' };
    if (!(weights.reduce((a, b) => a + b, 0) > 0)) return { ...res, error: 'Give at least one part' };
  } else if (type === 'percent') {
    weights = active.map((p) => toNumber(p.value || 0));
    if (weights.some((w) => !Number.isFinite(w) || w < 0)) return { ...res, error: 'Percentages must be numbers' };
    const sum = weights.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 100) > 0.001) {
      return { ...res, error: `Percentages add up to ${+sum.toFixed(2)}%. They need to make 100%` };
    }
  } else {
    return { ...res, error: 'Unknown split type' };
  }

  const base = allocate(subtotal, weights);
  const final = allocate(res.total, weights);
  res.shares = active.map((p, i) => ({ id: p.id, base: base[i], amount: final[i] }));
  res.ok = true;
  return res;
}

/**
 * Net balance per person in paise. Positive = is owed money. Negative = owes money.
 * Only confirmed settlements count.
 */
export function computeNets({ memberIds = [], expenses = [], shares = [], settlements = [] }) {
  const net = {};
  for (const id of memberIds) net[id] = 0;
  const add = (id, v) => { net[id] = (net[id] || 0) + v; };
  for (const e of expenses) add(e.paid_by, Number(e.total));
  for (const s of shares) add(s.user_id, -Number(s.amount));
  for (const s of settlements) {
    if (s.status !== 'confirmed') continue;
    add(s.from_user, Number(s.amount));
    add(s.to_user, -Number(s.amount));
  }
  return net;
}

/**
 * Fewest payments to settle everyone: repeatedly match the biggest debtor with the biggest creditor.
 * Returns [{from, to, amount}] in paise.
 */
export function simplifyDebts(net) {
  const debtors = [], creditors = [];
  for (const [id, v] of Object.entries(net)) {
    if (v < 0) debtors.push({ id, amt: -v });
    else if (v > 0) creditors.push({ id, amt: v });
  }
  const out = [];
  while (debtors.length && creditors.length) {
    debtors.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
    creditors.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
    const d = debtors[0], c = creditors[0];
    const amt = Math.min(d.amt, c.amt);
    out.push({ from: d.id, to: c.id, amount: amt });
    d.amt -= amt; c.amt -= amt;
    if (d.amt === 0) debtors.shift();
    if (c.amt === 0) creditors.shift();
  }
  return out;
}
