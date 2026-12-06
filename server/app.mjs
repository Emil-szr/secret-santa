import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.mjs';
import { makeAuth } from './auth.mjs';
import { makeMail } from './mail.mjs';
import { makeRooms } from './rooms.mjs';
import { ApiError, body, DAY, emailAddress, iso, json, privateUser } from './http.mjs';

const defaultDist = fileURLToPath(new URL('../dist', import.meta.url));
const fileMime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.webp':'image/webp', '.svg':'image/svg+xml', '.ico':'image/x-icon', '.woff2':'font/woff2', '.woff':'font/woff',
};
const localHost = host => ['localhost','127.0.0.1','[::1]','::1'].includes(host);
const localAddress = address => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);

function headers(res) {
  res.setHeader('content-security-policy',
    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; form-action 'self'");
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('referrer-policy','same-origin');
  res.setHeader('permissions-policy','camera=(), microphone=(), geolocation=()');
}

function checkOrigin(req, appUrl) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin) {
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403,'Недопустимый источник запроса.');
    return;
  }
  if (origin === appUrl.origin || origin === 'http://'+host || origin === 'https://'+host) return;
  throw new ApiError(403,'Недопустимый источник запроса.','ORIGIN_NOT_ALLOWED');
}

async function serve(req,res,pathname,root) {
  if (!['GET','HEAD'].includes(req.method)) throw new ApiError(404,'Страница не найдена.');
  const pathnameDecoded = decodeURIComponent(pathname);
  let file = resolve(root,'.'+pathnameDecoded);
  if (file !== root && !file.startsWith(root+sep)) throw new ApiError(404,'Страница не найдена.');
  const exists = await stat(file).then(info => info.isFile(),()=>false);
  if (!exists) {
    if (extname(file) && pathnameDecoded !== '/') throw new ApiError(404,'Файл не найден.');
    file = resolve(root,'index.html');
  }
  const bytes = await readFile(file).catch(() => {
    throw new ApiError(404,'Сначала собери интерфейс командой npm run build.');
  });
  const ext = extname(file);
  res.setHeader('content-type',fileMime[ext] || 'application/octet-stream');
  res.setHeader('content-length',bytes.byteLength);
  res.setHeader('cache-control', pathname.startsWith('/assets/') && ext!=='.html' ? 'public, max-age=3600' : 'no-cache');
  res.end(req.method==='HEAD' ? undefined : bytes);
}

export function createApp({
  dbPath = process.env.SQLITE_PATH || 'data/secret-santa.sqlite',
  appUrl = process.env.APP_URL || 'http://localhost:3080',
  now = () => Date.now(),
  smtpUrl = process.env.SMTP_URL,
  mailFrom = process.env.MAIL_FROM || 'Тайный Санта <no-reply@localhost>',
  mailer,
  scheduler = true,
  interval = 5000,
  serveStatic = true,
  distDir = defaultDist,
  devMailbox = process.env.DEV_MAILBOX !== '0' && (!smtpUrl || process.env.DEV_MAILBOX === '1'),
  logger = console,
} = {}) {
  const site = new URL(appUrl);
  const db = openDatabase(dbPath);
  const mail = makeMail(db,{ appUrl,now,mailer,smtpUrl,mailFrom,logger });
  const auth = makeAuth(db,mail,{ now,secureCookies:site.protocol==='https:' });
  const rooms = makeRooms(db,mail,{ now });
  const limiter = new Map();

  function limit(req,key,threshold,windowMs) {
    const time=now();
    if (limiter.size>=2048) {
      for (const [bucket,state] of limiter) if (state.until<=time) limiter.delete(bucket);
      if (limiter.size>=4096) limiter.delete(limiter.keys().next().value);
    }
    const bucket=(req.socket.remoteAddress || '')+':'+key;
    let state=limiter.get(bucket);
    if (!state || state.until<=time) {
      state={ count:0,until:time+windowMs };
      limiter.set(bucket,state);
    }
    if (++state.count>threshold) throw new ApiError(429,'Слишком много попыток. Попробуй чуть позже.','RATE_LIMIT');
  }

  async function tick(time=now()) {
    rooms.runScheduled(time);
    db.run('DELETE FROM sessions WHERE expires_at<=?',time);
    db.run('DELETE FROM auth_tokens WHERE expires_at<?',time);
    await mail.flush();
  }

  const requireUser = req => {
    const user=auth.current(req);
    if (!user) throw new ApiError(401,'Войди, чтобы продолжить.','AUTH_REQUIRED');
    return user;
  };

  async function api(req,res,url,parts) {
    const method=req.method;
    const route='/'+parts.join('/');
    if (!['GET','HEAD'].includes(method)) checkOrigin(req,site);

    if (method==='GET' && route==='/api/health') return { ok:true };
    if (method==='GET' && route==='/api/me') {
      const account=auth.current(req);
      return { user:account ? privateUser(account) : null };
    }
    if (method==='GET' && route==='/api/dev/mail') {
      const host=req.headers.host?.split(':')[0];
      const localhostRequest=localHost(host) || req.headers.host?.startsWith('[::1]');
      if (!devMailbox || smtpUrl || !localAddress(req.socket.remoteAddress) || !localHost(site.hostname) || !localhostRequest) {
        throw new ApiError(404,'Страница не найдена.');
      }
      limit(req,'dev-mail',300,60_000);
      const email=emailAddress(url.searchParams.get('email'));
      await mail.flush();
      return { messages:mail.mailbox(email) };
    }
    if (method==='GET' && parts.length===3 && parts[1]==='invites') return rooms.invite(parts[2]);

    if (method==='POST' && parts[1]==='auth' && parts.length===3) {
      const action=parts[2];
      if (action==='logout') return auth.logout(req,res);
      if (['register','verify','login','forgot','reset'].includes(action)) {
        limit(req,'auth-'+action, action==='login'?40:30, 15*60_000);
        const input=await body(req);
        if (action==='register' || action==='forgot') {
          if (typeof input.email === 'string') limit(req,'auth-mail-'+input.email.trim().toLowerCase().slice(0,254),10,15*60_000);
          const result=await auth[action](input);
          if (!smtpUrl || mailer) await mail.flush();
          else void mail.flush();
          return result;
        }
        if (action==='verify') return auth.verify(input,res);
        if (action==='login') return auth.login(input,req,res);
        return auth.reset(input);
      }
    }

    const user=requireUser(req);
    if (method==='PATCH' && route==='/api/me') return auth.update(user,await body(req));
    if (method==='POST' && route==='/api/me/delete-request') {
      limit(req,'delete-request-'+user.id,8,15*60_000);
      const result=auth.requestDeletion(user);
      if (!smtpUrl || mailer) await mail.flush();
      else void mail.flush();
      return result;
    }
    if (method==='DELETE' && route==='/api/me') return auth.delete(user,await body(req),req,res);

    if (method==='GET' && route==='/api/notifications') {
      const notifications=db.all(
        'SELECT id,title,body,href,created_at,read_at FROM notifications WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100',
        user.id,
      ).map(item => ({ id:item.id,title:item.title,body:item.body,href:item.href,createdAt:iso(item.created_at),read:!!item.read_at }));
      return { notifications };
    }
    if (method==='POST' && route==='/api/notifications/read') {
      const input=await body(req);
      if (typeof input.id==='string') {
        db.run('UPDATE notifications SET read_at=? WHERE user_id=? AND id=? AND read_at IS NULL',now(),user.id,input.id);
      } else {
        db.run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL',now(),user.id);
      }
      return { ok:true };
    }

    if (parts[1]==='rooms') {
      if (method==='GET' && parts.length===2) return rooms.list(user,url.searchParams);
      if (method==='POST' && parts.length===2) {
        limit(req,'create-room-'+user.id,20,DAY);
        return rooms.create(user,await body(req));
      }
      if (method==='POST' && route==='/api/rooms/join') {
        limit(req,'join-room-'+user.id,30,15*60_000);
        limit(req,'join-room-ip',120,15*60_000);
        return rooms.join(user,await body(req));
      }
      const [, , id, action, side]=parts;
      if (method==='GET' && parts.length===3) return rooms.view(user,id);
      if (method === 'DELETE' && parts.length === 5 && action === 'members') {
        return rooms.removeMember(user, id, side);
      }
      if (method==='PUT' && parts.length===4 && action==='wishlist') return rooms.saveWishlist(user,id,await body(req));
      if (method==='PUT' && parts.length===4 && action==='exclusions') return rooms.saveExclusions(user,id,await body(req));
      if (parts.length===5 && action==='chat' && ['outgoing','incoming'].includes(side)) {
        if (method==='GET') return rooms.chat(user,id,side);
        if (method==='POST') {
          limit(req,'chat-'+user.id,50,5*60_000);
          return rooms.chat(user,id,side,await body(req));
        }
      }
      if (method==='POST' && parts.length===4) {
        if (['bought','received'].includes(action)) return rooms.gift(user,id,action);
        if (action === 'draw-now') return rooms.drawNow(user, id);
        if (['finish','cancel'].includes(action)) return rooms.close(user,id,action);
        if (action==='vote') return rooms.vote(user,id,await body(req));
      }
    }
    throw new ApiError(404,'Страница не найдена.','NOT_FOUND');
  }

  const server=http.createServer(async (req,res) => {
    headers(res);
    try {
      const url=new URL(req.url,'http://localhost');
      if (url.pathname==='/api' || url.pathname.startsWith('/api/')) {
        const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
        const result=await api(req,res,url,parts);
        json(res,result);
        if (!['GET','HEAD'].includes(req.method)) void mail.flush();
        return;
      }
      if (!serveStatic) throw new ApiError(404,'Страница не найдена.');
      await serve(req,res,url.pathname,resolve(distDir));
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof ApiError) json(res,{ error:error.message,...(error.code?{code:error.code}:{}) },error.status);
      else if (error instanceof URIError) json(res,{ error:'Неверный адрес.' },400);
      else {
        logger.error('Ошибка запроса',error);
        json(res,{ error:'Не удалось выполнить запрос. Попробуй ещё раз.' },500);
      }
    }
  });

  let timer;
  if (scheduler) {
    const schedule=() => void tick().catch(error => logger.error('Ошибка планировщика',error));
    server.once('listening',() => {
      schedule();
      timer=setInterval(schedule,Math.max(500,interval));
      timer.unref();
    });
  }

  let closing;
  function close() {
    if (!closing) {
      closing=(async () => {
        clearInterval(timer);
        if (server.listening) await new Promise((ok,fail) => server.close(error => error?fail(error):ok()));
        await mail.close();
        db.close();
      })();
    }
    return closing;
  }

  return { server,tick,close,db:db.sql };
}
