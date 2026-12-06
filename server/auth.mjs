import { randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError, DAY, HOUR, digest, emailAddress, privateUser, randomKey, string } from './http.mjs';

const scrypt = promisify(derive);
const sessionName = 'santa_session';
const sessionTime = 30 * DAY;
const fallbackHash = '45fd08b81e59b14840957ab8944320dc.' + '0'.repeat(128);

function passwordInput(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128 || value.includes('\u0000')) {
    throw new ApiError(400, 'Пароль должен содержать от 8 до 128 символов.', 'INVALID_PASSWORD');
  }
  return value;
}

async function hashPassword(value) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(value, salt, 64);
  return salt+'.'+hash.toString('hex');
}

async function matchesPassword(value, stored) {
  const [salt, hex] = (stored || fallbackHash).split('.');
  const actual = await scrypt(value, salt, 64);
  return timingSafeEqual(actual, Buffer.from(hex, 'hex'));
}

function checkedAvatar(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 400_000) {
    throw new ApiError(400, 'Уменьши изображение до 290 КБ.', 'BAD_AVATAR');
  }
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new ApiError(400, 'Подойдёт картинка PNG, JPEG или WebP.', 'BAD_AVATAR');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = {
    png: bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    jpeg: bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
    webp: bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  };
  if (!valid[match[1]]) throw new ApiError(400, 'Файл не похож на изображение.', 'BAD_AVATAR');
  return value;
}

export function makeAuth(db, mail, { now, secureCookies }) {
  const cookie = (value, maxAge) => sessionName+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+maxAge+(secureCookies?'; Secure':'');

  function sessionKey(req) {
    const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(sessionName+'='))?.slice(sessionName.length + 1);
    return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? digest(value) : null;
  }

  function current(req) {
    const key = sessionKey(req);
    return key ? db.get(
      'SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.key=? AND s.expires_at>? AND u.revoked_at IS NULL AND u.verified_at IS NOT NULL',
      key, now(),
    ) || null : null;
  }

  function startSession(user, res) {
    const key = randomKey();
    db.run('INSERT INTO sessions(key,user_id,expires_at) VALUES (?,?,?)', digest(key), user.id, now()+sessionTime);
    res.setHeader('set-cookie', cookie(key, sessionTime / 1000));
  }

  function useToken(input, purpose) {
    const key = typeof input === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(input) ? digest(input) : '';
    const row = db.get(
      'SELECT u.*, t.key AS token_key FROM auth_tokens t JOIN users u ON t.user_id=u.id WHERE t.key=? AND t.purpose=? AND t.expires_at>=? AND u.revoked_at IS NULL',
      key, purpose, now(),
    );
    if (!row) throw new ApiError(400, 'Ссылка недействительна или уже использована.', 'INVALID_TOKEN');
    return row;
  }

  function issue(user, purpose, hours, subject, text, route) {
    const token = randomKey();
    db.run('DELETE FROM auth_tokens WHERE purpose=? AND user_id=?', purpose, user.id);
    db.run('INSERT INTO auth_tokens(key,purpose,user_id,expires_at) VALUES (?,?,?,?)',
      digest(token), purpose, user.id, now()+hours*HOUR);
    mail.queue({ unique: 'account:'+purpose+':'+digest(token), user, subject, text, href: route+'?token='+token });
  }

  return {
    current,
    async register({ name, email, password }) {
      name = string(name, 'Имя', 60);
      email = emailAddress(email);
      const passwordHash = await hashPassword(passwordInput(password));
      db.run(
        'INSERT OR IGNORE INTO users(email,name,password,verified_at) VALUES (?,?,?,?)',
        email, name, passwordHash, now()
      );
      return { ok: true };
    },
    verify({ token }, res) {
      const user = db.transaction(() => {
        const account = useToken(token, 'verify');
        db.run('UPDATE users SET verified_at=? WHERE id=?', now(), account.id);
        db.run('DELETE FROM auth_tokens WHERE purpose=? AND user_id=?', 'verify', account.id);
        return account;
      });
      startSession(user, res);
      return { user: privateUser(user) };
    },
    async login({ email, password }, req, res) {
      email = emailAddress(email);
      const user = db.get('SELECT * FROM users WHERE email=? AND revoked_at IS NULL', email);
      const matched = await matchesPassword(passwordInput(password), user?.password);
      if (!user || !matched) throw new ApiError(401, 'Проверь почту и пароль.', 'BAD_CREDENTIALS');
      if (!user.verified_at) {
        db.run('UPDATE users SET verified_at=? WHERE id=? AND verified_at IS NULL', now(), user.id);
      }
      const latest = db.get('SELECT * FROM users WHERE id=? AND revoked_at IS NULL AND password=?', user.id, user.password);
      if (!latest) throw new ApiError(401, 'Попробуй войти ещё раз.', 'BAD_CREDENTIALS');
      this.logout(req, res);
      startSession(latest, res);
      return { user: privateUser(latest) };
    },
    logout(req, res) {
      const key = sessionKey(req);
      if (key) db.run('DELETE FROM sessions WHERE key=?', key);
      res.setHeader('set-cookie', cookie('', 0));
      return { ok: true };
    },
    forgot({ email }) {
      email = emailAddress(email);
      db.transaction(() => {
        const user = db.get('SELECT * FROM users WHERE email=? AND verified_at IS NOT NULL AND revoked_at IS NULL', email);
        if (user) issue(user, 'reset', 1, 'Новый пароль', 'Открой ссылку для смены пароля. Она действует час.', '/reset');
      });
      return { ok: true };
    },
    async reset({ token, password }) {
      useToken(token, 'reset');
      const passwordHash = await hashPassword(passwordInput(password));
      db.transaction(() => {
        const user = useToken(token, 'reset');
        db.run('UPDATE users SET password=? WHERE id=?', passwordHash, user.id);
        db.run('DELETE FROM sessions WHERE user_id=?', user.id);
        db.run('DELETE FROM auth_tokens WHERE purpose=? AND user_id=?', 'reset', user.id);
      });
      return { ok: true };
    },
    update(user, input) {
      const name = input.name === undefined ? user.name : string(input.name, 'Имя', 60);
      const avatar = input.avatar === undefined ? user.avatar : checkedAvatar(input.avatar);
      const phone = input.phone === undefined ? user.phone : string(input.phone, 'Телефон', 30, { optional: true });
      const address = input.address === undefined ? user.address : string(input.address, 'Адрес', 300, { optional: true });

      db.run(
        'UPDATE users SET name=?,avatar=?,phone=?,address=? WHERE id=? AND revoked_at IS NULL',
        name, avatar, phone, address, user.id
      );
      return { user: privateUser({ ...user, name, avatar, phone, address }) };
    },
    requestDeletion(user) {
      db.transaction(() => {
        issue(user, 'delete', 1, 'Подтверди удаление аккаунта', 'Открой ссылку, чтобы окончательно удалить профиль «Тайного Санты». Она действует час.', '/delete-account');
      });
      return { ok: true };
    },
    delete(user, { token }, req, res) {
      db.transaction(() => {
        const account = useToken(token, 'delete');
        if (account.id !== user.id) throw new ApiError(403, 'Эта ссылка принадлежит другому аккаунту.', 'WRONG_ACCOUNT');
        const openRooms = db.all(
          'SELECT r.* FROM rooms r JOIN members m ON r.id=m.room_id WHERE m.user_id=? AND r.status IN (?,?)',
          user.id, 'scheduled', 'blocked',
        );
        for (const room of openRooms) {
          db.run('DELETE FROM members WHERE room_id=? AND user_id=?', room.id, user.id);
          const next = db.get('SELECT user_id FROM members WHERE room_id=? ORDER BY joined_at,user_id LIMIT 1', room.id);
          if (!next) db.run('UPDATE rooms SET status=? WHERE id=?', 'cancelled', room.id);
          else if (room.owner_id === user.id) db.run('UPDATE rooms SET owner_id=? WHERE id=?', next.user_id, room.id);
        }
        db.run('DELETE FROM wishes WHERE user_id=?', user.id);
        db.run('UPDATE members SET avoid=? WHERE user_id=?', '', user.id);
        db.run('DELETE FROM messages WHERE sender=?', user.id);
        db.run('DELETE FROM votes WHERE user_id=?', user.id);
        db.run('DELETE FROM mail WHERE user_id=?', user.id);
        db.run('DELETE FROM notifications WHERE user_id=?', user.id);
        db.run('DELETE FROM sessions WHERE user_id=?', user.id);
        db.run('DELETE FROM auth_tokens WHERE user_id=?', user.id);
        db.run('UPDATE users SET email=?,name=?,password=NULL,avatar=NULL,verified_at=NULL,revoked_at=? WHERE id=?',
          'removed-'+randomKey()+'@invalid.invalid', 'Удалённый участник', now(), user.id);
      });
      return this.logout(req, res);
    },
  };
}
