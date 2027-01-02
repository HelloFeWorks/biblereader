// Keeps reading the same on every device. The phone's copy always works by itself;
// this sends up what changed here, then brings down what changed elsewhere.
//
// Each day is two lists of short strings: whole chapters ("43.3") and verses ("43.3.1-16").
// Only additions and removals are sent, never a whole day, so two phones
// logging on the same day both keep what they logged.
export const pack = st => {
  const days = {}, at = d => days[d] ??= { c: [], p: [] };
  st.reads.forEach(([b, c, d]) => at(d).c.push(b + '.' + c));
  st.part.forEach(([b, c, d, x, z]) => at(d).p.push(`${b}.${c}.${x}-${z}`));
  return days;
};

export const unpack = (days, old = { reads: [], part: [] }) => {
  const reads = [], part = [], want = new Set();
  for (const d in days) {
    days[d].c.forEach(s => want.add(s + '.' + d));
    const by = {};
    days[d].p.forEach(s => { const [b, c, r] = s.split('.'), [x, z] = r.split('-').map(Number), h = by[b + '.' + c] ??= new Set(); for (let v = x; v <= z; v++) h.add(v); });
    // ranges that overlap after joining two phones become one
    for (const k in by) {
      const [b, c] = k.split('.').map(Number); let last;
      [...by[k]].sort((a, z) => a - z).forEach(v => last && last[4] === v - 1 ? last[4] = v : part.push(last = [b, c, +d, v, v]));
    }
  }
  // keep the order things were logged in, then add what's new
  old.reads.forEach(r => { if (want.delete(r.join('.'))) reads.push(r); });
  [...want].map(k => k.split('.').map(Number)).sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]).forEach(r => reads.push(r));
  part.sort((a, b) => a[2] - b[2]);
  return { reads, part };
};

const less = (a, b) => a.filter(x => !b.includes(x));
const none = { c: [], p: [] };
export const changes = (base, now) => {
  const out = {};
  for (const d of new Set([...Object.keys(base), ...Object.keys(now)])) {
    const a = base[d] || none, b = now[d] || none;
    const o = { addC: less(b.c, a.c), addP: less(b.p, a.p), delC: less(a.c, b.c), delP: less(a.p, b.p) };
    if (o.addC.length + o.addP.length + o.delC.length + o.delP.length) out[d] = o;
  }
  return out;
};
const apply = (day, o) => ({ c: [...less((day || none).c, o.delC), ...less(o.addC, (day || none).c)], p: [...less((day || none).p, o.delP), ...less(o.addP, (day || none).p)] });

const KEYS = ['goal', 'g', 'by', 'bud', 'seen'];
export const settings = st => JSON.stringify(Object.fromEntries(KEYS.map(k => [k, st[k] ?? null])));

// phone: { get(), set(partial) }   memo: { get(), set(m) }   cloud: { push(changes), pull(since), getSettings(), putSettings(s) }
export async function sync(uid, phone, memo, cloud) {
  let m = memo.get();
  if (!m || m.uid !== uid) m = { uid, days: {}, at: null, set: null };

  // 1. send what changed here
  const sent = changes(m.days, pack(phone.get()));
  if (Object.keys(sent).length) {
    await cloud.push(sent);
    for (const d in sent) m.days[d] = apply(m.days[d], sent[d]);
    memo.set(m);
  }

  // 2. bring down what changed anywhere, keeping anything logged here in the meantime
  const { days, at } = await cloud.pull(m.at);
  const st = phone.get(), now = pack(st), waiting = changes(m.days, now);
  let touched = false;
  for (const d in days) {
    const next = waiting[d] ? apply(days[d], waiting[d]) : days[d];
    if (Object.keys(changes({ [d]: now[d] || none }, { [d]: next })).length) touched = true;
    now[d] = next; m.days[d] = { c: [...days[d].c], p: [...days[d].p] };
  }
  m.at = at ?? m.at;
  if (touched) phone.set(unpack(now, st));
  memo.set(m);

  // 3. settings: a change made here goes up; otherwise the account's copy comes down.
  //    On a phone that has never synced, the account wins.
  const mine = settings(phone.get());
  const theirs = m.set === null || mine === m.set ? await cloud.getSettings() : null;
  if (theirs) {
    const t = JSON.parse(theirs);
    if (!t.goal) t.goal = phone.get().goal; // a goal picked here beats one never picked
    if (theirs !== mine) phone.set(t);
    m.set = theirs;
  } else if (mine !== m.set) {
    await cloud.putSettings(mine);
    m.set = mine;
  }
  memo.set(m);
}
