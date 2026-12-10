import htmlApp from './app.html';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });

async function hashPassword(pw) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pw));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady || !db) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
      password_hash TEXT NOT NULL, dept TEXT NOT NULL, shift TEXT NOT NULL,
      room TEXT, status TEXT NOT NULL DEFAULT 'IN', phone TEXT DEFAULT '-',
      last_update TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS leaves (
      id TEXT PRIMARY KEY, emp_id TEXT NOT NULL, emp_name TEXT NOT NULL,
      dept TEXT NOT NULL, leave_type TEXT NOT NULL, from_date TEXT NOT NULL,
      to_date TEXT NOT NULL, reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending', remark TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL,
      sender_role TEXT NOT NULL, category TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`)
  ]);
  schemaReady = true;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    if (path === '/' && request.method === 'GET') {
      return new Response(htmlApp, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (path === '/api/health') {
      return json({ ok: true, dbConnected: Boolean(env.DB), maxCapacity: Number(env.MAX_CAPACITY || 16) });
    }

    if (!env.DB) {
      return json({ error: 'D1 database (DB) not bound yet in Cloudflare Dashboard.' }, 500);
    }

    await ensureSchema(env.DB);

    if (path === '/api/register' && request.method === 'POST') {
      const body = await request.json();
      const { id, name, role, password, dept, shift, room, phone, masterKey } = body;
      if (!id || !name || !password || !role) return json({ error: 'Missing required fields' }, 400);

      if (role === 'hr') {
        const expected = env.HR_MASTER_KEY || 'TEXMO-HR-2026';
        if (masterKey !== expected) return json({ error: 'Invalid HR Master Key' }, 403);
      } else {
        const { results: occ } = await env.DB.prepare("SELECT COUNT(*) as cnt FROM users WHERE role='employee' AND status != 'VACATED'").all();
        if ((occ[0]?.cnt || 0) >= 16) return json({ error: 'Hostel is at 16/16 capacity' }, 400);
        const { results: roomOcc } = await env.DB.prepare("SELECT COUNT(*) as cnt FROM users WHERE role='employee' AND room=? AND status != 'VACATED'").bind(room).all();
        if ((roomOcc[0]?.cnt || 0) >= 4) return json({ error: `${room} is full (4/4)` }, 400);
      }

      const pwHash = await hashPassword(password);
      const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      try {
        await env.DB.prepare(
          'INSERT INTO users (id, name, role, password_hash, dept, shift, room, status, phone, last_update) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(id.toUpperCase(), name, role, pwHash, dept || 'HR & Admin', shift || 'General (9AM-5PM)', room || null, 'IN', phone || '-', now).run();
        return json({ ok: true, id: id.toUpperCase() }, 201);
      } catch (e) {
        return json({ error: 'User ID already exists' }, 409);
      }
    }

    if (path === '/api/login' && request.method === 'POST') {
      const { id, password, role } = await request.json();
      const pwHash = await hashPassword(password || '');
      const { results } = await env.DB.prepare(
        'SELECT id, name, role, dept, shift, room, status, phone, last_update FROM users WHERE UPPER(id)=UPPER(?) AND role=? AND password_hash=?'
      ).bind(id || '', role || 'employee', pwHash).all();
      if (!results.length) return json({ error: 'Invalid credentials' }, 401);
      return json({ user: results[0] });
    }

    if (path === '/api/state' && request.method === 'GET') {
      const [users, leaves, messages] = await Promise.all([
        env.DB.prepare('SELECT id, name, role, dept, shift, room, status, phone, last_update FROM users').all(),
        env.DB.prepare('SELECT * FROM leaves ORDER BY created_at DESC LIMIT 100').all(),
        env.DB.prepare('SELECT * FROM messages ORDER BY created_at DESC LIMIT 100').all(),
      ]);
      return json({ users: users.results, leaves: leaves.results, messages: messages.results });
    }

    if (path === '/api/status' && request.method === 'PATCH') {
      const { id, status, room } = await request.json();
      const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      if (room) await env.DB.prepare('UPDATE users SET room=?, last_update=? WHERE id=?').bind(room, now, id).run();
      if (status) await env.DB.prepare('UPDATE users SET status=?, last_update=? WHERE id=?').bind(status, now, id).run();
      return json({ ok: true });
    }

    if (path === '/api/leaves' && request.method === 'POST') {
      const { id, empId, empName, dept, leaveType, fromDate, toDate, reason } = await request.json();
      await env.DB.prepare(
        'INSERT INTO leaves (id, emp_id, emp_name, dept, leave_type, from_date, to_date, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(id, empId, empName, dept, leaveType, fromDate, toDate, reason).run();
      return json({ ok: true }, 201);
    }

    if (path === '/api/leaves' && request.method === 'PATCH') {
      const { id, status, remark } = await request.json();
      await env.DB.prepare('UPDATE leaves SET status=?, remark=? WHERE id=?').bind(status, remark || '', id).run();
      return json({ ok: true });
    }

    if (path === '/api/messages' && request.method === 'POST') {
      const { id, senderId, senderName, senderRole, category, title, body } = await request.json();
      await env.DB.prepare(
        'INSERT INTO messages (id, sender_id, sender_name, sender_role, category, title, body) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(id, senderId, senderName, senderRole, category, title, body).run();
      return json({ ok: true }, 201);
    }

    return json({ error: 'Not Found' }, 404);
  },
};
