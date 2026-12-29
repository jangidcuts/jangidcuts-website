import { J, err, SEC_HEADERS } from './lib.js';

/* Dec 28: Admin -> Consent records. Read-only list of every consent saved in the `consents` table
   (who, when, for what, how, which version of the Terms/Privacy text, which request number).
   GET /api/admin/consents?q=<email or request number>&purpose=<purpose>&before=<id>&format=csv */
const PURPOSES = ['signup', 'login', 'age_18plus', 'hire', 'ticket', 'checkout'];
const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const istText = (ms) => new Date(Number(ms) + 5.5 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
const verText = (v) => { const m = /^pages@(\d+)$/.exec(String(v || '')); return m ? istText(m[1]).slice(0, 10) : 'original text'; };

export async function handleConsents(req, env, url, s) {
  if (!s || !s.isAdmin || !s.adminReady) return err('Admin only', 403);
  if (req.method !== 'GET') return err('Method not allowed', 405);
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().replace(/[%_]/g, '').slice(0, 100);
  const purpose = String(url.searchParams.get('purpose') || '');
  const before = Math.max(0, parseInt(url.searchParams.get('before') || '0', 10) || 0);
  const isCsv = url.searchParams.get('format') === 'csv';
  const limit = isCsv ? 20000 : 100;
  const where = [], args = [];
  if (q) { args.push('%' + q + '%'); where.push(`(lower(email) LIKE ?${args.length} OR lower(ref) LIKE ?${args.length})`); }
  if (PURPOSES.includes(purpose)) { args.push(purpose); where.push(`purpose = ?${args.length}`); }
  if (before) { args.push(before); where.push(`id < ?${args.length}`); }
  const sql = 'SELECT id, at, user_id, email, purpose, method, doc_version, ref, ipx, ua FROM consents'
    + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + (limit + 1);
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const rows = results.slice(0, limit);
  if (isCsv) {
    const head = ['id', 'time_ist', 'email', 'user_id', 'purpose', 'method', 'terms_version_saved_on', 'request_number', 'ip_hash', 'browser'];
    const lines = [head.join(',')].concat(rows.map(r => [r.id, istText(r.at), r.email, r.user_id, r.purpose, r.method, verText(r.doc_version), r.ref, r.ipx, r.ua].map(csvCell).join(',')));
    return new Response('\ufeff' + lines.join('\r\n') + '\r\n', { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="jangidcuts-consent-records.csv"', 'cache-control': 'no-store', ...SEC_HEADERS } });
  }
  const [byPurpose, tot] = await env.DB.batch([
    env.DB.prepare('SELECT purpose, COUNT(*) n FROM consents GROUP BY purpose'),
    env.DB.prepare("SELECT COUNT(*) n, COUNT(DISTINCT lower(email)) people FROM consents")
  ]);
  const counts = {}; for (const r of byPurpose.results) counts[r.purpose] = r.n;
  return J({ ok: true, items: rows, more: results.length > limit, counts, total: tot.results[0].n, people: tot.results[0].people });
}
