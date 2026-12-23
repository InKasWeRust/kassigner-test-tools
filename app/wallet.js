// SPDX-License-Identifier: GPL-3.0-or-later
// KasSigner test tool: glue between the page, the KasSigner SDK (MPL-2.0, sdk/),
// the kaspa-rest-server API, a public node's wRPC JSON port and the camera.
// The SDK and its wasm at the page's version, from this module's own address (see index.html).
const V = new URL(import.meta.url).search;
const K = await import('../sdk/kassigner_sdk.js' + V), init = K.default;

// NET is the name a node must give its network. The SDK itself takes no network: every address it
// writes is a mainnet one, KasSigner being mainnet only (2026-11-02).
export const NET = 'mainnet', GAP = 20, BATCH = 100, SPARE = 5, SLOT = 225;
// The most addresses a branch is searched to. A REST server answering "used" for every address made
// discovery run for ever, a request every 250 ms, started again by every auto-sync (audit of 2026-10-31).
export const MAX_INDEX = 10000;
let P = null, R = null;

export async function boot() {
  if (!P) {
    await init({ module_or_path: new URL('../sdk/kassigner_sdk_bg.wasm' + V, import.meta.url) });
    P = K.Profile.esp32s3();
// #full
    R = K.Rates.mainnet(); // what a fee is paid over: the watch-only SDK package has none
// #end
  }
  return { version: K.version(), maxInputs: P.maxInputs };
}
export const errMsg = e => typeof e === 'string' ? e : (e && e.message) || String(e);

// Amounts are bigint sompi end to end; never through a float.
const U = 100000000n;
export function fmtKas(s, min = 2) {
  s = BigInt(s); const neg = s < 0n; if (neg) s = -s;
  const w = (s / U).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let f = (s % U).toString().padStart(8, '0').replace(/0+$/, '');
  if (f.length < min) f = f.padEnd(min, '0');
  return (neg ? '-' : '') + w + (f ? '.' + f : '');
}
// A comma is taken only between thousands, as fmtKas writes them (1,234.5): any other comma is refused, never
// dropped, since `1,5` meant as one and a half would otherwise be read as 15 (audit of 2026-12-15).
// No more than rusty-kaspa lets one output hold, MAX_SOMPI, 29 billion KAS: past 64 bits the SDK would take
// what is left over, a smaller amount than the page shows (audit of 2026-12-23).
const MAX_SOMPI = 29000000000n * U;
export function parseKas(t) {
  t = String(t).trim();
  if (t.includes(',')) {
    if (!/^\d{1,3}(,\d{3})+(\.\d{0,8})?$/.test(t)) throw new Error('Use a dot for decimals (1.5); a comma only between thousands (1,234.5)');
    t = t.replace(/,/g, '');
  }
  if (!t || t === '.' || !/^\d*(\.\d{0,8})?$/.test(t)) throw new Error('Enter an amount in KAS, up to 8 decimals');
  const [w, f = ''] = t.split('.');
  const s = BigInt(w || '0') * U + BigInt(f.padEnd(8, '0'));
  if (s > MAX_SOMPI) throw new Error('That is more KAS than will ever exist');
  return s;
}
export const short = (a, n = 8) => a && a.length > 2 * n + 9 ? a.slice(0, n + 6) + '…' + a.slice(-n) : a;
export const toHex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export function fromHex(h) {
  h = h.replace(/\s+/g, '').replace(/^0x/i, '');
  if (!h || !/^([0-9a-f]{2})+$/i.test(h)) throw new Error('Not a hex payload');
  const o = new Uint8Array(h.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16);
  return o;
}
const enc = new TextEncoder();
export const textBytes = t => enc.encode(t);

// What a unit handed over.
export function readImport(bytes) { const im = K.readImport(bytes); return { kind: im.kind, account: im.account, group: im.group, descriptor: im.descriptor }; }
export const checkAddress = a => K.scriptOfAddress(a);
// A signed message as a signer writes it, its signature checked over its text against its address's key:
// the SDK's check, the one a unit runs on a file from its card. Throws the SDK's reason when it does not hold.
export function verifyMessage(bytes) { const v = K.verifyMessage(bytes), r = v.record; return { text: r.text, address: r.address, signature: r.signature, key: v.key }; }

// kaspa-rest-server: one request at a time, 250 ms apart, backing off on 429. One base, api.kaspa.org's or
// yours: a failed request is tried once more.
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A request given up because its sync or refresh was cancelled (Lock & forget, a wallet or card removed):
// final, so nothing tries it again.
const cancelled = () => Object.assign(new Error('Cancelled'), { final: true });
const big = t => t.replace(/"(amount|balance|previous_outpoint_amount|blockDaaScore)"\s*:\s*(\d+)/g, '"$1":"$2"');
// Answers read only up to a cap, counted as they arrive and never read past it: a server or a resolver
// sending more is refused, not read whole (audit of 2026-12-16). REST_MAX holds many times a wallet of
// thousands of coins, or a history page of large transactions; a node's message is checked against
// NODE_MAX before it is decoded.
export const REST_MAX = 32 * 1024 * 1024, RESOLVER_MAX = 64 * 1024, NODE_MAX = 32 * 1024 * 1024;
const capText = n => n >= 1024 * 1024 ? (n / (1024 * 1024)) + ' MB' : (n / 1024) + ' KB';
async function capped(r, max) {
  const over = () => { const e = new Error('Its answer is larger than ' + capText(max) + ': refused'); e.final = true; return e; };
  if (Number(r.headers.get('content-length')) > max) throw over();
  if (!r.body || !r.body.getReader) { const t = await r.text(); if (t.length > max) throw over(); return t; }
  const rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    got += value.byteLength; if (got > max) { try { await rd.cancel(); } catch (_) {} throw over(); }
    parts.push(value);
  }
  const all = new Uint8Array(got); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
// How long a 429 asks to wait, in ms, a minute at most: its Retry-After header, or its text (`retry in 22 s`,
// api.kaspa.org's), since a browser hides the header unless the server lets it be read. 0 when it says neither.
const WAIT_MAX = 60000;
export function waitOf(r, text) {
  const h = r.headers.get('retry-after'), m = h && /^\d{1,6}$/.test(h.trim()) ? [0, h, 's'] : /retry (?:in|after) (\d{1,6}(?:\.\d{1,3})?)\s*(ms|s|m)?/i.exec(text);
  return m ? Math.min(WAIT_MAX, Math.max(1000, Number(m[1]) * ({ ms: 1, m: 60000 }[String(m[2]).toLowerCase()] || 1000))) : 0;
}
export class Rest {
  // `own`: your own server. A redirect from it is refused, not followed: it would carry your addresses to
  // another host (audit of 2026-12-23).
  constructor(base, own) { this.own = !!own; this.base = base.replace(/\/+$/, ''); this.q = Promise.resolve(); this.last = -Infinity; this.hold = 0; this.floor = 0; this.until = 0; this.onWait = null; }
  // Too many requests, by the server's word (429), or no response at all to a patient one: every request after
  // it waits, 2, 4, 8, at most 15 s, until one is answered, and they then go slower, 0.75 to 2 s apart, easing
  // back as answers come. Each request went back to full speed on its own before, into the limit again
  // (2026-12-23).
  slower() { this.hold = Math.min(15000, this.hold ? this.hold * 2 : 2000); this.floor = Math.min(2000, Math.max(750, this.floor * 1.5)); }
  // The server's own word on how long: no request goes out before then. The waits above, guessed, gave up at
  // 14 s while it still asked for 22 more, and the sync failed (2026-12-23).
  asked(ms) { this.until = performance.now() + ms + 500; this.hold = 0; this.floor = Math.min(2000, Math.max(750, this.floor * 1.5)); }
  // Waits its turn, in steps, so a cancelled request leaves at once. `onWait`: told the seconds while the
  // server's wait runs, and 0 after it.
  async turn(pace, stop) {
    const left = () => Math.max(this.last + Math.max(pace, this.floor) + this.hold, this.until) - performance.now(), n = Math.ceil((this.until - performance.now()) / 1000), tell = n > 0 && this.onWait;
    if (tell) tell(n);
    for (let ms; (ms = left()) > 0 && !(stop && stop.aborted);) await sleep(Math.min(ms, 500));
    if (tell) tell(0);
  }
  answered() { this.hold = 0; this.floor = this.floor > 250 ? this.floor * 0.97 : 0; }
  // o.pace: ms between requests (default 250). o.patient: a request that gets no response at all (often a
  // 429/5xx from the server's gateway without CORS headers, which the browser hides) is tried again, three times.
  // o.stop: once it is aborted, nothing more is sent: checked after every wait, before every try.
  async once(path, body, o = {}) {
    for (let a = 0, n = 0, waited = 0; ; a++) {
      await this.turn(o.pace || 250, o.stop);
      if (o.stop && o.stop.aborted) throw cancelled();
      this.last = performance.now(); // never the computer's clock: set back, it held every request (2026-12-23)
      // no-store: a history request names an address in its URL, and no answer is kept in the browser's
      // cache (audit of 2026-12-16).
      const opt = { signal: AbortSignal.timeout(15000), cache: 'no-store', redirect: this.own ? 'manual' : 'follow' };
      if (body !== undefined) Object.assign(opt, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
      let r;
      try { r = await fetch(this.base + path, opt); }
      catch (e) { if (o.patient && n < 3) { n++; this.slower(); continue; } if (o.patient) e.tried = true; throw e; }
      if (r.type === 'opaqueredirect') { const e = new Error('Your REST API redirects to another address: not followed. Enter the final address in Settings.'); e.final = true; throw e; }
      let t;
      if (r.status === 429) {
        t = await capped(r, RESOLVER_MAX).catch(() => '');
        const ms = waitOf(r, t); if (ms) { this.asked(ms); waited += ms; } else this.slower();
        // Three more tries; more of them when the waits asked for are short, up to a minute in all.
        if (a < 3 || (ms && waited < WAIT_MAX && a < 12)) continue;
      } else { this.answered(); t = await capped(r, REST_MAX); }
      if (!r.ok) {
        let m = t; try { const j = JSON.parse(t); m = j.detail ? (typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)) : (j.error || t); } catch (_) {}
        const e = new Error('REST ' + r.status + ': ' + String(m).slice(0, 240)); e.final = r.status < 500 && r.status !== 429; e.tried = r.status === 429; throw e;
      }
      return JSON.parse(big(t));
    }
  }
  // o.single: never sent again on a failure, since a submission whose answer was lost may have gone through
  // and the same transaction sent again is refused as a duplicate (audit of 2026-12-15). Only a 429 is
  // tried again, inside once(): a server sends it before reading the request.
  call(path, body, o) {
    const run = async () => {
      let err;
      for (let t = 0; t < (o && o.single ? 1 : 2); t++) { try { return await this.once(path, body, o); } catch (e) { err = e; if (e.final || e.tried) throw e; } }
      throw err;
    };
    const p = this.q.then(run, run); this.q = p.catch(() => {}); return p;
  }
}

// Gap-limit discovery: every branch (receive and change; per cosigner in a 45' group) is checked
// until GAP unused follow its last used one, all branches sharing requests of up to BATCH addresses.
// `prev` (an earlier result) resumes after each branch's last used address; used stays used.
// The unused ones below it are asked again too: one of them may be paid later, and was never marked used
// (2026-12-23).
// Each branch keeps SPARE fresh addresses past its last used one, and stops at MAX_INDEX: a branch
// that reaches it without GAP unused addresses comes back `capped`.
// Addresses derived once are kept on the wallet, this session only: an auto-sync derived the same
// batch again every minute, about 50 ms on the page's thread each time.
export function addrOf(w, cos, chain, i) {
  const c = w.addrs || (w.addrs = new Map()), k = cos + ':' + chain + ':' + i;
  let a = c.get(k);
  if (a === undefined) { a = w.group ? w.group.address(cos, chain, i) : w.account.address(chain, i); c.set(k, a); }
  return a;
}
// A vault of one key pays its key (kaspa:q…), as rusty-kaspa's wallet makes its addresses
// (2026-12-01). Releases v1.0.6 to v1.1.1 gave it the address of a 1-of-1 script instead
// (kaspa:p…): those are discovered too, by the same rule, so coins left there are found and spent.
export const oneKey = w => !!(w && w.group && w.group.paysAKey);
const oldView = w => ({ group: { total: 1, address: (c, ch, i) => w.group.oneOfOneAddress(c, ch, i) }, addrs: w.oldAddrs || (w.oldAddrs = new Map()) });
export const discoverOld = (rest, w, prev, stop) => discover(rest, oldView(w), null, prev, stop);
export async function discover(rest, w, onStep, prev, stop) {
  const cosigners = w.group ? w.group.total : 1, br = [];
  for (let cos = 0; cos < cosigners; cos++) for (const chain of [0, 1]) {
    const p = prev && prev.find(b => b.cosigner === cos && b.chain === chain), last = p ? p.last : -1;
    const held = p ? p.list.filter(a => a.index <= last) : [];
    br.push({ cosigner: cos, chain, last, i: last + 1, list: held.filter(a => a.used), skipped: held.filter(a => !a.used).map(a => a.index) });
  }
  const top = ch => Math.max(...br.filter(b => b.chain === ch).map(b => b.last));
  let checked = 0;
  for (;;) {
    const req = [];
    for (const b of br) {
      while (b.skipped.length && req.length < BATCH) { const i = b.skipped.shift(); req.push({ b, index: i, address: addrOf(w, b.cosigner, b.chain, i) }); }
      while (b.i <= b.last + GAP && b.i < MAX_INDEX && req.length < BATCH) req.push({ b, index: b.i, address: addrOf(w, b.cosigner, b.chain, b.i++) });
    }
    if (!req.length) break;
    if (stop && stop.aborted) throw cancelled();
    const res = await rest.call('/addresses/active', { addresses: req.map(r => r.address) }, { stop });
    if (stop && stop.aborted) throw cancelled();
    const act = new Set(res.filter(x => x.active).map(x => x.address));
    for (const r of req) { const used = act.has(r.address); if (used && r.index > r.b.last) r.b.last = r.index; r.b.list.push({ cosigner: r.b.cosigner, chain: r.b.chain, index: r.index, address: r.address, used }); }
    checked += req.length;
    if (onStep) onStep({ checked, recv: top(0), chg: top(1) });
  }
  return br.map(b => ({ cosigner: b.cosigner, chain: b.chain, last: b.last, next: b.last + 1, capped: b.last + GAP >= MAX_INDEX, list: b.list.sort((x, y) => x.index - y.index).slice(0, b.last + 1 + SPARE) }));
}

// Coins: from a node when it keeps the UTXO index, your own or a public one, REST otherwise. A node reads them
// from its own index, pruned or not, at no cost by address; api.kaspa.org counts every address against its
// limit, and a balance waited minutes on it (2026-12-23).
const byAmount = l => l.sort((a, b) => a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0);
// Mining rewards wait. A coin a coinbase made is spent only once the network's DAA score has passed its
// block's by rusty-kaspa's coinbase maturity, 1,000 on mainnet; until then it is left out of the coins, and
// so out of the balance and every send, as a node would refuse it once signed (2026-11-02). The rule is
// the SDK's (Coin.spendableAt). The score is asked only when a mining reward is there: from your node with
// the coins, from the REST API's blockdag info with theirs. A reward that came without its block's DAA
// score is left out too: nothing says it has matured.
const ripe = async (coins, now) => {
  if (!coins.some(c => c.cb)) return coins;
  const at = await now();
  return coins.filter(c => !c.cb || (c.daa != null && K.Coin.withEntry(c.txId, c.index, c.amount, c.daa, true).spendableAt(at) === true));
};
// UTXOs bound to a covenant, under the covenant hardfork, are left out of the coins, and so out of the
// balance, every send and every card claim: a plain send that spent one would end its covenant there, and
// the node refuses it (the SDK refuses such a coin too, Coin.boundTo). A node lists each UTXO's covenant id
// with it. The REST API's UTXO listing leaves it out (kaspa-rest-server's /addresses/utxos declares only
// amount, script, DAA score and coinbase); its transaction search has it, output by output, from its
// database: the UTXOs' own transactions are asked for, up to 1,000 a request. A UTXO the search does not
// answer for, too new for its database or asked in a search that failed, is not checked (c.unk): it is
// kept apart, out of the balance and of every automatic choice, until a sync checks it. Taken as unbound,
// it went into both (audit of 2026-12-15).
const free = coins => coins.filter(c => !c.cov);
async function markBound(rest, coins, stop) {
  const ids = [...new Set(coins.filter(c => !c.cov).map(c => c.txId))], seen = new Set();
  for (let j = 0; j < ids.length; j += 1000) {
    let page;
    try { page = await rest.call('/transactions/search?fields=transaction_id,outputs', { transactionIds: ids.slice(j, j + 1000) }, { stop }); }
    catch (e) { if (stop && stop.aborted) throw e; break; }
    if (stop && stop.aborted) throw cancelled();
    const bound = new Map();
    for (const t of Array.isArray(page) ? page : []) for (const o of (t && t.outputs) || []) {
      if (!o || o.index == null) continue;
      const k = String(t.transaction_id).toLowerCase() + ':' + o.index; seen.add(k); if (o.covenant_id) bound.set(k, o.covenant_id);
    }
    for (const c of coins) { const id = bound.get(c.txId + ':' + c.index); if (id) c.cov = id; }
  }
  for (const c of coins) if (!c.cov && !seen.has(c.txId + ':' + c.index)) c.unk = true;
}
// A number of the REST API's blockdag info, `key`, as a bigint; `what` names it when it is missing.
const dagNumber = async (rest, key, what, stop) => {
  const v = (await rest.call('/info/blockdag', undefined, { stop }))[key];
  if (v == null || !/^\d+$/.test(String(v))) throw new Error('no ' + what + ' in the REST API\'s blockdag info');
  return BigInt(v);
};
const restDaa = (rest, stop) => dagNumber(rest, 'virtualDaaScore', 'DAA score', stop);
// The network's own clock, its past median time, in ms since 1970, UTC: the clock consensus holds a time
// lock to. A spend whose lock time is a time is final only once that clock is past it (rusty-kaspa 2.3.0,
// tx_validation_in_header_context.rs), and it trails the time of day by about two minutes.
// A reading before 2021 or after 2099 is no reading: one far past what a date holds broke the card dates
// built from it (audit of 2026-12-16). Bounds of the calendar only, never the computer's clock.
export const networkTime = async (rest, stop) => {
  const t = await dagNumber(rest, 'pastMedianTime', 'past median time', stop);
  if (t < 1609459200000n || t >= 4102444800000n) throw new Error('the REST API\'s past median time is not a date this page can use');
  return t;
};
// A coin as a node or the REST API lists it, checked before it counts: a 64-hex transaction id, an
// output index that fits 32 bits, an amount and a DAA score that are whole numbers fitting 64 bits. The
// same outpoint listed again is kept once when it is the same coin, in every field; listed as another, or
// anything malformed, stops the read (audits of 2026-12-15 and 2026-12-16): a negative amount or a coin
// counted twice changed the balance before, and a second copy with another covenant, coinbase flag or DAA
// score was dropped unseen.
const U64 = (v, what) => { const t = typeof v === 'bigint' ? v.toString() : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v : ''; if (!/^\d{1,20}$/.test(t) || BigInt(t) > 0xffffffffffffffffn) throw new Error('The coin list is malformed: ' + what); return BigInt(t); };
// Ids in lower case, so the same outpoint written in two cases is one coin, and matches the covenant
// search's answer (audit of 2026-12-16).
function addCoin(out, keys, c) {
  if (typeof c.txId !== 'string' || !/^[0-9a-f]{64}$/i.test(c.txId)) throw new Error('The coin list is malformed: a transaction id');
  c.txId = c.txId.toLowerCase();
  if (!Number.isInteger(c.index) || c.index < 0 || c.index > 0xffffffff) throw new Error('The coin list is malformed: an output index');
  const k = c.txId + ':' + c.index, had = keys.get(k);
  if (had) { if (had.amount !== c.amount || had.address !== c.address || had.daa !== c.daa || had.cb !== c.cb || (had.cov || null) !== (c.cov || null)) throw new Error('The coin list is malformed: ' + k + ' listed twice, as two coins'); return; }
  keys.set(k, c); out.push(c);
}
// Whether the node is asked for coins. Never a public one when you set your own REST API: your addresses were
// to go there alone (audit of 2026-12-24).
export const nodeCoins = (rest, node) => !!(node && node.serves && (node.own || !rest.own));
// The same from a node alone; a failure is thrown, never an empty wallet. Its score is asked every time, which
// also says whether it is still in sync: one that fell behind would show coins already spent.
export async function nodeUtxos(addrMap, node, stop) {
  const addrs = [...addrMap.keys()], out = [], keys = new Map(), via = node.own ? 'your node' : 'a public node';
  for (let j = 0; j < addrs.length; j += 500) {
    if (stop && stop.aborted) break;
    for (const u of await node.utxos(addrs.slice(j, j + 500))) {
      const a = u.address || K.addressOfScript(u.script), m = addrMap.get(a);
      // Skipped as not ours, a wrong list read as an empty wallet (audit of 2026-12-24).
      if (!m) throw new Error('The coin list is malformed: a coin for an address it wasn’t asked about');
      addCoin(out, keys, { txId: u.transactionId, index: Number(u.index), amount: U64(u.amount, 'an amount'), daa: U64(u.blockDaaScore, 'a DAA score'), cb: !!u.isCoinbase, cov: u.covenantId || null, address: a, cosigner: m.cosigner || 0, chain: m.chain, addrIndex: m.index, old: !!m.old });
    }
  }
  const at = await node.daaScore();
  if (stop && stop.aborted) throw cancelled();
  return { list: byAmount(await ripe(free(out), () => at)), unchecked: [], via };
}
// The balance before the used addresses are known: a node's coins on the first PEEK addresses of each branch
// (shared out among a vault's cosigners). For show only, the discovery that follows may find more.
const PEEK = 200;
export async function firstCoins(w, node, stop) {
  const cos = w.group ? w.group.total : 1, n = Math.max(40, Math.floor(PEEK / cos)), map = new Map(), views = oneKey(w) ? [w, oldView(w)] : [w];
  for (const v of views) for (let c = 0; c < cos; c++) for (const chain of [0, 1]) for (let i = 0; i < n; i++) {
    if (i % 25 === 0) { await sleep(0); if (stop.aborted) throw cancelled(); } // the page's thread, left free in between
    map.set(addrOf(v, c, chain, i), { cosigner: c, chain, index: i, old: v !== w });
  }
  return nodeUtxos(map, node, stop);
}
// The addresses the coins are read for: all those found, and each branch's next `ahead`, GAP through a node.
export function coinMap(w, disc, old, ahead = GAP) {
  const map = new Map();
  for (const b of disc) {
    for (const a of b.list) map.set(a.address, { cosigner: b.cosigner, chain: b.chain, index: a.index });
    for (let i = b.last + 1; i <= b.last + ahead && i < MAX_INDEX; i++) map.set(addrOf(w, b.cosigner, b.chain, i), { cosigner: b.cosigner, chain: b.chain, index: i });
  }
  for (const b of old || []) for (const a of b.list) if (!map.has(a.address)) map.set(a.address, { cosigner: b.cosigner, chain: b.chain, index: a.index, old: true });
  return map;
}
// What discovery found (`disc`), with the addresses `coins` are on marked used, and each branch moved on past them.
export const grow = (w, disc, coins) => disc.map(b => {
  const paid = new Set(coins.filter(c => !c.old && c.cosigner === b.cosigner && c.chain === b.chain).map(c => c.addrIndex)), last = Math.max(b.last, ...paid);
  const had = new Map(b.list.map(a => [a.index, a])), list = [];
  for (let i = 0; i <= last + SPARE && i < MAX_INDEX; i++) { const a = had.get(i); list.push({ cosigner: b.cosigner, chain: b.chain, index: i, address: a ? a.address : addrOf(w, b.cosigner, b.chain, i), used: !!(a && a.used) || paid.has(i) }); }
  return { ...b, last, next: last + 1, capped: last + GAP >= MAX_INDEX, list };
});
// `stop`: once aborted, no more addresses are asked for. `list`: the coins that count; `unchecked`: those
// whose covenant is not known yet (REST only: a node lists it with each coin).
export async function fetchUtxos(rest, addrMap, node, stop) {
  if (nodeCoins(rest, node)) { try { return await nodeUtxos(addrMap, node, stop); } catch (e) { if (stop && stop.aborted) throw e; } }
  const addrs = [...addrMap.keys()], out = [], keys = new Map();
  for (let j = 0; j < addrs.length; j += 100) {
    const res = await rest.call('/addresses/utxos', { addresses: addrs.slice(j, j + 100) }, { stop });
    if (!Array.isArray(res)) throw new Error('The coin list is malformed: not a list');
    for (const u of res) {
      // An entry that is not a coin stops the read; it was skipped, and a broken list could look empty
      // (audit of 2026-12-16).
      // One with no address, or one for an address it wasn't asked about, too: skipped as not ours, a list of
      // them read as an empty wallet (audits of 2026-12-16).
      if (!u || typeof u !== 'object') throw new Error('The coin list is malformed: an entry that is not a coin');
      if (typeof u.address !== 'string') throw new Error('The coin list is malformed: a coin with no address');
      const m = addrMap.get(u.address); if (!m) throw new Error('The coin list is malformed: a coin for an address it wasn’t asked about');
      const e = u.utxoEntry || {}, o = u.outpoint || {};
      addCoin(out, keys, { txId: o.transactionId, index: typeof o.index === 'number' ? o.index : typeof o.index === 'string' && /^\d{1,10}$/.test(o.index) ? Number(o.index) : NaN, amount: U64(e.amount, 'an amount'), daa: e.blockDaaScore != null ? U64(e.blockDaaScore, 'a DAA score') : null, cb: !!e.isCoinbase, cov: e.covenantId || null, address: u.address, cosigner: m.cosigner || 0, chain: m.chain, addrIndex: m.index, old: !!m.old });
    }
  }
  await markBound(rest, out, stop);
  const ok = await ripe(free(out), () => restDaa(rest, stop));
  return { list: byAmount(ok.filter(c => !c.unk)), unchecked: byAmount(ok.filter(c => c.unk)), via: '' };
}

// #full
// Fee rates in sompi a gram, as the estimate gives them. A rate that is not a finite number above zero
// is no rate (null), and one below the minimum relay rate is taken as that rate. A non-number rate threw
// when a transaction was built, and a missing one became the minimum without a word (audit of
// 2026-10-31); an estimate with no usable rate at all is no estimate, which the page then says.
// MIN_RATE is the minimum relay rate every public node keeps, 100 sompi a gram: rusty-kaspa's
// DEFAULT_MINIMUM_RELAY_TRANSACTION_FEE, 100,000 sompi a kilogram, and the floor the SDK builds every
// fee at (FeeRate::MINIMUM). It was written here as 1 until 2026-11-01, which only the page's words
// used: no transaction was ever built under 100. HIGH_RATE, a hundred times it, is where the Sign
// screen asks for the fee to be checked.
// MAX_RATE is the most the custom field takes, nine digits: an estimate past it is no rate either, since one
// past 64 bits would reach the SDK as a smaller one than the page shows (audit of 2026-12-23).
export const MIN_RATE = 100, HIGH_RATE = 100 * MIN_RATE, MAX_RATE = 999999999;
const rateOf = b => { const v = b && b.feerate; return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_RATE ? Math.max(MIN_RATE, v) : null; };
const rates = (low, normal, priority) => {
  const r = { low: rateOf(low), normal: rateOf(normal), priority: rateOf(priority) };
  if (r.low == null && r.normal == null && r.priority == null) throw new Error('no usable fee rate in the estimate');
  return r;
};
export async function feeRates(rest, node, stop) {
  if (node && node.own) {
    try { const f = await node.fees(); return rates(f.low && f.low[0], f.normal && f.normal[0], f.priority); } catch (_) {}
  }
  const f = await rest.call('/info/fee-estimate', undefined, { stop });
  return rates(f.lowBuckets && f.lowBuckets[0], f.normalBuckets && f.normalBuckets[0], f.priorityBucket);
}
// #end

// #full
// Request formats: 'kspt' (the unit's compact one) or 'pskb' (rusty-kaspa's bundle, which carries
// every coin's whole entry and the derivation paths). Same transaction either way.
const coinOf = (c, fmt) => {
  if (fmt !== 'pskb') return new K.Coin(c.txId, c.index, c.amount);
  if (c.daa == null) throw new Error('A coin came without its DAA score; re-sync, or use KSPT');
  return K.Coin.withEntry(c.txId, c.index, c.amount, c.daa, c.cb);
};
// A one-key vault's coin at its old 1-of-1 address (c.old) is spent with that script.
const spend = (b, w, c, fmt) => {
  const coin = coinOf(c, fmt);
  if (!w.group) b.spendAccount(w.account, c.chain, c.addrIndex, coin);
  else if (c.old) b.spendGroupOneOfOne(w.group, c.cosigner, c.chain, c.addrIndex, coin);
  else b.spendGroup(w.group, c.cosigner, c.chain, c.addrIndex, coin);
};
const finish = (b, rate, fmt) => fmt === 'pskb' ? b.buildBundle(rate, R, P) : b.build(rate, R, P);

// Build the request; automatic coin choice takes the largest coins until the build stops saying Insufficient.
// `own`: the receive index `to` is at when it is one of a single-key wallet's own receive addresses, paid
// with payAccount, or swept with sweepToAccount for Max, so the device checks it and shows the output as
// YOURS, Receive #own (2026-11-01). Taken only when it is that address here too; otherwise `to` is paid as
// anyone's.
export function build({ w, coins, to, amount, max, feerate, changeIndex, fmt, own }) {
  checkAddress(to);
  if (!coins.length) throw new Error('No spendable coins');
  const rate = BigInt(Math.max(MIN_RATE, Math.ceil(feerate))), lim = P.maxInputs;
  const mine = !w.group && Number.isInteger(own) && own >= 0 && addrOf(w, 0, 0, own) === to;
  const mk = n => {
    const b = new K.RequestBuilder();
    for (const c of coins.slice(0, n)) spend(b, w, c, fmt);
    if (max) { if (mine) b.sweepToAccount(w.account, 0, own); else b.sweepTo(to); }
    else {
      if (mine) b.payAccount(w.account, own, amount); else b.pay(to, amount);
      w.group ? b.changeToGroup(w.group, w.me || 0, 1, changeIndex) : b.changeToAccount(w.account, 1, changeIndex);
    }
    return finish(b, rate, fmt);
  };
  if (max) { const n = Math.min(coins.length, lim); return { req: mk(n), used: coins.slice(0, n) }; }
  let n = 0, sum = 0n; while (n < coins.length && sum < amount) { sum += coins[n].amount; n++; }
  let lastErr;
  for (n = Math.max(1, n); n <= Math.min(coins.length, lim); n++) {
    try { return { req: mk(n), used: coins.slice(0, n) }; }
    catch (e) { lastErr = e; if (!/Insufficient/i.test(errMsg(e))) throw e; }
  }
  throw lastErr || new Error('Insufficient funds');
}

// Consolidation: up to the unit's input limit of `coins` (in the order given) swept to one fresh
// change address of the wallet's own, named as its own so the device checks it and shows it as CHANGE at
// any index (2026-11-01); the SDK refuses a sweep its fee would eat (SweepDust).
export const maxInputs = () => P.maxInputs;
export function consolidate({ w, coins, feerate, changeIndex, fmt }) {
  if (coins.length < 2) throw new Error('Nothing to consolidate: that needs at least 2 coins');
  const to = addrOf(w, w.me || 0, 1, changeIndex), used = coins.slice(0, P.maxInputs);
  const b = new K.RequestBuilder();
  for (const c of used) spend(b, w, c, fmt);
  if (w.group) b.sweepToGroup(w.group, w.me || 0, 1, changeIndex); else b.sweepToAccount(w.account, 1, changeIndex);
  return { req: finish(b, BigInt(Math.max(MIN_RATE, Math.ceil(feerate))), fmt), used, to };
}
// #end

// ── Covenant cards (cov++, 2026-11-03) ────────────────────────────────────────
// A Time-Locked Savings card: UTXOs its owner claims from a minute on, UTC, or its recovery wallet recovers,
// if it has one (to the minute since 2026-11-04). The card is its program, the SDK's (K.Card); its backup is
// one line of text, savings_v1(...), shown as the codes a unit reads (textCodes). Held in memory only, as
// everything here.
export const cardOf = line => K.Card.fromBackup(line);
export const makeCard = (owner, recovery, day, month, year, hour, minute) => K.Card.savings(owner, recovery || undefined, day, month, year, hour, minute);
// Which of a single-key wallet's first `depth` receive keys is the card's: its index, and whether it recovers
// (the owner's key claims). A vault holds none: a card's keys are account 0's.
export function cardSigner(card, w, depth) {
  if (!w || w.group) return null;
  const s = card.signer(w.account, depth);
  return s ? { index: s.index, recovers: s.recovers } : null;
}
// Its UTXOs, read as a wallet's are: your node when it keeps the UTXO index, the REST API otherwise.
export const cardUtxos = (rest, card, node, stop) => fetchUtxos(rest, new Map([[card.address(), { chain: 0, index: 0 }]]), node, stop);
// #full
// The claim, or the recovery, of up to the unit's input limit of `coins`: everything to `to`, the fee taken
// from it, under the card's own lock time, its unlock time. The key that signs named to the unit by `signer`
// when the wallet holds it; the unit finds it otherwise. `own`: `to`'s receive index when it is the wallet's
// own address, swept so the unit shows it as YOURS.
export function claimCard({ card, coins, to, feerate, fmt, signer, w, own }) {
  checkAddress(to);
  if (!coins.length) throw new Error('This card holds no UTXOs yet');
  const used = coins.slice(0, P.maxInputs), b = new K.RequestBuilder();
  b.lockUntil(card.unlockMs);
  for (const c of used) { const coin = coinOf(c, fmt); if (signer) b.spendCardAs(card, coin, w.account, signer.index); else b.spendCard(card, coin); }
  const mine = w && !w.group && Number.isInteger(own) && own >= 0 && addrOf(w, 0, 0, own) === to;
  if (mine) b.sweepToAccount(w.account, 0, own); else b.sweepTo(to);
  return { req: finish(b, BigInt(Math.max(MIN_RATE, Math.ceil(feerate))), fmt), used };
}
// #end

const svgUrl = s => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
export function requestCodes(bytes, fmt = 'kspt') {
  let c;
  try { c = K.codes(bytes, fmt, P); }
  catch (e) { throw /TooManyFrames/i.test(errMsg(e)) ? new Error('Too large for one ' + fmt.toUpperCase() + ' request on your device' + (fmt === 'pskb' ? '; use KSPT or fewer coins' : '; use fewer coins')) : e; }
  const urls = [];
  for (let i = 0; i < c.frames; i++) urls.push(svgUrl(c.svg(i, 8)));
  return urls;
}
export const textQr = text => svgUrl(K.codes(enc.encode(text), 'opaque', P).svg(0, 8));
// A text as every code a unit reads, by the units' rule: one bare code up to version 6, frames past it, at
// version 6 to 9, the smallest that takes five frames or fewer, then version 9 with more (2026-11-04); a
// card's backup line is two version-6 frames, with a recovery wallet or none.
export const textCodes = text => requestCodes(enc.encode(text), 'opaque');

export const newReader = () => new K.Reader(P, SLOT);
// #full
// Multisig: how far a (merged) reply is, and the merge of cosigners' replies to one request.
const readAny = (fmt, q, r) => fmt === 'pskb' ? K.readBundle(q, r, P) : K.readReply(q, r, P);
export function progress(fmt, reqBytes, reply) { const c = readAny(fmt, reqBytes, reply); return { signatures: c.signatures, present: c.present || 0, required: c.required, complete: c.complete }; }
export const mergeReplies = (fmt, reqBytes, list) => fmt === 'pskb' ? K.mergeBundles(reqBytes, list, P) : K.mergeReplies(reqBytes, list, P);
// #end
// Which cosigner a vault address belongs to: the branch it sits on. A one-key vault's old 1-of-1
// address (kaspa:p…) is its one cosigner's too.
export function cosignerOf(group, address, depth = 200) {
  for (let i = 0; i < depth; i++) for (let c = 0; c < group.total; c++) for (const ch of [0, 1]) if (group.address(c, ch, i) === address) return c;
  if (group.paysAKey) for (let i = 0; i < depth; i++) for (const ch of [0, 1]) if (group.oneOfOneAddress(0, ch, i) === address) return 0;
  return -1;
}
// #full
// What a reply pays is read from its own bytes, a KSPT's by summary and a PSKB's by bundleSummary, after
// readAny has held it to the request: never from the page's notes of what it asked (audit of 2026-12-15).
export function checkReply(fmt, reqBytes, reply) {
  const ch = readAny(fmt, reqBytes, reply), pskb = fmt === 'pskb', sm = pskb ? K.bundleSummary(reply, P) : K.summary(reply, P);
  const info = { signatures: ch.signatures, complete: ch.complete, present: ch.present, required: ch.required, fee: sm.fee,
    outputs: sm.outputs.map(o => { let a = o.address; if (!a && o.script) try { a = K.addressOfScript(o.script); } catch (_) {} return { address: a || '(script)', value: o.value }; }) };
  if (ch.complete) {
    const f = pskb ? K.finalizeBundle(reqBytes, reply, false, R, P) : K.finalizeReply(reqBytes, reply, false, R, P);
    info.fin = { id: f.id, fee: f.fee, restJson: f.restJson, raw: f };
  }
  return info;
}

// A transaction signed already, brought back with no request (Broadcast): read by itself, every
// signature verified over its own transaction; what it pays, from its own bytes. Finished when complete;
// a finish refused (a fee below what nodes relay, a dust output) is said, and nothing is broadcast.
export function readSigned(fmt, bytes) {
  const pskb = fmt === 'pskb', ch = pskb ? K.readSignedBundle(bytes, P) : K.readSignedReply(bytes, P);
  const sm = pskb ? K.bundleSummary(bytes, P) : K.summary(bytes, P);
  const info = { fmt, signatures: ch.signatures, present: ch.present, required: ch.required, complete: ch.complete, fee: sm.fee, inputs: sm.inputs, outpoints: sm.outpoints,
    outputs: sm.outputs.map(o => ({ address: o.address || '(script)', value: o.value })) };
  if (ch.complete) {
    try { const f = pskb ? K.finalizeSignedBundle(bytes, false, R, P) : K.finalizeSignedReply(bytes, false, R, P); info.fin = { id: f.id, fee: f.fee, restJson: f.restJson, raw: f }; }
    catch (e) { info.finErr = errMsg(e); }
  }
  return info;
}
// Copies of one signed transaction merged: a cosigner in two copies is held once.
export const mergeSigned = (fmt, list) => fmt === 'pskb' ? K.mergeSignedBundles(list, P) : K.mergeSignedReplies(list, P);
// #end

// Public nodes through the kaspa.stream resolvers, which list Borsh endpoints. Only a wss:// one is
// taken: the resolver is asked for TLS, and an answer naming anything else is not used.
const RESOLVERS = ['https://maxim.kaspa.stream', 'https://troy.kaspa.stream', 'https://sean.kaspa.stream'];
async function resolveNode() {
  for (const r of [...RESOLVERS].sort(() => Math.random() - 0.5)) {
    try {
      const res = await fetch(r + '/v2/kaspa/mainnet/tls/wrpc/borsh', { signal: AbortSignal.timeout(5000), cache: 'no-store' });
      if (!res.ok) continue; const d = JSON.parse(await capped(res, RESOLVER_MAX));
      if (typeof d.url === 'string' && /^wss:\/\/\S+$/i.test(d.url)) return d.url;
    } catch (_) {}
  }
  throw new Error('No public node answered');
}
// wRPC, Borsh or JSON: the SDK's Node writes every request and reads every message.
// Your own node first (when given; 'auto' tries Borsh, then JSON), a public one otherwise or when
// yours fails, isn't on mainnet, is still syncing or speaks another RPC API version.
// A dropped connection comes back by itself: 2, 4, 8 … 60 s apart.
const ENC = { borsh: 'Borsh', json: 'JSON' };
export class Node {
  constructor(onState) { this.on = onState; this.ws = null; this.codec = null; this.info = null; this.id = 0; this.wait = new Map(); this.want = null; this.retry = 0; this.rt = 0; }
  get up() { return !!this.ws && this.ws.readyState === 1; }
  get own() { return !!(this.up && this.info && this.info.own); }
  // Asked for coins: one with the UTXO index, and never a public one standing in for your own, which would get
  // the addresses you chose to keep to yours.
  get serves() { return !!(this.up && this.info && this.info.utxoIndex && (this.info.own || !(this.want && this.want.own))); }
  connect(own, enc) { this.want = { own: own || '', enc: enc || 'auto' }; this.retry = 0; return this.open(); }
  async open() {
    clearTimeout(this.rt); this.drop();
    const want = this.want; if (!want) return;
    let ownErr = '';
    if (want.own) {
      this.on({ state: 'connecting', own: true });
      for (const e of want.enc === 'auto' ? ['borsh', 'json'] : [want.enc]) {
        try { const i = await this.dial(want.own, e); if (this.want !== want) return this.drop(); return this.ready({ ...i, own: true }); }
        catch (x) { ownErr = (want.enc === 'auto' ? ENC[e] + ': ' : '') + errMsg(x) + (ownErr ? ' · ' + ownErr : ''); }
        if (this.want !== want) return;
      }
    }
    this.on({ state: 'connecting', own: false, ownErr });
    // Checked again once the resolver answers: turned off, or Lock & forget, meanwhile, nothing is dialled
    // (audit of 2026-12-16).
    try { const url = await resolveNode(); if (this.want !== want) return; const i = await this.dial(url, 'borsh'); if (this.want !== want) return this.drop(); this.ready({ ...i, own: false, ownErr }); }
    catch (e) { if (this.want !== want) return; this.on({ state: 'error', error: errMsg(e), ownErr }); this.later(); }
  }
  ready(info) { this.retry = 0; this.info = info; this.on({ state: 'on', ...info }); }
  later() { const s = Math.min(60, 2 * 2 ** this.retry++); clearTimeout(this.rt); this.rt = setTimeout(() => this.open(), s * 1000); }
  async dial(url, enc) {
    // Its own connection only: one opened meanwhile, by a switch of node, is neither asked nor closed by its
    // failing. Closing whichever was current left the page saying "on" with no connection (audit of
    // 2026-12-16).
    const ws = await this.sock(url, new K.Node(enc));
    try {
      if (this.ws !== ws) throw new Error('Node disconnected');
      const s = (await this.ask(id => this.codec.getServerInfo(id), 6000)).serverInfo;
      if (!s) throw new Error('no server info in its answer');
      if (s.rpcApiVersion !== 1) throw new Error('it speaks RPC API version ' + s.rpcApiVersion + ', not 1');
      if (s.network !== NET) throw new Error('it is on ' + s.network + ', not mainnet');
      if (!s.isSynced) throw new Error('it is still syncing');
      return { url, enc, version: s.serverVersion, synced: true, utxoIndex: s.hasUtxoIndex };
    } catch (e) {
      if (this.ws === ws) this.drop(); else ws.close();
      const m = errMsg(e);
      throw /disconnected|timed out/i.test(m) ? new Error('no ' + ENC[enc] + ' answer (' + (/timed/.test(m) ? 'timed out' : 'connection closed') + '): wrong format or port?') : e;
    }
  }
  sock(url, codec) {
    return new Promise((ok, bad) => {
      let ws; try { ws = new WebSocket(url); } catch (e) { bad(e); return; }
      // Its own list of waiting requests: an old connection closing rejected the new one's too (audit of
      // 2026-12-16).
      const wait = this.wait = new Map();
      ws.binaryType = 'arraybuffer'; this.ws = ws; this.codec = codec; this.info = null;
      const fail = m => { clearTimeout(t); if (this.ws === ws) this.ws = null; bad(new Error(m)); ws.close(); };
      const t = setTimeout(() => fail('timed out'), 8000);
      ws.onopen = () => { clearTimeout(t); ok(ws); };
      ws.onerror = () => fail('connection failed (address, certificate or CSP)');
      ws.onmessage = ev => {
        if ((typeof ev.data === 'string' ? ev.data.length : ev.data.byteLength) > NODE_MAX) { ws.close(); return; }
        let a; try { a = codec.read(ev.data); } catch (_) { return; }
        if (a.kind === 'notification' || a.id == null) return;
        const w = wait.get(a.id); if (!w) return; wait.delete(a.id);
        a.kind === 'error' ? w.bad(new Error(a.error || 'node error')) : w.ok(a);
      };
      ws.onclose = () => {
        for (const w of wait.values()) w.bad(new Error('Node disconnected')); wait.clear();
        if (this.ws !== ws) return; this.ws = null; this.info = null;
        if (this.want) { this.on({ state: 'connecting', own: !!this.want.own }); this.later(); } else this.on({ state: 'off' });
      };
    });
  }
  ask(make, ms = 15000) {
    if (!this.up) return Promise.reject(new Error('Not connected'));
    const id = ++this.id, msg = make(id), wait = this.wait;
    return new Promise((ok, bad) => {
      wait.set(id, { ok, bad }); this.ws.send(msg);
      setTimeout(() => { if (wait.delete(id)) bad(new Error('Node timed out')); }, ms);
    });
  }
// #full
  async submit(f) { return (await this.ask(id => this.codec.submitTransaction(id, f))).transactionId; }
// #end
  // An answer with no coin list is a failed read, which falls back to the REST API, never an empty wallet
  // (audit of 2026-12-15).
  async utxos(addrs) { const l = (await this.ask(id => this.codec.getUtxosByAddresses(id, addrs), 30000)).utxos; if (!Array.isArray(l)) throw new Error('no coin list in its answer'); return l; }
// #full
  async fees() { return (await this.ask(id => this.codec.getFeeEstimate(id))).feeEstimate; }
// #end
  async daaScore() { const s = (await this.ask(id => this.codec.getServerInfo(id))).serverInfo; if (!s) throw new Error('no server info in its answer'); if (!s.isSynced) throw new Error('it is syncing again'); return s.virtualDaaScore; }
  drop() { if (this.ws) { const w = this.ws; this.ws = null; this.info = null; w.close(); } }
  close() { this.want = null; clearTimeout(this.rt); this.drop(); }
}

// #full
// Node first, REST after; the node's words are kept when both refuse. The id shown is always the one
// computed here from the signed transaction (fin.id). An answer naming another id, or none, is not a
// transaction sent: a node or server saying "accepted" about something else is refused like an error.
const theirs = (id, fin) => {
  if (typeof id !== 'string' || !id) throw new Error('no transaction id in its answer');
  if (id.toLowerCase() !== String(fin.id).toLowerCase()) throw new Error('it answered with another transaction id, ' + short(id, 6) + ', not ' + short(fin.id, 6));
};
export async function broadcast(fin, rest, node) {
  let nodeErr = '';
  if (node && node.up) {
    try { theirs(await node.submit(fin.raw), fin); return { txid: fin.id, via: node.own ? 'your node' : 'a public node' }; }
    catch (e) { nodeErr = errMsg(e); }
  }
  try { const r = await rest.call('/transactions', fin.restJson, { single: true }); theirs(r && r.transactionId, fin); return { txid: fin.id, via: 'the REST API' }; }
  catch (e) { throw nodeErr ? new Error('node: ' + nodeErr + ' · REST: ' + errMsg(e)) : e; }
}
// Whether the REST API lists a transaction, by its id, as accepted: true or false. A search that fails, or
// answers with no list, throws. The answer is the one the history reads `is_accepted` from. `stop`: once
// aborted, it is not sent (audit of 2026-12-16).
export async function txAccepted(rest, id, stop) {
  const want = String(id).toLowerCase();
  const page = await rest.call('/transactions/search', { transactionIds: [want] }, { stop });
  if (stop && stop.aborted) throw cancelled();
  if (!Array.isArray(page)) throw new Error('The transaction search answered with no list');
  return page.some(t => t && typeof t.transaction_id === 'string' && t.transaction_id.toLowerCase() === want && t.is_accepted === true);
}
// #end

// Camera: the unit's own decoder first (two thresholds), jsQR after.
export function requestCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('The camera needs HTTPS (or localhost)'));
  return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
}
export async function camera(video, onCode, streamP) {
  const stream = await (streamP || requestCamera());
  video.muted = true; video.playsInline = true; video.srcObject = stream; await video.play().catch(() => {});
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  let live = true, last = 0, flip = false;
  const loop = t => {
    if (!live) return; requestAnimationFrame(loop);
    if (t - last < 70 || video.readyState < 2 || !video.videoWidth) return; last = t;
    const s = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * s), h = Math.round(video.videoHeight * s);
    cv.width = w; cv.height = h; cx.drawImage(video, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    let code; try { code = K.decodeQr(g, w, h, flip ? 3 : 8); } catch (_) {} flip = !flip;
    if (!code && globalThis.jsQR) { const r = globalThis.jsQR(d, w, h, { inversionAttempts: 'dontInvert' }); if (r && r.binaryData && r.binaryData.length) code = new Uint8Array(r.binaryData); }
    if (code) onCode(code);
  };
  requestAnimationFrame(loop);
  // The video is let go only while it still shows this stream: a later opening may have taken it.
  return () => { live = false; stream.getTracks().forEach(t => t.stop()); if (video.srcObject === stream) video.srcObject = null; };
}

// History, REST only (a node keeps no address history, and the REST API gives it one address at a
// time): each used address's transactions, newest first, a page of HPAGE at a time, merged by id.
// Shown as they arrive (2026-11-01: nothing showed until every address had answered once, near a
// minute on a wallet with eighty): first the transactions behind the wallet's coins, all in one
// request by id; then the addresses, newest first. A transaction older than the oldest one read on an
// address read but not to its end waits for Load more, so no gap shows among the addresses read; one
// on an address not read yet takes its place by date when it arrives.
export const HPAGE = 25;
export function newHistory(addrMap, used) {
  // Newest first: each branch from its highest address down, the branches in turn, since a send uses
  // the next change address and a payment in the next receive one.
  const br = new Map();
  for (const a of used) { const m = addrMap.get(a), k = (m.cosigner || 0) + ':' + m.chain; if (!br.has(k)) br.set(k, []); br.get(k).push([m.index, a]); }
  const lists = [...br.values()].map(l => l.sort((x, y) => y[0] - x[0]).map(x => x[1])), order = [];
  for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) order.push(l[i]);
  return { addrMap, cur: new Map(order.map(a => [a, { before: 0, done: false, read: false }])), txs: new Map(), bad: new Set() };
}
const histFloor = h => { let f = 0; for (const c of h.cur.values()) if (c.read && !c.done && !c.failed) f = Math.max(f, c.before); return f; };
export const histFailed = h => [...h.cur.values()].filter(c => c.failed).length;
// Entries the REST API gave that could not be read: left out, and counted.
export const histBad = h => h.bad.size;
export const histMore = h => [...h.cur.values()].some(c => !c.done);
export const histRead = h => { let read = 0; for (const c of h.cur.values()) if (c.read) read++; return { read, total: h.cur.size }; };
// An entry with no time sorts first, with the pending ones.
const tkey = t => t.time == null ? Infinity : t.time;
export const historyList = h => { const f = histFloor(h); return [...h.txs.values()].filter(t => t.time == null || t.time >= f).sort((a, b) => tkey(b) === tkey(a) ? 0 : tkey(b) > tkey(a) ? 1 : -1); };
// The transactions that made the wallet's coins, by id, up to the 1,000 the REST API takes in one search.
export async function historyFirst(rest, h, ids, stop) {
  const list = [...new Set(ids)].slice(0, 1000); if (!list.length) return;
  const page = await rest.call('/transactions/search?resolve_previous_outpoints=light', { transactionIds: list }, { pace: 500, patient: true, stop });
  if (stop && stop.aborted) return;
  for (const t of Array.isArray(page) ? page : []) take(h, t);
}
// The ids of its transactions not accepted yet, whether it holds `id` as accepted, and whether an accepted one
// spends the coin `key`, its id:index.
export const histPending = h => [...h.txs.values()].filter(t => !t.accepted).map(t => t.id);
export const histHas = (h, id) => { const t = h.txs.get(id); return !!t && t.accepted; };
export const histSpends = (h, key) => { for (const t of h.txs.values()) if (t.accepted && t.spends.includes(key)) return true; return false; };
export async function historyPage(rest, h, stop, onStep) {
  // An address that cannot be read is skipped (c.failed) so the rest still show; the next call tries it again.
  // Three in a row stop the round, the rest left for that next call: a server that keeps refusing held it for
  // hours, and a broadcast behind it (2026-12-23).
  for (const c of h.cur.values()) c.failed = false;
  const f = histFloor(h); let row = 0;
  for (const [a, c] of h.cur) {
    if (c.done || (c.before && c.before < f)) continue;
    if (row > 2) { c.failed = true; continue; }
    if (stop && stop.aborted) throw cancelled();
    try { const p = await pageOf(rest, h, a, c.before, stop); row = 0; c.read = true; c.done = p.last; c.newest = Math.max(c.newest || 0, p.newest); if (p.oldest) c.before = p.oldest; }
    catch (e) { if (stop && stop.aborted) throw e; c.failed = true; row++; }
    if (onStep) onStep();
  }
}
// A page of an address's transactions, taken into the history: whether it is the last one, and its oldest and
// newest times.
async function pageOf(rest, h, a, before, stop) {
  const page = await rest.call('/addresses/' + encodeURIComponent(a) + '/full-transactions-page?limit=' + HPAGE + '&resolve_previous_outpoints=light' + (before ? '&before=' + before : ''), undefined, { pace: 500, patient: true, stop });
  if (!Array.isArray(page)) throw new Error('not a list');
  for (const t of page) take(h, t);
  const times = page.map(t => t && t.block_time).filter(x => typeof x === 'number' && x > 0);
  return { last: page.length < HPAGE || !times.length, oldest: times.length ? Math.min(...times) : 0, newest: times.length ? Math.max(...times) : 0 };
}
// What changed since the history was read, and only that (2026-12-23: a send read every address again): the
// addresses used for the first time, and those in `again`, whose coin went without a transaction here to say
// where; the newest page of each. One that cannot be read is left failed, for Retry.
export async function historyFresh(rest, h, addrMap, used, again, stop, onStep) {
  h.addrMap = addrMap;
  const list = used.filter(a => !h.cur.has(a));
  for (const a of list) h.cur.set(a, { before: 0, done: false, read: false });
  let row = 0;
  for (const a of new Set(list.concat(again.filter(x => h.cur.has(x))))) {
    const c = h.cur.get(a);
    if (row > 2) { Object.assign(c, { before: 0, done: false, read: false, failed: true }); continue; }
    if (stop && stop.aborted) throw cancelled();
    try {
      const p = await pageOf(rest, h, a, 0, stop); row = 0; c.failed = false;
      // Read before: its place is kept, unless a whole page newer than all read of it leaves a gap down to it.
      // By the times read of this address, not by what the history holds: some of it came by id.
      const gap = !p.last && p.oldest > (c.newest || 0); c.newest = Math.max(c.newest || 0, p.newest);
      if (!c.read || gap) { c.read = true; c.done = p.last; if (p.oldest) c.before = p.oldest; }
    } catch (e) { if (stop && stop.aborted) throw e; row++; Object.assign(c, { before: 0, done: false, read: false, failed: true }); }
    if (onStep) onStep();
  }
}
// One entry of the history, read alone: one that is malformed is left out and counted (h.bad), and the rest
// of its page still read. It threw out of the whole page before (audit of 2026-12-15).
function take(h, t) {
  try { const x = readTx(t, h.addrMap); h.txs.set(x.id, x); }
  catch (_) { h.bad.add(t && typeof t.transaction_id === 'string' ? t.transaction_id : '#' + h.bad.size); }
}
// Its direction comes from whose coins it spends: one input of yours makes it Sent (or Self), even when the
// REST API gives that input no amount; its net is then unknown (null), never your outputs alone, which
// showed your change as received (audit of 2026-12-15). No block time is no time (null), shown as such,
// not as now.
const amountOf = v => { const t = String(v); if (!/^\d{1,20}$/.test(t) || BigInt(t) > 0xffffffffffffffffn) throw new Error('malformed amount'); return BigInt(t); };
function readTx(t, map) {
  if (!t || typeof t.transaction_id !== 'string' || !/^[0-9a-f]{64}$/i.test(t.transaction_id)) throw new Error('no transaction id');
  let inMine = 0n, outMine = 0n, inAll = 0n, outAll = 0n, known = true, mineKnown = true, spendsMine = false;
  const ins = (t.inputs || []).map(i => {
    const v = i.previous_outpoint_amount != null ? amountOf(i.previous_outpoint_amount) : null, a = i.previous_outpoint_address || '', m = map.get(a) || null;
    if (m) spendsMine = true;
    if (v == null) { known = false; if (m) mineKnown = false; } else { inAll += v; if (m) inMine += v; }
    return { amount: v, mine: m, addr: m ? a : '' };
  });
  const outs = (t.outputs || []).map(o => {
    const v = amountOf(o.amount), a = o.script_public_key_address || '', m = map.get(a) || null;
    outAll += v; if (m) outMine += v;
    return { amount: v, mine: m, addr: m ? a : '' };
  });
  const kind = !spendsMine ? 'in' : outs.every(o => o.mine) ? 'self' : 'out';
  const time = typeof t.block_time === 'number' && Number.isSafeInteger(t.block_time) && t.block_time > 0 ? t.block_time : null;
  const spends = (t.inputs || []).map(i => String(i.previous_outpoint_hash).toLowerCase() + ':' + i.previous_outpoint_index);
  return { id: t.transaction_id, spends, time, accepted: t.is_accepted === true, net: mineKnown ? outMine - inMine : null, fee: known && ins.length ? inAll - outAll : null, kind, ins, outs };
}
