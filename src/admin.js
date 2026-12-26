import { J, err, fail, now, rand, clean, readJson, getContent, getKey, setKey, encrypt, decrypt, totpOk, b32enc, dayStr, logEvent, isEmail, setCookie, newRef, refClosed, ownerEmails, findOrCreateUser, logConsent } from './lib.js';
import { setHireStatus, HIRE_LABELS, hireKind, hireStatus } from './hire.js';
import { rankTop, homeSet, reviewOpen, reviewInvite } from './reviews.js';
import { DEFAULTS } from './defaults.js';
import { sendMail, sendTemplate, fill, ACCOUNTS, expectedEmail, googleToken } from './mail.js';
import { putFile, deleteFile, storageInfo, storageMeter, driveId, driveMeta, streamDrivePublic } from './storage.js';
import { fulfil, money } from './shop.js';
import { upiDecide, upiExtraDone, proofOf, expireHours, UPI_DEFAULT_ID, UPI_DEFAULT_NAME } from './upi.js';
import { serveFile } from './storage.js';
import { handleAssistant } from './assistant.js';
import { normDriveLinks, libraryPreview, isBundle } from './library.js';
import { setStatus, addThread, aiDraft, sendSolution, aiSettings, AI_DEFAULTS, timeline, threadOf, norm, LABELS } from './tickets.js';

const TABLES = {
  products: ['slug', 'title', 'short', 'description', 'price', 'mrp', 'price_mode', 'disc_type', 'disc_value', 'category_id', 'image', 'gallery', 'delivery', 'file_key', 'file_name', 'file_size', 'drive_id', 'link_url', 'size_text', 'badge', 'visible', 'sort', 'video', 'tier', 'next_id', 'up_text'],
  portfolio: ['kind', 'title', 'description', 'category_id', 'subcategory_id', 'image', 'video', 'url', 'orient', 'featured', 'home', 'sort', 'visible', 'services', 'source'],
  categories: ['section', 'name', 'parent_id', 'sort', 'thumb'],
  coupons: ['code', 'type', 'value', 'min_items', 'min_total', 'starts', 'expires', 'active', 'max_uses', 'note'],
  reviews: ['product_id', 'name', 'role', 'rating', 'text', 'status', 'featured', 'source', 'photo', 'pick', 'reply']
};
const NUM = new Set(['price', 'mrp', 'disc_value', 'category_id', 'file_size', 'visible', 'sort', 'subcategory_id', 'featured', 'home', 'parent_id', 'value', 'min_items', 'min_total', 'starts', 'expires', 'active', 'max_uses', 'product_id', 'rating', 'pick', 'next_id']);
const slugify = (s) => clean(s, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';

function rowVals(table, b) {
  const cols = [], vals = [];
  for (const c of TABLES[table]) if (b[c] !== undefined) {
    let v = b[c];
    if (NUM.has(c)) v = (v === '' || v === null) ? null : Math.round(Number(v)) || 0;
    else if (typeof v === 'object' && v !== null) v = JSON.stringify(v);
    else v = clean(v, c === 'description' || c === 'text' ? 20000 : 1000);
    if (c === 'drive_id') v = normDriveLinks(b[c]);
    if (c === 'code') v = String(v).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (c === 'price_mode' && !['', 'none', 'manual', 'discount'].includes(v)) v = '';
    if (c === 'tier' && !['', 'free', 'starter', 'pro', 'ultimate'].includes(v)) v = '';
    if (c === 'next_id' && !(v > 0)) v = null;
    if (c === 'up_text') v = String(v).slice(0, 120);
    if (c === 'disc_type' && !['', 'pct', 'flat'].includes(v)) v = 'pct';
    if ((c === 'disc_value' || c === 'mrp' || c === 'price') && v !== null) v = Math.max(0, v);
    if ((c === 'image' || c === 'photo' || c === 'thumb') && /drive\.google\.com|docs\.google\.com/.test(v) && driveId(v)) v = 'https://drive.google.com/thumbnail?id=' + driveId(v) + '&sz=w2000';
    cols.push(c); vals.push(v);
  }
  return { cols, vals };
}

// product gallery: up to 8 image URLs in display order, stored as a JSON array
function normGallery(v) {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a || '[]'); } catch { a = []; } }
  if (!Array.isArray(a)) a = [];
  const out = [];
  for (const x of a) { const u = String(x || '').trim().slice(0, 1000); if (u && /^(\/|https:\/\/)/.test(u) && !out.includes(u)) out.push(u); if (out.length >= 8) break; }
  return out;
}

export async function handleAdmin(req, env, ctx, url, s) {
  const p = url.pathname, m = req.method;
  if (!s || !s.isAdmin) fail('Admin only', 403);
  if (!s.adminReady && p !== '/api/admin/whoami') fail('Enter your 2-step code first', 403);
  const origin = url.origin;
  let mm;

  if (p === '/api/admin/assistant' || p.startsWith('/api/admin/assistant/')) return handleAssistant(req, env, url, s);
  if (p === '/api/admin/whoami') return J({ ok: true, email: s.user.email, mfa_needed: !s.adminReady, totp_on: !!s.user.totp_on });

  if (p === '/api/admin/storage' && m === 'GET') return J({ ok: true, ...(await storageMeter(env, url.searchParams.get('fresh') === '1')) });

  /* ----- overview / analytics ----- */
  // Nov 1 (Prashant): visitors = real people only (hitlog flag ''), sales = paid orders since the reset point, never the owner's own purchases
  if (p === '/api/admin/overview' && m === 'GET') {
    const d30 = dayStr(now() - 29 * 864e5), today = dayStr();
    const st = await getKey(env, '_stats') || {}, owners = JSON.stringify(await ownerEmails(env)), revFrom = +st.rev_from || 0;
    const notOwner = "lower(COALESCE(email,'')) NOT IN (SELECT value FROM json_each(?9)) AND COALESCE(user_id, 0) NOT IN (SELECT id FROM users WHERE lower(email) IN (SELECT value FROM json_each(?9)))";
    const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
    const qo = (sql, a = []) => { const args = Array(9).fill(null); a.forEach((v, i) => { args[i] = v; }); args[8] = owners; return env.DB.prepare(sql).bind(...args); };
    const [pv, uv, top, rev, ordersBy, users, tix, hires, dls, revStats, recentOrders, mail, events, prodCount, uvTot, excl, legacy, fb, ownerOrders] = await env.DB.batch([
      q("SELECT day, COUNT(*) n FROM hitlog WHERE day >= ?1 AND flag = '' GROUP BY day ORDER BY day", d30),
      q("SELECT day, COUNT(DISTINCT vid) n FROM hitlog WHERE day >= ?1 AND flag = '' GROUP BY day ORDER BY day", d30),
      q("SELECT path, COUNT(*) n FROM hitlog WHERE day >= ?1 AND flag = '' GROUP BY path ORDER BY n DESC LIMIT 10", d30),
      qo(`SELECT COALESCE(SUM(total),0) total, COUNT(*) n, COALESCE(SUM(CASE WHEN paid_at >= ?2 THEN total END),0) total30, COALESCE(SUM(CASE WHEN paid_at >= ?3 THEN total END),0) today FROM orders WHERE status IN ('delivered','completed','processing','paid') AND total > 0 AND COALESCE(provider, '') != 'gift' AND COALESCE(paid_at, created) >= ?1 AND ${notOwner}`, [revFrom, now() - 30 * 864e5, new Date(today + 'T00:00:00+05:30').getTime()]),
      qo(`SELECT status, COUNT(*) n FROM orders WHERE created >= ?1 AND COALESCE(provider, '') != 'gift' AND ${notOwner} GROUP BY status`, [revFrom]),
      q('SELECT COUNT(*) n, SUM(CASE WHEN created >= ?1 THEN 1 ELSE 0 END) new7, SUM(CASE WHEN last_login >= ?2 THEN 1 ELSE 0 END) today, SUM(CASE WHEN last_login >= ?1 THEN 1 ELSE 0 END) active7 FROM users', now() - 7 * 864e5, new Date(today + 'T00:00:00+05:30').getTime()),
      q("SELECT COUNT(*) n FROM tickets WHERE status = 'pending'"),
      q("SELECT COUNT(*) n FROM hire WHERE status IN ('new','received')"),
      q('SELECT COALESCE(SUM(downloads),0) n FROM products'),
      q("SELECT COUNT(*) n, AVG(rating) avg FROM reviews WHERE status = 'visible'"),
      qo(`SELECT number, email, total, status, created FROM orders WHERE created >= ?1 AND COALESCE(provider, '') != 'gift' AND ${notOwner} ORDER BY id DESC LIMIT 8`, [revFrom]),
      q("SELECT SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) sent, SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed FROM outbox WHERE created >= ?1", now() - 864e5),
      q('SELECT at, kind, msg FROM events ORDER BY id DESC LIMIT 15'),
      q('SELECT COUNT(*) n, SUM(CASE WHEN price = 0 THEN 1 ELSE 0 END) free FROM products'),
      q("SELECT COUNT(DISTINCT vid) n, COUNT(*) pv, MIN(day) first FROM hitlog WHERE day >= ?1 AND flag = ''", d30),
      q("SELECT flag, COUNT(*) n, COUNT(DISTINCT vid) v FROM hitlog WHERE day >= ?1 AND flag != '' GROUP BY flag", d30),
      q("SELECT COALESCE((SELECT SUM(n) FROM pv WHERE day < COALESCE((SELECT MIN(day) FROM hitlog), '9999')), 0) pv, COALESCE((SELECT COUNT(*) FROM visitors WHERE day < COALESCE((SELECT MIN(day) FROM hitlog), '9999')), 0) uv, (SELECT MIN(day) FROM hitlog) since"),
      q('SELECT COUNT(*) n FROM feedback WHERE read_at IS NULL'),
      qo(`SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM orders WHERE status IN ('delivered','completed','processing','paid') AND COALESCE(provider, '') != 'gift' AND NOT (${notOwner})`)
    ]);
    const mailMain = await getKey(env, '_mail_main'), mailSup = await getKey(env, '_mail_support');
    return J({ ok: true, pv: pv.results, uv: uv.results, top: top.results, revenue: rev.results[0], orders: ordersBy.results, users: users.results[0],
      pendingTickets: tix.results[0].n, newHires: hires.results[0].n, newFeedback: fb.results[0].n, downloads: dls.results[0].n, reviews: { count: revStats.results[0].n, avg: Math.round((revStats.results[0].avg || 0) * 10) / 10 },
      recentOrders: recentOrders.results, mail24h: mail.results[0], events: events.results, products: prodCount.results[0],
      visitors: { unique: uvTot.results[0].n || 0, views: uvTot.results[0].pv || 0, since: legacy.results[0].since || today, excluded: excl.results, legacy: { pv: legacy.results[0].pv || 0, uv: legacy.results[0].uv || 0 } },
      stats: { rev_from: revFrom, owner_emails: (st.owner_emails || []), admin_emails: String(env.ADMIN_EMAILS || '').split(',').map(x => x.trim()).filter(Boolean), owner_orders: ownerOrders.results[0] },
      mail: { main: !!mailMain?.refresh_enc && mailMain.email, support: !!mailSup?.refresh_enc && mailSup.email, google: !!env.GOOGLE_CLIENT_ID },
      storage: storageInfo(env) });
  }
  // Nov 1: sidebar badges (WhatsApp-style counts)
  if (p === '/api/admin/counts' && m === 'GET') {
    const [t, h, f] = await env.DB.batch([env.DB.prepare("SELECT COUNT(*) n FROM tickets WHERE status = 'pending'"), env.DB.prepare("SELECT COUNT(*) n FROM hire WHERE status IN ('new','received')"), env.DB.prepare('SELECT COUNT(*) n FROM feedback WHERE read_at IS NULL')]);
    return J({ ok: true, tickets: t.results[0].n, hires: h.results[0].n, feedback: f.results[0].n });
  }
  // Nov 1: counting settings (sales reset point + owner emails that never count)
  if (p === '/api/admin/stats' && m === 'PUT') {
    const b = await readJson(req); const st = await getKey(env, '_stats') || {};
    if (b.rev_from !== undefined) st.rev_from = b.rev_from === 'now' ? now() : Math.max(0, Math.round(+b.rev_from || 0));
    if (b.owner_emails !== undefined) {
      const list = (Array.isArray(b.owner_emails) ? b.owner_emails : String(b.owner_emails || '').split(/[\s,;]+/)).map(e => String(e || '').trim().toLowerCase()).filter(Boolean);
      for (const e of list) if (!isEmail(e)) fail('Not a valid email: ' + e);
      st.owner_emails = [...new Set(list)].slice(0, 20);
    }
    await setKey(env, '_stats', st); await logEvent(env, 'admin', `${s.user.email} changed counting settings`);
    return J({ ok: true, stats: st });
  }
  /* ----- suggestions (read / delete only) ----- */
  if (p === '/api/admin/feedback' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, name, email, message, created, read_at FROM feedback ORDER BY id DESC LIMIT 1000').all();
    return J({ ok: true, items: results });
  }
  if ((mm = p.match(/^\/api\/admin\/feedback\/(\d+)\/read$/)) && m === 'POST') {
    await env.DB.prepare('UPDATE feedback SET read_at = COALESCE(read_at, ?2) WHERE id = ?1').bind(+mm[1], now()).run(); return J({ ok: true });
  }
  if ((mm = p.match(/^\/api\/admin\/feedback\/(\d+)$/)) && m === 'DELETE') {
    await env.DB.prepare('DELETE FROM feedback WHERE id = ?1').bind(+mm[1]).run(); return J({ ok: true });
  }

  /* ----- content ----- */
  if (p === '/api/admin/content' && m === 'GET') {
    const c = await getContent(env, { includePrivate: true });
    const a = c._alerts || {}; c._alerts = { email: a.email || '', telegram_chat_id: a.telegram_chat_id || '', telegram_set: !!a.telegram_bot_token_enc };
    const pay = c._payments || {}; c._payments = { provider: pay.provider || 'test', upi_id: pay.upi_id || '', upi_name: pay.upi_name || UPI_DEFAULT_NAME, upi_qr: pay.upi_qr || '', upi_expire_h: expireHours(pay), key_id: pay.key_id || '', secret_set: !!pay.key_secret_enc, webhook_set: !!pay.webhook_secret_enc };
    delete c._mail_main; delete c._mail_support;
    c.mail_templates = { ...DEFAULTS.mail_templates, ...(c.mail_templates || {}) };
    return J({ ok: true, content: c, defaults: Object.keys(DEFAULTS) });
  }
  if ((mm = p.match(/^\/api\/admin\/content\/([a-z_]+)$/)) && m === 'PUT') {
    const key = mm[1]; if (!(key in DEFAULTS) || key.startsWith('_')) fail('Unknown section');
    const b = await readJson(req, 500000); if (b.value === undefined) fail('Missing value');
    if (key === 'socials') {
      if (!Array.isArray(b.value) || b.value.length > 60) fail('Social list is invalid');
      const s2 = v => String(v == null ? '' : v).trim().slice(0, 300);
      b.value = b.value.map(x => {
        const url = s2(x && x.url);
        if (url && !/^(https?:\/\/|mailto:)/i.test(url)) fail(`${s2(x.name) || 'A platform'}: the link must start with https://`);
        return { name: s2(x && x.name).slice(0, 60), icon: s2(x && x.icon).replace(/[^a-z0-9-]/gi, '').slice(0, 30) || 'other', url, handle: s2(x && x.handle).slice(0, 80), show: !(x && x.show === false) };
      });
    }
    await setKey(env, key, b.value); await logEvent(env, 'admin', `${s.user.email} edited ${key}`);
    return J({ ok: true });
  }
  if ((mm = p.match(/^\/api\/admin\/content\/([a-z_]+)\/reset$/)) && m === 'POST') {
    const key = mm[1]; if (!(key in DEFAULTS) || key.startsWith('_')) fail('Unknown section');
    await env.DB.prepare('DELETE FROM kv WHERE k = ?1').bind(key).run(); return J({ ok: true });
  }
  if (p === '/api/admin/alerts' && m === 'PUT') {
    const b = await readJson(req); const a = await getKey(env, '_alerts');
    if (b.email !== undefined) { if (b.email && !isEmail(b.email)) fail('Bad email'); a.email = clean(b.email, 200); }
    if (b.telegram_chat_id !== undefined) a.telegram_chat_id = clean(b.telegram_chat_id, 40);
    if (b.telegram_bot_token) a.telegram_bot_token_enc = await encrypt(env, clean(b.telegram_bot_token, 200));
    if (b.telegram_clear) a.telegram_bot_token_enc = '';
    await setKey(env, '_alerts', a); return J({ ok: true });
  }
  if (p === '/api/admin/lib/preview' && m === 'POST') { const b = await readJson(req); return libraryPreview(env, b.links || ''); }
  if (p === '/api/admin/drive/check' && m === 'GET') {
    const id = driveId(url.searchParams.get('link') || ''); if (!id) fail('That does not look like a Google Drive file or folder link');
    const tok = await googleToken(env, 'main');
    const meta = tok ? await driveMeta(env, tok, id) : null;
    if (!meta) { const pub = await streamDrivePublic(new Request(url.origin + '/v/check', { headers: { range: 'bytes=0-1023' } }), id);
      if (pub) { try { await pub.body?.cancel(); } catch {} return J({ ok: true, id, name: 'Public Drive video', mimeType: pub.headers.get('content-type'), sharing: 'public' }); }
      if (!tok) fail('Drive file is not accessible. Set sharing to Anyone with the link, or connect jangidcuts@gmail.com in Emails.');
      const rr = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=name&supportsAllDrives=true`, { headers: { authorization: 'Bearer ' + tok } }); const tx = (await rr.text()).slice(0, 300);
      await logEvent(env, 'drive', 'check failed ' + rr.status + ' ' + tx);
      fail(rr.status === 403 && /insufficient|scope/i.test(tx) ? 'Drive access is not allowed yet: reconnect jangidcuts@gmail.com in Emails and tick the Google Drive box.' : 'Drive file not found, or jangidcuts@gmail.com cannot open it. Make sure it is in that Drive or shared with it. (' + rr.status + ')'); }
    return J({ ok: true, id, ...meta });
  }
  if (p === '/api/admin/security' && m === 'PUT') {
    const b = await readJson(req); const sec = await getKey(env, '_security');
    sec.admin_2fa = b.admin_2fa !== false;
    await setKey(env, '_security', sec); await logEvent(env, 'security', 'admin 2-step ' + (sec.admin_2fa ? 'ON' : 'OFF') + ' by ' + s.user.email);
    return J({ ok: true, admin_2fa: sec.admin_2fa });
  }
  if (p === '/api/admin/payments' && m === 'PUT') {
    const b = await readJson(req); const pay = await getKey(env, '_payments');
    if (b.provider) pay.provider = b.provider === 'razorpay' ? 'razorpay' : b.provider === 'upi' ? 'upi' : 'test';
    if (b.upi_id !== undefined) { const u = clean(b.upi_id, 80).replace(/\s+/g, ''); if (u && !/^[\w.\-]{2,64}@[A-Za-z][\w.\-]{1,40}$/.test(u)) fail('That UPI ID does not look right (example: 9351664400@ibl).'); pay.upi_id = u; }
    if (b.upi_name !== undefined) pay.upi_name = clean(b.upi_name, 60);
    if (b.upi_qr !== undefined) pay.upi_qr = clean(b.upi_qr, 500);
    if (b.upi_expire_h !== undefined) { const h = Math.round(+b.upi_expire_h); if (!(h >= 1 && h <= 720)) fail('Expiry must be between 1 and 720 hours.'); pay.upi_expire_h = h; }
    if (pay.provider === 'upi' && !pay.upi_id) fail('Add your UPI ID first, then turn on UPI payments.');
    if (b.key_id !== undefined) pay.key_id = clean(b.key_id, 80);
    if (b.key_secret) pay.key_secret_enc = await encrypt(env, clean(b.key_secret, 200));
    if (b.webhook_secret) pay.webhook_secret_enc = await encrypt(env, clean(b.webhook_secret, 200));
    await setKey(env, '_payments', pay); await logEvent(env, 'admin', `${s.user.email} changed payment settings`);
    return J({ ok: true });
  }

  /* ----- generic CRUD ----- */
  /* Reviews v2: Admin -> Reviews lists every review with where it shows (top 4 on home / in the pack window) */
  if (p === '/api/admin/reviews' && m === 'GET') {
    const { results } = await env.DB.prepare("SELECT r.*, p.title product_title, h.number hire_number, h.kind hire_kind FROM reviews r LEFT JOIN products p ON p.id = r.product_id LEFT JOIN hire h ON h.id = r.hire_id ORDER BY COALESCE(r.updated, r.created) DESC, r.id DESC LIMIT 2000").all();
    const top = new Set(), hs = homeSet(results), byProd = {};
    rankTop(hs.list).forEach(r => top.add(r.id));
    for (const r of results) if (r.product_id) (byProd[r.product_id] = byProd[r.product_id] || []).push(r);
    for (const k in byProd) rankTop(byProd[k]).forEach(r => top.add(r.id));
    return J({ ok: true, homeReal: hs.real, items: results.map(r => ({ ...r, top: top.has(r.id), onHome: !r.product_id && r.status === 'visible' && (r.source === 'demo' ? !hs.real : true) })) });
  }
  if ((mm = p.match(/^\/api\/admin\/reviews\/(\d+)$/)) && m === 'PUT') {
    const b = await readJson(req, 300000);
    if (b.reply !== undefined) { const t = clean(b.reply, 1000); await env.DB.prepare('UPDATE reviews SET reply = ?1, reply_at = ?2 WHERE id = ?3').bind(t || null, t ? now() : null, +mm[1]).run(); delete b.reply; }
    if (b.pick !== undefined) b.pick = +b.pick === 1 ? 1 : +b.pick === -1 ? -1 : 0;
    if (b.status !== undefined && !['visible', 'hidden'].includes(b.status)) fail('Bad status');
    const { cols, vals } = rowVals('reviews', b);
    if (cols.length) await env.DB.prepare(`UPDATE reviews SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).bind(...vals, +mm[1]).run();
    return J({ ok: true });
  }
  if ((mm = p.match(/^\/api\/admin\/(products|portfolio|categories|coupons|reviews)(?:\/(\d+))?$/))) {
    const table = mm[1], id = mm[2] ? +mm[2] : null;
    if (m === 'GET' && !id) {
      const order = table === 'reviews' || table === 'coupons' ? 'id DESC' : table === 'products' ? 'sort, id DESC' : 'sort, id'; // products: same order as the store (public.js siteData)
      const { results } = await env.DB.prepare(`SELECT * FROM ${table} ORDER BY ${order} LIMIT 2000`).all();
      return J({ ok: true, items: results });
    }
    if (m === 'POST' && !id) {
      const b = await readJson(req, 300000);
      if (table === 'products') b.gallery = normGallery(b.gallery);
      if (table === 'products') { if (!clean(b.title)) fail('Title is required'); b.slug = slugify(b.slug || b.title) + '-' + rand(2); b.price = Math.max(0, +b.price || 0); b.visible = +b.visible === 1 ? 1 : 0; }
      if (table === 'coupons' && !b.code) fail('Code is required');
      if (table === 'categories' && (!b.name || !b.section)) fail('Name and section are required');
      if (table === 'reviews') { b.source = 'admin'; if (!b.rating) b.rating = 5; }
      const { cols, vals } = rowVals(table, b);
      if (table === 'products' || table === 'portfolio' || table === 'coupons' || table === 'reviews') { cols.push('created'); vals.push(now()); }
      if (table === 'products') { cols.push('updated'); vals.push(now()); }
      const r = await env.DB.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) RETURNING id`).bind(...vals).first();
      return J({ ok: true, id: r.id });
    }
    if (m === 'PUT' && id) {
      const b = await readJson(req, 300000);
      if (table === 'products' && b.slug !== undefined) b.slug = slugify(b.slug);
      if (table === 'products' && b.gallery !== undefined) b.gallery = normGallery(b.gallery);
      const { cols, vals } = rowVals(table, b); if (!cols.length) fail('Nothing to change');
      if (table === 'products') { cols.push('updated'); vals.push(now()); }
      await env.DB.prepare(`UPDATE ${table} SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).bind(...vals, id).run();
      return J({ ok: true });
    }
    if (m === 'DELETE' && id) {
      if (table === 'categories') await env.DB.prepare('UPDATE categories SET parent_id = NULL WHERE parent_id = ?1').bind(id).run();
      await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?1`).bind(id).run();
      if (table === 'products') { try { await env.DB.batch([env.DB.prepare('DELETE FROM cart WHERE product_id = ?1').bind(id), env.DB.prepare('DELETE FROM wishlist WHERE product_id = ?1').bind(id)]); } catch { } }
      return J({ ok: true });
    }
  }
  if (p === '/api/admin/reorder' && m === 'POST') {
    const b = await readJson(req); const table = b.table; if (!['products', 'portfolio', 'categories'].includes(table)) fail('Bad table');
    const ids = (b.ids || []).map(Number).slice(0, 2000);
    await env.DB.batch(ids.map((id, i) => env.DB.prepare(`UPDATE ${table} SET sort = ?1 WHERE id = ?2`).bind(i, id)));
    return J({ ok: true });
  }

  /* ----- media ----- */
  if (p === '/api/admin/upload' && m === 'POST') {
    const size = +(req.headers.get('content-length') || 0);
    const folder = ['media', 'portfolio', 'products', 'private', 'hero', 'services'].includes(url.searchParams.get('folder')) ? url.searchParams.get('folder') : 'media';
    const f = await putFile(env, { body: req.body, type: req.headers.get('content-type'), name: url.searchParams.get('name') || 'file', folder, size });
    return J({ ok: true, ...f });
  }
  /* ----- resume PDF (public at /resume + /resume.pdf; one current file, replaced on upload) ----- */
  if (p === '/api/admin/resume' && m === 'GET') { const r = await getKey(env, '_resume'); return J({ ok: true, resume: r && r.key ? { name: r.name, size: r.size, updated: r.updated, url: '/resume.pdf?v=' + r.updated } : null }); }
  if (p === '/api/admin/resume' && m === 'POST') {
    const len = +(req.headers.get('content-length') || 0);
    if (len > 10 * 1024 * 1024) fail('This PDF is bigger than 10 MB. Please upload a smaller file.', 413);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength) fail('Empty file.');
    if (buf.byteLength > 10 * 1024 * 1024) fail('This PDF is bigger than 10 MB. Please upload a smaller file.', 413);
    const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(1024, buf.byteLength)));
    if (head.indexOf('%PDF-') === -1) fail('Only PDF files can be uploaded as the resume.');
    let name = clean(url.searchParams.get('name') || 'Prashant_Jangid_Resume.pdf', 120).replace(/[^\w.\- ]+/g, '_');
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    const prev = await getKey(env, '_resume');
    const f = await putFile(env, { body: buf, type: 'application/pdf', name, folder: 'resume', size: buf.byteLength });
    const rec = { key: f.key, name, size: buf.byteLength, updated: now() };
    await setKey(env, '_resume', rec);
    if (prev && prev.key && prev.key !== f.key) { try { await deleteFile(env, prev.key); } catch { } }
    await logEvent(env, 'admin', 'resume PDF replaced by ' + s.user.email + ' (' + name + ', ' + buf.byteLength + ' bytes)');
    return J({ ok: true, resume: { name, size: rec.size, updated: rec.updated, url: '/resume.pdf?v=' + rec.updated } });
  }
  if (p === '/api/admin/media' && m === 'GET') {
    const { results } = await env.DB.prepare("SELECT * FROM media WHERE folder NOT IN ('avatars', 'resume') ORDER BY created DESC LIMIT 500").all();
    const tot = await env.DB.prepare('SELECT COALESCE(SUM(size),0) n FROM media').first();
    return J({ ok: true, items: results, used: tot.n, storage: storageInfo(env) });
  }
  if (p === '/api/admin/media' && m === 'DELETE') { const b = await readJson(req); await deleteFile(env, clean(b.key, 300)); return J({ ok: true }); }

  /* ----- Nov 3 (Prashant 2:26 PM): Gift access — give any email a paid pack for free, exactly like a purchase.
     A gift is an orders row (number JC-GIFT-xxxxx, provider 'gift', total 0, status 'delivered') + the usual owned row,
     so the person signs in with the normal email-code flow and finds the pack in My Downloads / the library.
     Gifts never count as sales (total 0, provider 'gift' is left out of every stat). Revoke = owned row removed, order cancelled. */
  if (p === '/api/admin/gifts' && m === 'GET') {
    const [g, pr] = await env.DB.batch([
      env.DB.prepare("SELECT o.id, o.number, o.email, o.items, o.status, o.created, o.note, o.meta, o.user_id, (SELECT COUNT(*) FROM owned w WHERE w.order_id = o.id) has_access, (SELECT MAX(w.downloads) FROM owned w WHERE w.order_id = o.id) downloads, (SELECT MAX(w.last_dl) FROM owned w WHERE w.order_id = o.id) last_dl, (SELECT u.last_login FROM users u WHERE u.id = o.user_id) last_login FROM orders o WHERE o.provider = 'gift' ORDER BY o.id DESC LIMIT 500"),
      env.DB.prepare('SELECT id, title, price, visible, tier, image, delivery FROM products WHERE COALESCE(price, 0) > 0 ORDER BY sort, id DESC')
    ]);
    return J({ ok: true, items: g.results.map(o => { let meta = {}; try { meta = JSON.parse(o.meta || '{}') || {}; } catch { } let items = []; try { items = JSON.parse(o.items || '[]'); } catch { } return { ...o, meta, items }; }), products: pr.results });
  }
  if (p === '/api/admin/gifts' && m === 'POST') {
    const b = await readJson(req);
    const email = clean(b.email, 200).toLowerCase().trim(); const pid = +b.product_id; const note = clean(b.note, 500);
    if (!isEmail(email)) fail('Please enter a valid email');
    const prod = await env.DB.prepare('SELECT * FROM products WHERE id = ?1').bind(pid).first();
    if (!prod) fail('Pick a pack', 400);
    if (!(prod.price > 0)) fail('This pack is already free for everyone. Pick a paid pack.');
    const user = await findOrCreateUser(env, email, '');
    if (user.disabled) fail('This account is blocked. Unblock it in Users first.');
    const has = await env.DB.prepare('SELECT w.order_id, o.number, o.provider FROM owned w LEFT JOIN orders o ON o.id = w.order_id WHERE w.user_id = ?1 AND w.product_id = ?2').bind(user.id, pid).first();
    if (has) fail(email + ' already has ' + prod.title + (has.number ? ' (' + has.number + (has.provider === 'gift' ? ', a gift' : '') + ')' : '') + '.');
    const number = await newRef(env, 'GIFT'); const t = now();
    const items = [{ id: prod.id, title: prod.title, price: 0, was: prod.price, image: prod.image, delivery: prod.delivery, slug: prod.slug, gift: true }];
    const meta = { gift: true, by: s.user.email, value: prod.price, product_id: prod.id, mail: b.send_mail === false ? 'off' : 'pending' };
    const ins = await env.DB.prepare("INSERT INTO orders (number, user_id, email, items, subtotal, discount, total, coupon, status, provider, provider_order, payment_id, events, created, paid_at, delivered_at, note, meta) VALUES (?1, ?2, ?3, ?4, 0, 0, 0, NULL, 'delivered', 'gift', '', 'GIFT', ?5, ?6, ?6, ?6, ?7, ?8) RETURNING id")
      .bind(number, user.id, email, JSON.stringify(items), JSON.stringify([{ s: 'Order confirmed', at: t }, { s: 'Delivered', at: t, by: 'admin' }]), t, note, JSON.stringify(meta)).first();
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO owned (user_id, product_id, order_id, created) VALUES (?1, ?2, ?3, ?4)').bind(user.id, pid, ins.id, t),
      env.DB.prepare('DELETE FROM cart WHERE user_id = ?1 AND product_id = ?2').bind(user.id, pid)
    ]);
    const link = origin + (isBundle(prod) ? '/library?p=' + prod.id : '/orders');
    const name = (!user._new && user.name && user.name !== email.split('@')[0]) ? user.name : 'there';
    const access = `Hi! I've given you free access to ${prod.title} on Jangid Cuts.\n\n1. Open ${link}\n2. Sign in with ${email} (choose "Email code", you'll get a 6-digit code)\n3. Your pack is in My Downloads.`;
    let mailed = null, mailErr = '';
    if (b.send_mail !== false) {
      const r = await sendTemplate(env, 'gift_access', email, { name, product: prod.title, link, email, number, note: note && b.note_in_mail ? '\n\nNote from Prashant: ' + note : '' }, { ref: number });
      mailed = !!r.ok; mailErr = r.ok ? '' : (r.error || 'failed');
      meta.mail = r.ok ? 'sent' : 'failed';
      await env.DB.prepare('UPDATE orders SET meta = ?1 WHERE id = ?2').bind(JSON.stringify(meta), ins.id).run();
    }
    await logEvent(env, 'admin', `${s.user.email} gifted ${prod.title} to ${email} (${number})`);
    return J({ ok: true, id: ins.id, number, email, product: prod.title, new_account: !!user._new, mailed, mail_error: mailErr, link, access });
  }
  if ((mm = p.match(/^\/api\/admin\/gifts\/(\d+)$/)) && m === 'POST') {
    const b = await readJson(req);
    const o = await env.DB.prepare("SELECT * FROM orders WHERE id = ?1 AND provider = 'gift'").bind(+mm[1]).first(); if (!o) fail('Gift not found', 404);
    if (b.action === 'revoke') {
      const ev = JSON.parse(o.events || '[]'); ev.push({ s: 'cancelled', at: now(), by: 'admin', gift: 'revoked' });
      await env.DB.batch([
        env.DB.prepare('DELETE FROM owned WHERE order_id = ?1').bind(o.id),
        env.DB.prepare("UPDATE orders SET status = 'cancelled', events = ?1 WHERE id = ?2").bind(JSON.stringify(ev), o.id)
      ]);
      try { await refClosed(env, o.number, true); } catch { }
      await logEvent(env, 'admin', `${s.user.email} revoked gift ${o.number} (${o.email})`);
      return J({ ok: true });
    }
    if (b.action === 'resend') {
      if (o.status === 'cancelled') fail('This gift was revoked');
      let items = []; try { items = JSON.parse(o.items || '[]'); } catch { }
      const prod = items[0] && await env.DB.prepare('SELECT * FROM products WHERE id = ?1').bind(items[0].id).first(); if (!prod) fail('The pack no longer exists');
      const link = origin + (isBundle(prod) ? '/library?p=' + prod.id : '/orders');
      const r = await sendTemplate(env, 'gift_access', o.email, { name: 'there', product: prod.title, link, email: o.email, number: o.number, note: '' }, { ref: o.number });
      let meta = {}; try { meta = JSON.parse(o.meta || '{}') || {}; } catch { } meta.mail = r.ok ? 'sent' : 'failed';
      await env.DB.prepare('UPDATE orders SET meta = ?1 WHERE id = ?2').bind(JSON.stringify(meta), o.id).run();
      if (!r.ok) fail('Email could not be sent: ' + (r.error || 'failed'), 502);
      return J({ ok: true });
    }
    if (b.action === 'note') { await env.DB.prepare('UPDATE orders SET note = ?1 WHERE id = ?2').bind(clean(b.note, 500), o.id).run(); return J({ ok: true }); }
    fail('Unknown action');
  }

  /* ----- orders ----- */
  if (p === '/api/admin/upi-proof' && m === 'GET') { // Nov 1: buyer's payment screenshot (private)
    const key = clean(url.searchParams.get('key'), 300); if (!key.startsWith('private/upiproof/') || key.includes('..')) fail('Not found', 404);
    const res = await serveFile(req, env, key, { cache: false }); res.headers.set('cache-control', 'private, no-store'); return res;
  }
  if (p === '/api/admin/orders' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 1000').all();
    const pay = await getKey(env, '_payments'); const h = expireHours(pay);
    // Nov 1: UPI safety flags for Admin -> UPI payments (duplicate UTR, possible double order, extra payment reported)
    const utrCount = {}; for (const o of results) if (o.provider === 'upi' && o.payment_id && /^\d{12}$/.test(o.payment_id)) utrCount[o.payment_id] = (utrCount[o.payment_id] || 0) + 1;
    const live = results.filter(o => o.provider === 'upi' && ['verifying', 'paid', 'processing', 'delivered', 'completed'].includes(o.status));
    return J({ ok: true, upiExpireH: h, items: results.map(o => { const x = { ...o, items: JSON.parse(o.items || '[]'), events: JSON.parse(o.events || '[]') };
      if (o.provider === 'upi') { const pr = proofOf(o); x.proof = pr; x.expiresAt = o.created + h * 3600e3; const w = [];
        if (o.payment_id && utrCount[o.payment_id] > 1) w.push('Same UTR is on another order');
        if (pr.extraOpen) w.push('Buyer reported an EXTRA payment (' + (pr.extra || []).map(e => e.utr || 'screenshot').join(', ') + ') — refund if it arrived');
        const twin = live.find(y => y.id !== o.id && y.user_id === o.user_id && y.total === o.total && y.items === o.items && Math.abs(y.created - o.created) < 3 * 864e5);
        if (twin && ['verifying', 'created', 'expired'].includes(o.status)) w.push('Same buyer already has ' + twin.number + ' (' + twin.status + ') for the same items — possible double payment');
        x.warn = w; }
      return x; }) });
  }
  if ((mm = p.match(/^\/api\/admin\/orders\/(\d+)$/)) && m === 'POST') {
    const b = await readJson(req); const o = await env.DB.prepare('SELECT * FROM orders WHERE id = ?1').bind(+mm[1]).first(); if (!o) fail('Not found', 404);
    if (b.action === 'upi_confirm' || b.action === 'upi_reject') { await logEvent(env, 'admin', `${s.user.email} ${b.action === 'upi_confirm' ? 'confirmed' : 'rejected'} UPI payment ${o.number}`); return J({ ok: true, ...(await upiDecide(env, o, b.action, origin, b.reason)) }); }
    if (b.action === 'upi_extra_done') { await logEvent(env, 'admin', `${s.user.email} marked extra payment handled on ${o.number}`); return J({ ok: true, ...(await upiExtraDone(env, o, b.note)) }); }
    if (b.action === 'mark_paid') { await fulfil(env, o.id, { paymentId: 'MANUAL', origin }); return J({ ok: true }); }
    if (b.action === 'refund' || b.action === 'cancel') {
      const refundRef = b.action === 'refund' ? await newRef(env, 'REF') : null;
      const ev = JSON.parse(o.events || '[]'); ev.push(refundRef ? { s: 'Refunded', at: now(), ref: refundRef } : { s: 'Cancelled', at: now() });
      await env.DB.prepare('UPDATE orders SET status = ?1, events = ?2 WHERE id = ?3').bind(b.action === 'refund' ? 'refunded' : 'cancelled', JSON.stringify(ev), o.id).run();
      if (b.action === 'refund' && o.user_id) await env.DB.prepare('DELETE FROM owned WHERE order_id = ?1').bind(o.id).run();
      await sendTemplate(env, 'order_status', o.email, { name: 'there', number: o.number, status: b.action === 'refund' ? 'Refunded' : 'Cancelled', refund: refundRef ? '\nRefund reference: ' + refundRef : '', link: origin + '/orders' }, { ref: refundRef || o.number });
      if (refundRef) await env.DB.prepare('UPDATE orders SET note = trim(COALESCE(note, \'\') || ?1) WHERE id = ?2').bind(' Refund ' + refundRef, o.id).run();
      return J({ ok: true, refund: refundRef });
    }
    if (b.action === 'note') { await env.DB.prepare('UPDATE orders SET note = ?1 WHERE id = ?2').bind(clean(b.note, 1000), o.id).run(); return J({ ok: true }); }
    if (b.action === 'status') { // manual override from Admin -> Orders (normally automatic)
      const OS = { verifying: 'Payment processing', created: 'Awaiting payment', expired: 'Expired (not paid)', paid: 'Payment received', processing: 'Processing', delivered: 'Download ready', completed: 'Completed', failed: 'Payment failed', refunded: 'Refunded', cancelled: 'Cancelled' };
      const st = String(b.status || ''); if (!OS[st]) fail('Unknown status');
      if (st === 'delivered' && !o.delivered_at && o.status !== 'delivered') { await fulfil(env, o.id, { paymentId: o.payment_id || 'MANUAL', origin }); }
      const cur = await env.DB.prepare('SELECT * FROM orders WHERE id = ?1').bind(o.id).first();
      const ev = JSON.parse(cur.events || '[]'); ev.push({ s: st, at: now(), by: 'admin' });
      await env.DB.prepare('UPDATE orders SET status = ?1, events = ?2, paid_at = CASE WHEN ?1 IN (\'paid\',\'processing\',\'delivered\',\'completed\') THEN COALESCE(paid_at, ?3) ELSE paid_at END WHERE id = ?4').bind(st, JSON.stringify(ev.slice(-60)), now(), o.id).run();
      if (['refunded', 'cancelled', 'failed'].includes(st)) await refClosed(env, o.number, true); else await refClosed(env, o.number, false);
      let mailed = null;
      if (b.notify !== false && st !== cur.status) { const r = await sendTemplate(env, 'order_status', o.email, { name: 'there', number: o.number, status: OS[st], refund: '', link: origin + '/orders' }, { ref: o.number }); mailed = r.ok; }
      return J({ ok: true, status: st, mailed });
    }
    fail('Unknown action');
  }

  /* ----- users ----- */
  if (p === '/api/admin/users' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT u.id, u.email, u.name, u.role, u.disabled, u.created, u.last_login, u.email_notif, (u.pass_hash IS NOT NULL) has_pw, (u.google_sub IS NOT NULL) google, (SELECT COUNT(*) FROM owned o WHERE o.user_id = u.id) owned FROM users u ORDER BY u.id DESC LIMIT 2000').all();
    return J({ ok: true, items: results });
  }
  if ((mm = p.match(/^\/api\/admin\/users\/(\d+)$/)) && m === 'POST') {
    const b = await readJson(req); const id = +mm[1]; if (id === s.user.id) fail('You cannot change your own account here');
    if (b.action === 'disable' || b.action === 'enable') { await env.DB.prepare('UPDATE users SET disabled = ?1 WHERE id = ?2').bind(b.action === 'disable' ? 1 : 0, id).run(); if (b.action === 'disable') await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(id).run(); }
    else if (b.action === 'grant') { const pid = +b.product_id; await env.DB.prepare('INSERT OR IGNORE INTO owned (user_id, product_id, created) VALUES (?1, ?2, ?3)').bind(id, pid, now()).run(); }
    else fail('Unknown action');
    return J({ ok: true });
  }

  /* ----- client desk: hire + tickets ----- */
  if (p === '/api/admin/hire' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT h.*, r.id rv_id, r.rating rv_rating, r.text rv_text, r.status rv_status FROM hire h LEFT JOIN reviews r ON r.id = (SELECT MAX(id) FROM reviews WHERE hire_id = h.id) ORDER BY h.id DESC LIMIT 1000').all();
    return J({ ok: true, items: results.map(h => { const { review_token, rv_id, rv_rating, rv_text, rv_status, ...x } = h; return { ...x, data: JSON.parse(h.data || '{}'), review: { open: reviewOpen(h), sent_at: h.review_sent_at || null, id: rv_id || null, rating: rv_rating || 0, text: rv_text || '', status: rv_status || '' } }; }) });
  }
  if ((mm = p.match(/^\/api\/admin\/hire\/(\d+)$/)) && m === 'POST') {
    const b = await readJson(req, 30000); const h = await env.DB.prepare('SELECT * FROM hire WHERE id = ?1').bind(+mm[1]).first(); if (!h) fail('Not found', 404);
    if (b.action === 'approve') {
      const r = await sendTemplate(env, 'hire_approved', h.email, { name: h.name, number: h.number }, { ref: h.number });
      await setHireStatus(env, h, 'approved', b.kind);
      return J({ ok: true, mailed: r.ok, mailError: r.error || null });
    }
    if (b.action === 'reject' || b.action === 'done' || b.action === 'new') { b.action = 'status'; b.status = { new: 'received', done: hireKind(h) === 'ongoing' ? 'ended' : 'completed', reject: 'declined' }[b.action]; }
    if (b.action === 'status' || b.action === 'kind') { // Admin -> Hire requests -> request -> "Project status"
      let r; try { r = await setHireStatus(env, h, b.action === 'kind' ? hireStatus(h) : String(b.status || ''), b.kind); } catch (e) { fail(e.message); }
      let mailed = null, reviewMailed = null;
      const toActive = b.action === 'status' && r.kind === 'ongoing' && r.status === 'active';
      if (toActive && b.review) { // "Also send review option" ticked: ONE email = ongoing status + any problem tell us + rate us now link; Rate us opens in the tracker
        const rv = await reviewInvite(env, h, new URL(req.url).origin, 'hire_ongoing_review'); mailed = rv.ok; reviewMailed = rv.ok;
        return J({ ok: true, ...r, mailed, reviewMailed, mailError: rv.error || null });
      }
      if (toActive && b.notify && r.status !== hireStatus(h)) { // not ticked: only the ongoing status email, no rating
        const m2 = await sendTemplate(env, 'hire_ongoing', h.email, { name: String(h.name || '').trim().split(/\s+/)[0] || 'there', number: h.number, status: r.label }, { ref: h.number });
        return J({ ok: true, ...r, mailed: m2.ok, reviewMailed: null, mailError: m2.error || null });
      }
      /* one-time project reaches Completed -> ONE email only (Prashant Oct 28 8:21 AM): status Completed + number/track link + "Rate us now" button; Rate us opens in the tracker */
      if (r.kind === 'once' && r.status === 'completed' && hireStatus(h) !== 'completed' && !h.review_sent_at) {
        const rv = await reviewInvite(env, h, new URL(req.url).origin, 'hire_review', r.label);
        return J({ ok: true, ...r, mailed: rv.ok, reviewMailed: rv.ok, merged: true, mailError: rv.error || null });
      }
      if (b.action === 'status' && b.notify && r.status !== hireStatus(h)) {
        const m2 = await sendTemplate(env, 'hire_status', h.email, { name: h.name || 'there', number: h.number, status: r.label }, { ref: h.number }); mailed = m2.ok;
      }
      return J({ ok: true, ...r, mailed, reviewMailed });
    }
    if (b.action === 'review_invite') { // Admin -> Client Desk -> hire request -> "Send review option"
      const rv = await reviewInvite(env, h, new URL(req.url).origin, hireKind(h) === 'ongoing' ? 'hire_review_followup' : 'hire_review');
      return J({ ok: true, mailed: rv.ok, mailError: rv.error });
    }
    if (b.action === 'note') { await env.DB.prepare('UPDATE hire SET note = ?1 WHERE id = ?2').bind(clean(b.note, 2000), h.id).run(); return J({ ok: true }); }
    if (b.action === 'email') { const r = await sendMail(env, { account: 'main', to: h.email, subject: clean(b.subject, 200) || 'Re: your project ' + h.number, body: clean(b.body, 10000), kind: 'hire_reply', ref: h.number }); return J({ ok: r.ok, error: r.error }); }
    if (b.action === 'delete') { await env.DB.prepare('DELETE FROM hire WHERE id = ?1').bind(h.id).run(); return J({ ok: true }); }
    fail('Unknown action');
  }
  if (p === '/api/admin/tickets' && m === 'GET') { const { results } = await env.DB.prepare("SELECT * FROM tickets ORDER BY (status IN ('pending','received','read','processing')) DESC, id DESC LIMIT 1000").all(); return J({ ok: true, items: results.map(t => ({ ...t, status: norm(t.status) })) }); }
  if (p === '/api/admin/ai' && m === 'GET') { const c = await aiSettings(env); return J({ ok: true, settings: { instructions: c.instructions, enabled: c.enabled !== false }, available: !!env.AI }); }
  if (p === '/api/admin/ai' && m === 'POST') { const b = await readJson(req, 20000); const cur = (await getKey(env, '_ai_support')) || {}; await setKey(env, '_ai_support', { ...cur, instructions: clean(b.instructions, 4000), enabled: b.enabled !== false }); return J({ ok: true }); }
  if ((mm = p.match(/^\/api\/admin\/tickets\/(\d+)$/)) && m === 'GET') {
    let t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1').bind(+mm[1]).first(); if (!t) fail('Not found', 404);
    let autoRead = null;
    if (norm(t.status) === 'received') { autoRead = await setStatus(env, t, 'read', { origin: url.origin, by: 'auto' }); t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1').bind(t.id).first(); }
    return J({ ok: true, ticket: { ...t, status: norm(t.status), steps: timeline(t), thread: threadOf(t) }, autoRead });
  }
  if ((mm = p.match(/^\/api\/admin\/tickets\/(\d+)$/)) && m === 'POST') {
    const b = await readJson(req, 30000); const t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1').bind(+mm[1]).first(); if (!t) fail('Not found', 404);
    if (b.action === 'status') {
      const st = String(b.status || ''); if (!LABELS[st] || st === 'solved') fail(st === 'solved' ? 'Send a solution to mark it Solution delivered' : 'Unknown status');
      const r = await setStatus(env, t, st, { origin: url.origin, mail: b.mail !== false });
      return J({ ok: true, ...r });
    }
    if (b.action === 'solve') {
      const solution = clean(b.solution, 10000); if (!solution) fail('Write the solution first');
      try { await sendSolution(env, t, solution, { origin: url.origin, by: 'admin' }); return J({ ok: true, mailed: true }); }
      catch (e) { return J({ ok: false, mailed: false, mailError: e.message, error: e.message }); }
    }
    if (b.action === 'ai_draft') {
      try { const d = await aiDraft(env, t); return J({ ok: true, text: d.text, model: d.model }); }
      catch (e) { return J({ ok: false, error: e.message }); }
    }
    if (b.action === 'ai_send') {
      let text = clean(b.text, 10000), model = 'edited';
      try {
        if (!text) { const d = await aiDraft(env, t); text = d.text; model = d.model; }
        await sendSolution(env, t, text, { origin: url.origin, by: 'ai', model });
        return J({ ok: true, mailed: true, text });
      } catch (e) { return J({ ok: false, error: e.message }); }
    }
    if (b.action === 'reopen') { const r = await setStatus(env, t, 'processing', { origin: url.origin, mail: false }); await addThread(env, t, { by: 'admin', kind: 'reopened' }); return J({ ok: true, ...r }); }
    if (b.action === 'delete') { await env.DB.prepare('DELETE FROM tickets WHERE id = ?1').bind(t.id).run(); return J({ ok: true }); }
    fail('Unknown action');
  }

  /* ----- mail ----- */
  if (p === '/api/admin/mail' && m === 'GET') {
    const accts = {};
    for (const k of Object.keys(ACCOUNTS)) { const a = await getKey(env, ACCOUNTS[k].key) || {}; accts[k] = { expected: expectedEmail(env, k), email: a.email || '', connected: !!a.refresh_enc, connected_at: a.connected_at || null, last_error: a.last_error || null }; }
    const { results } = await env.DB.prepare('SELECT id, account, to_addr, subject, kind, status, error, created, sent_at FROM outbox ORDER BY id DESC LIMIT 100').all();
    return J({ ok: true, accounts: accts, outbox: results, google: !!env.GOOGLE_CLIENT_ID });
  }
  if (p === '/api/admin/mail/test' && m === 'POST') {
    const b = await readJson(req); const account = b.account === 'support' ? 'support' : 'main';
    const r = await sendMail(env, { account, to: clean(b.to, 200) || s.user.email, subject: 'Test email from your Jangid Cuts website', body: 'This is a test email from your website (' + account + ' account). If you can read this, site emails are working.', kind: 'test' });
    return J(r);
  }
  if (p === '/api/admin/mail/disconnect' && m === 'POST') { const b = await readJson(req); const k = b.account === 'support' ? 'support' : 'main'; await env.DB.prepare('DELETE FROM kv WHERE k = ?1').bind(ACCOUNTS[k].key).run(); if (env.CACHE) await env.CACHE.delete('gtok:' + k); return J({ ok: true }); }
  if (p === '/api/admin/mail/send' && m === 'POST') {
    const b = await readJson(req, 30000); if (!isEmail(b.to)) fail('Bad email');
    return J(await sendMail(env, { account: b.account === 'support' ? 'support' : 'main', to: b.to, subject: clean(b.subject, 200), body: clean(b.body, 10000), kind: 'manual' }));
  }
  if (p === '/api/admin/broadcast' && m === 'POST') {
    const b = await readJson(req, 30000); if (!b.subject || !b.body) fail('Subject and message are required');
    const { results } = await env.DB.prepare('SELECT email, name FROM users WHERE email_notif = 1 AND disabled = 0 LIMIT 400').all();
    if (b.dry) return J({ ok: true, count: results.length });
    let sent = 0; for (const u of results) { const r = await sendMail(env, { to: u.email, subject: clean(b.subject, 200), body: fill(clean(b.body, 10000), { name: u.name || 'there' }) + '\n\n—\nYou get this because email notifications are on in your Jangid Cuts settings. Turn them off any time in Settings.', kind: 'broadcast' }); if (r.ok) sent++; }
    return J({ ok: true, sent, total: results.length });
  }

  /* ----- security ----- */
  if (p === '/api/admin/totp/setup' && m === 'POST') {
    const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
    await env.DB.prepare('UPDATE users SET totp_pending = ?1 WHERE id = ?2').bind(secret, s.user.id).run();
    return J({ ok: true, secret, uri: `otpauth://totp/Jangid%20Cuts:${encodeURIComponent(s.user.email)}?secret=${secret}&issuer=Jangid%20Cuts` });
  }
  if (p === '/api/admin/totp/enable' && m === 'POST') {
    const b = await readJson(req); const u = await env.DB.prepare('SELECT totp_pending FROM users WHERE id = ?1').bind(s.user.id).first();
    if (!u?.totp_pending || !(await totpOk(u.totp_pending, b.code))) fail('Wrong code. Check the time on your phone and try again.');
    await env.DB.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_on = 1 WHERE id = ?1').bind(s.user.id).run();
    await env.DB.prepare('UPDATE sessions SET mfa = 1 WHERE token_hash = ?1').bind(s.th).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2').bind(s.user.id, s.th).run();
    return J({ ok: true });
  }
  if (p === '/api/admin/totp/disable' && m === 'POST') {
    const b = await readJson(req); if (!(await totpOk(s.user.totp_secret, b.code))) fail('Wrong code');
    await env.DB.prepare('UPDATE users SET totp_on = 0, totp_secret = NULL WHERE id = ?1').bind(s.user.id).run(); return J({ ok: true });
  }
  if (p === '/api/admin/sessions' && m === 'GET') { const { results } = await env.DB.prepare('SELECT created, exp, ua, ip, (token_hash = ?2) current FROM sessions WHERE user_id = ?1 ORDER BY created DESC').bind(s.user.id, s.th).all(); return J({ ok: true, items: results }); }

  /* ----- backup ----- */
  if (p === '/api/admin/export' && m === 'GET') {
    const out = { exported_at: new Date().toISOString() };
    for (const t of ['kv', 'categories', 'portfolio', 'products', 'coupons', 'orders', 'owned', 'reviews', 'hire', 'tickets', 'media']) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${t}`).all();
      out[t] = t === 'kv' ? results.filter(r => !r.k.startsWith('_')) : results;
    }
    const { results: users } = await env.DB.prepare('SELECT id, email, name, role, created, last_login, email_notif FROM users').all(); out.users = users;
    return J(out, 200, { 'content-disposition': `attachment; filename="jangidcuts-backup-${dayStr()}.json"` });
  }
  return null;
}

/* ----- Google OAuth (sign-in + Gmail connect) ----- */
export async function handleGoogle(req, env, url, s, deps) {
  const p = url.pathname, origin = url.origin;
  const { newSession, findOrCreateUser, cookie } = deps;
  const redirect = (to, h = {}) => new Response(null, { status: 302, headers: { location: to, ...h } });
  if (!env.GOOGLE_CLIENT_ID) return redirect('/login?error=google_not_ready');
  const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//')) ? n.slice(0, 200) : '/';

  if (p === '/auth/google/start') {
    const state = rand(16); const next = safeNext(url.searchParams.get('next'));
    const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: origin + '/auth/google/callback', response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
    return redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q, { 'set-cookie': setCookie('jc_gs', state + '|' + next + '|' + (url.searchParams.get('tc') ? 1 : 0), 600) });
  }
  if (p === '/admin/mail/connect') {
    const account = url.searchParams.get('account') === 'support' ? 'support' : 'main';
    const viaToken = env.SETUP_TOKEN && url.searchParams.get('setup') && url.searchParams.get('setup') === env.SETUP_TOKEN;
    if (!viaToken && !(s && s.adminReady)) return redirect('/admin?error=login_first');
    const state = rand(16);
    const scope = 'openid email https://www.googleapis.com/auth/gmail.send' + (account === 'main' ? ' https://www.googleapis.com/auth/drive' : '');
    const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: origin + '/admin/mail/callback', response_type: 'code', scope, state, access_type: 'offline', prompt: 'consent', login_hint: expectedEmail(env, account), include_granted_scopes: 'true' });
    return redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q, { 'set-cookie': setCookie('jc_ms', state + '|' + account, 600) });
  }
  const exchange = async (code, redirect_uri) => {
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri, grant_type: 'authorization_code' }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error_description || j.error || 'token exchange failed');
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(j.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
    if (payload.aud !== env.GOOGLE_CLIENT_ID) throw new Error('bad audience');
    return { tokens: j, profile: payload };
  };
  if (p === '/auth/google/callback') {
    const [state, next, tc] = (cookie(req, 'jc_gs') || '').split('|');
    if (!state || state !== url.searchParams.get('state')) return redirect('/login?error=state');
    if (url.searchParams.get('error')) return redirect('/login?error=cancelled');
    try {
      const { profile } = await exchange(url.searchParams.get('code'), origin + '/auth/google/callback');
      if (!profile.email || !profile.email_verified) return redirect('/login?error=unverified');
      const u = await findOrCreateUser(env, profile.email, profile.name, { tc: tc === '1', google_sub: profile.sub, avatar: null });
      if (u.disabled) return redirect('/login?error=disabled');
      if (tc === '1') await logConsent(env, req, { userId: u.id, email: profile.email, purpose: u._new ? 'signup' : 'login', method: 'google_continue' });
      if (!u.google_sub) await env.DB.prepare('UPDATE users SET google_sub = ?1 WHERE id = ?2').bind(profile.sub, u.id).run();
      const ck = await newSession(env, req, u.id, 0);
      const h = new Headers({ location: safeNext(next) }); h.append('set-cookie', ck); h.append('set-cookie', setCookie('jc_gs', '', 0));
      return new Response(null, { status: 302, headers: h });
    } catch (e) { await logEvent(env, 'auth', 'google login failed: ' + e.message); return redirect('/login?error=google'); }
  }
  if (p === '/admin/mail/callback') {
    const [state, account] = (cookie(req, 'jc_ms') || '').split('|');
    if (!state || state !== url.searchParams.get('state')) return redirect('/admin#mail?error=state');
    if (url.searchParams.get('error')) return redirect('/admin#mail?error=' + encodeURIComponent(url.searchParams.get('error')));
    try {
      const { tokens, profile } = await exchange(url.searchParams.get('code'), origin + '/admin/mail/callback');
      const want = expectedEmail(env, account);
      if (String(profile.email).toLowerCase() !== want) return redirect('/admin#mail?error=' + encodeURIComponent('Please choose ' + want));
      if (!tokens.refresh_token) return redirect('/admin#mail?error=no_refresh_token');
      if (!String(tokens.scope || '').includes('gmail.send')) return redirect('/admin#mail?error=' + encodeURIComponent('Please tick the box that lets the site send email, then try again'));
      await setKey(env, ACCOUNTS[account].key, { email: want, refresh_enc: await encrypt(env, tokens.refresh_token), scopes: tokens.scope, connected_at: now() });
      if (env.CACHE) await env.CACHE.put('gtok:' + account, tokens.access_token, { expirationTtl: 3000 });
      await logEvent(env, 'mail', `${account} mail connected (${want})`);
      return redirect('/admin#mail?connected=' + account, { 'set-cookie': setCookie('jc_ms', '', 0) });
    } catch (e) { await logEvent(env, 'mail', 'connect failed: ' + e.message); return redirect('/admin#mail?error=' + encodeURIComponent(e.message)); }
  }
  return null;
}
