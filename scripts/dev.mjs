import {createServer} from 'vite';
import {createApp} from '../server/index.mjs';

const port = Number(process.env.PORT || 3080);
const url = process.env.APP_URL || 'http://127.0.0.1:' + port;
const backend = createApp({
  appUrl:url, serveStatic:false,
  dbPath:process.env.SQLITE_PATH || 'data/secret-santa.sqlite',
  smtpUrl:process.env.SMTP_URL, mailFrom:process.env.MAIL_FROM,
  devMailbox:!process.env.SMTP_URL
});
await new Promise((resolve,reject)=>{
  backend.server.once('error',reject);
  backend.server.listen(0,'127.0.0.1',resolve);
});
let vite;
try {
  vite = await createServer({server:{
    host:'127.0.0.1', port, strictPort:true,
    proxy:{'/api':{target:'http://127.0.0.1:' + backend.server.address().port}}
  }});
  await vite.listen();
  vite.printUrls();
} catch(error) {
  await backend.close();
  throw error;
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{
  await vite.close();
  await backend.close();
});
