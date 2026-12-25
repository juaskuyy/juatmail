import PostalMime from 'postal-mime';
let ready;
const init = db => ready ??= db.batch([
  db.prepare('CREATE TABLE IF NOT EXISTS boxes(address TEXT PRIMARY KEY, sid TEXT UNIQUE, created INTEGER)'),
  db.prepare('CREATE TABLE IF NOT EXISTS mails(id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT, sender TEXT, subject TEXT, text TEXT, html TEXT, otp TEXT, created INTEGER)'),
  db.prepare('CREATE INDEX IF NOT EXISTS mails_addr ON mails(address)')
]).catch(e => { ready = null; throw e; });
const json = (d, status = 200) => Response.json(d, { status, headers: { 'cache-control': 'no-store' } });
const rand = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => (b % 36).toString(36)).join('');

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    await init(env.DB);
    if (pathname === '/api/new' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const name = String(body.name || 'jua' + rand(7)).toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(name) || /^(admin|postmaster|abuse|root|support)$/.test(name))
        return json({ error: 'Nama harus 3-30 karakter (a-z, 0-9, . _ -) dan bukan nama khusus.' }, 400);
      const address = `${name}@${env.DOMAIN}`, sid = 'sid_' + rand(32);
      const r = await env.DB.prepare('INSERT OR IGNORE INTO boxes VALUES(?,?,?)').bind(address, sid, Date.now()).run();
      return r.meta.changes ? json({ address, sid }) : json({ error: 'Alamat sudah dipakai, pilih nama lain.' }, 409);
    }
    if (pathname === '/api/stats') {
      return json(await env.DB.prepare('SELECT (SELECT COUNT(*) FROM boxes) boxes, (SELECT COUNT(*) FROM mails) mails, (SELECT COUNT(otp) FROM mails) otp').first());
    }
    if (pathname === '/api/inbox') {
      const sid = (req.headers.get('authorization') || '').replace('Bearer ', '');
      const box = await env.DB.prepare('SELECT address FROM boxes WHERE sid=?').bind(sid).first();
      if (!box) return json({ error: 'SID tidak ditemukan.' }, 404);
      if (req.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM mails WHERE address=?').bind(box.address).run();
        return json({ ok: true });
      }
      const { results } = await env.DB.prepare('SELECT * FROM mails WHERE address=? ORDER BY id DESC LIMIT 30').bind(box.address).all();
      return json({ address: box.address, mails: results });
    }
    return json({ error: 'Tidak ditemukan' }, 404);
  },

  async email(msg, env) {
    await init(env.DB);
    const to = msg.to.toLowerCase();
    const box = await env.DB.prepare('SELECT 1 FROM boxes WHERE address=?').bind(to).first();
    if (!box || msg.rawSize > 2_000_000) return msg.setReject('Alamat tidak tersedia atau email terlalu besar');
    const m = await PostalMime.parse(msg.raw);
    const text = (m.text || '').slice(0, 100000), html = (m.html || '').slice(0, 200000);
    const plain = `${m.subject || ''} ${text || html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/gi, ' ')}`;
    const otp = /(otp|kode|code|verif)/i.test(plain) ? plain.match(/\b\d{4,8}\b/)?.[0] ?? null : null;
    await env.DB.prepare('INSERT INTO mails(address,sender,subject,text,html,otp,created) VALUES(?,?,?,?,?,?,?)')
      .bind(to, m.from?.address || msg.from, m.subject || '(tanpa subjek)', text, html, otp, Date.now()).run();
  },

  async scheduled(_, env) {
    await init(env.DB);
    await env.DB.prepare('DELETE FROM mails WHERE created<?').bind(Date.now() - 7 * 864e5).run();
  }
};
