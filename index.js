import htmlApp from './app.html';

const ROOM_CAPACITIES = {
  'Room 1': 2,
  'Room 2': 2,
  'Room 3': 2,
  'Room 4': 2,
  'Room 5': 2,
  'Room 6': 2,
  'Room 7': 3,
  'Room 8': 3,
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  });

async function hashPassword(pw) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady || !db) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      dept TEXT NOT NULL,
      shift TEXT NOT NULL,
      room TEXT,
      status TEXT NOT NULL DEFAULT 'IN',
      phone TEXT DEFAULT '-',
      last_update TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS leaves (
      id TEXT PRIMARY KEY,
      emp_id TEXT NOT NULL,
      emp_name TEXT NOT NULL,
      dept TEXT NOT NULL,
      leave_type TEXT NOT NULL,
      from_date TEXT NOT NULL,
      to_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_role TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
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
      return new Response(htmlApp, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    if (path === '/api/health') {
      return json({
        ok: true,
        dbConnected: Boolean(env.DB),
        maxCapacity: Number(env.MAX_CAPACITY || 16),
      });
    }

    if (!env.DB) {
      return json(
        { error: 'Database (DB) is not bound yet in Cloudflare Settings -> Bindings.' },
        500
      );
    }

    await ensureSchema(env.DB);

    if (path === '/api/rooms-availability' && request.method === 'GET') {
      const { results } = await env.DB.prepare(
        "SELECT room, COUNT(*) as cnt FROM users WHERE role='employee' AND status != 'VACATED' GROUP BY room"
      ).all();
      const counts = {};
      Object.keys(ROOM_CAPACITIES).forEach((r) => { counts[r] = 0; });
      results.forEach((r) => {
        if (r.room && counts.hasOwnProperty(r.room)) counts[r.room] = r.cnt;
      });
      return json({ counts, capacities: ROOM_CAPACITIES });
    }

    if (path === '/api/register' && request.method === 'POST') {
      const body = await request.json();
      const { id, name, role, password, dept, shift, room, phone, masterKey } = body;
      if (!id || !name || !password || !role) {
        return json({ error: 'Please fill all required fields.' }, 400);
      }

      if (role === 'hr') {
        const expected = env.HR_MASTER_KEY;
        if (!expected) {
          return json({ error: 'HR_MASTER_KEY is not configured in Cloudflare Variables.' }, 500);
        }
        if (masterKey !== expected) {
          return json({ error: 'Invalid HR Master Key. Access denied.' }, 403);
        }
      } else {
        const maxCap = Number(env.MAX_CAPACITY || 16);
        const { results: occ } = await env.DB.prepare(
          "SELECT COUNT(*) as cnt FROM users WHERE role='employee' AND status != 'VACATED'"
        ).all();
        if ((occ[0]?.cnt || 0) >= maxCap) {
          return json({ error: `Hostel is at full ${maxCap}/${maxCap} capacity.` }, 400);
        }
        const roomCap = ROOM_CAPACITIES[room] || 2;
        const { results: roomOcc } = await env.DB.prepare(
          "SELECT COUNT(*) as cnt FROM users WHERE role='employee' AND room=? AND status != 'VACATED'"
        )
          .bind(room)
          .all();
        if ((roomOcc[0]?.cnt || 0) >= roomCap) {
          return json({ error: `${room} is already full (${roomCap}/${roomCap}).` }, 400);
        }
      }

      const pwHash = await hashPassword(password);
      const now = new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Kolkata',
      });
      const cleanId = id.trim().toUpperCase();
      try {
        await env.DB.prepare(
          'INSERT INTO users (id, name, role, password_hash, dept, shift, room, status, phone, last_update) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
          .bind(
            cleanId,
            name.trim(),
            role,
            pwHash,
            role === 'hr' ? 'HR & Admin' : dept || 'PDN',
            role === 'hr' ? '7.30 to 4.00' : shift || '7.30 to 4.00',
            role === 'hr' ? null : room,
            'IN',
            (phone || '-').trim(),
            now
          )
          .run();

        return json(
          {
            user: {
              id: cleanId,
              name: name.trim(),
              role,
              dept: role === 'hr' ? 'HR & Admin' : dept,
              shift: role === 'hr' ? '7.30 to 4.00' : shift,
              room: role === 'hr' ? null : room,
              status: 'IN',
              phone: (phone || '-').trim(),
              last_update: now,
            },
          },
          201
        );
      } catch (e) {
        return json({ error: 'This ID is already registered.' }, 409);
      }
    }

    if (path === '/api/login' && request.method === 'POST') {
      const { id, password, role } = await request.json();
      const pwHash = await hashPassword(password || '');
      const { results } = await env.DB.prepare(
        'SELECT id, name, role, dept, shift, room, status, phone, last_update FROM users WHERE UPPER(id)=UPPER(?) AND role=? AND password_hash=?'
      )
        .bind((id || '').trim(), role || 'employee', pwHash)
        .all();
      if (!results.length) {
        return json({ error: 'Invalid ID or password for this portal.' }, 401);
      }
      return json({ user: results[0] });
    }

    if (path === '/api/state' && request.method === 'GET') {
      const [users, leaves, messages] = await Promise.all([
        env.DB.prepare(
          'SELECT id, name, role, dept, shift, room, status, phone, last_update FROM users ORDER BY created_at DESC'
        ).all(),
        env.DB.prepare('SELECT * FROM leaves ORDER BY created_at DESC LIMIT 100').all(),
        env.DB.prepare('SELECT * FROM messages ORDER BY created_at DESC LIMIT 100').all(),
      ]);
      return json({
        users: users.results,
        leaves: leaves.results,
        messages: messages.results,
      });
    }

    if (path === '/api/status' && request.method === 'PATCH') {
      const { id, status, room } = await request.json();
      const now = new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Kolkata',
      });
      if (room) {
        const roomCap = ROOM_CAPACITIES[room] || 2;
        const { results: roomOcc } = await env.DB.prepare(
          "SELECT COUNT(*) as cnt FROM users WHERE role='employee' AND room=? AND status != 'VACATED' AND id != ?"
        )
          .bind(room, id)
          .all();
        if ((roomOcc[0]?.cnt || 0) >= roomCap) {
          return json({ error: `${room} is full (${roomCap}/${roomCap}).` }, 400);
        }
        await env.DB.prepare('UPDATE users SET room=?, last_update=? WHERE id=?')
          .bind(room, now, id)
          .run();
      }
      if (status) {
        await env.DB.prepare('UPDATE users SET status=?, last_update=? WHERE id=?')
          .bind(status, now, id)
          .run();
      }
      return json({ ok: true, last_update: now });
    }

    if (path === '/api/leaves' && request.method === 'POST') {
      const { empId, empName, dept, leaveType, fromDate, toDate, reason } = await request.json();
      if (!empId || !reason) return json({ error: 'Reason is required.' }, 400);
      const id = 'LV-' + Date.now().toString().slice(-6);
      await env.DB.prepare(
        'INSERT INTO leaves (id, emp_id, emp_name, dept, leave_type, from_date, to_date, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
        .bind(id, empId, empName, dept, leaveType, fromDate, toDate, reason.trim())
        .run();
      return json({ ok: true, id }, 201);
    }

    if (path === '/api/leaves' && request.method === 'PATCH') {
      const { id, status, remark } = await request.json();
      await env.DB.prepare('UPDATE leaves SET status=?, remark=? WHERE id=?')
        .bind(status, remark || '', id)
        .run();
      return json({ ok: true });
    }

    if (path === '/api/messages' && request.method === 'POST') {
      const { senderId, senderName, senderRole, category, title, body } = await request.json();
      if (!title || !body) return json({ error: 'Title and message are required.' }, 400);
      const id = 'MSG-' + Date.now().toString().slice(-6);
      await env.DB.prepare(
        'INSERT INTO messages (id, sender_id, sender_name, sender_role, category, title, body) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
        .bind(id, senderId, senderName, senderRole, category, title.trim(), body.trim())
        .run();
      return json({ ok: true, id }, 201);
    }

    return json({ error: 'Not Found' }, 404);
  },
};
