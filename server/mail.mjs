import { randomUUID } from 'node:crypto';
import { iso } from './http.mjs';

export function makeMail(db, { appUrl, now, mailer, smtpUrl, mailFrom, logger }) {
  let drain;
  let transport;

  async function send(message) {
    if (mailer) return mailer(message);
    if (!smtpUrl) return;
    if (!transport) {
      const { default: nodemailer } = await import('nodemailer');
      transport = nodemailer.createTransport({
        url: smtpUrl,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    }
    const host = new URL(appUrl).hostname.replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';
    return transport.sendMail({
      from: mailFrom, to: message.to, subject: message.subject,
      text: message.text + (message.url ? '\n\n'+message.url : ''),
      messageId: '<'+message.id+'@'+host+'>',
    });
  }

  function queue({ unique, user, subject, text, href = '', notification = false }) {
    if (!user || user.revoked_at) return;
    const time = now();
    const id = randomUUID();
    const url = href ? new URL(href, appUrl).href : '';
    const inserted = db.run(
      'INSERT OR IGNORE INTO mail(id,event_key,user_id,to_email,subject,text,url,created_at,retry_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, unique, user.id, user.email, subject, text, url, time, time,
    );
    if (notification && inserted.changes) {
      db.run('INSERT INTO notifications(id,user_id,title,body,href,created_at) VALUES (?,?,?,?,?,?)',
        id, user.id, subject, text, href, time);
    }
  }

  const project = row => ({
    id: row.id, to: row.to_email, subject: row.subject, text: row.text, url: row.url, createdAt: iso(row.created_at),
  });

  function flush() {
    if (!drain) {
      drain = (async () => {
        while (true) {
          const time = now();
          const job = db.transaction(() => {
            const row = db.get('SELECT * FROM mail WHERE sent_at IS NULL AND retry_at<=? ORDER BY created_at LIMIT 1', time);
            if (row) db.run('UPDATE mail SET retry_at=? WHERE id=?', time + 60_000, row.id);
            return row;
          });
          if (!job) break;
          try {
            await send(project(job));
            // In SMTP mode, keep the deduplication key but stop retaining link tokens in outbox.
            if (smtpUrl && !mailer) {
              db.run('UPDATE mail SET sent_at=?,url=? WHERE id=?', now(), '', job.id);
            } else {
              db.run('UPDATE mail SET sent_at=? WHERE id=?', now(), job.id);
            }
          } catch (error) {
            db.run('UPDATE mail SET retry_at=? WHERE id=?', now() + 60_000, job.id);
            logger.error('Не удалось отправить письмо. Повтор через минуту.', error.code || error.name);
          }
        }
      })().finally(() => { drain = undefined; });
    }
    return drain;
  }

  return {
    queue,
    flush,
    mailbox: email => db.all('SELECT * FROM mail WHERE to_email=? AND sent_at IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 50', email).map(project),
    async close() {
      if (drain) await drain;
      transport?.close();
    },
  };
}
