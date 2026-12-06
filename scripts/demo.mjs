import {setTimeout as delay} from 'node:timers/promises';
import {existsSync} from 'node:fs';
import {createApp} from '../server/index.mjs';

const dbPath = process.env.SQLITE_PATH || 'data/demo.sqlite';
if (existsSync(dbPath)) {
  console.log('Демонстрационная база уже существует: ' + dbPath);
  process.exit(0);
}
const day = 86_400_000;
const today = Date.now();
let clock = today - 4*day;
const passwords = 'SantaDemo2026!';
const letters = [];
const app = createApp({dbPath,now:()=>clock,appUrl:'http://127.0.0.1:3080',scheduler:false,serveStatic:false,mailer:async message=>letters.push(message)});
await new Promise((ok,fail)=>{
  app.server.once('error',fail);
  app.server.listen(0,'127.0.0.1',ok);
});
const base = 'http://127.0.0.1:' + app.server.address().port;
function client() {
  let cookie;
  return async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const headers = {origin:base};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(base + '/api' + path, {method,headers,body:body === undefined ? undefined : JSON.stringify(body)});
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    const data = await response.json();
    if (!response.ok) throw new Error(path+': '+data.error);
    return data;
  };
}
try {
  const members = [['anna','Анна'],['misha','Миша'],['dasha','Даша'],['nikita','Никита']];
  const clients = [];
  for (const [login,name] of members) {
    const request = client();
    const email = login + '@example.test';
    await request('/auth/register',{name,email,password:passwords});
    for (let i=0;i<20 && !letters.some(m=>m.to===email);i++) {
      await app.tick();
      if (!letters.some(m=>m.to===email)) await delay(50);
    }
    const letter = letters.find(m=>m.to===email);
    if (!letter) throw new Error('Письмо подтверждения не сформировалось.');
    await request('/auth/verify',{token:new URL(letter.url).searchParams.get('token')});
    clients.push(request);
  }
  for (const [name,draw,delivery] of [['Снежный вечер',-1,4],['Под ёлкой',3,10]]) {
    const {room} = await clients[0]('/rooms',{
      name,budget:1500,drawAt:new Date(today+draw*day).toISOString(),
      deliveryAt:new Date(today+delivery*day).toISOString()
    });
    let {room:details} = await clients[0]('/rooms/'+room.id);
    for (const request of clients.slice(1)) await request('/rooms/join',{code:details.code});
    for (let i=0;i<clients.length-1;i++) {
      await clients[i]('/rooms/'+room.id+'/wishlist',{
        items:[{title:['Уютные носки','Кружка для какао','Чай с мандарином'][i],comment:'Буду рад(а) сюрпризу!',url:''}],
        avoid:i===2?'Орехи':''
      },'PUT');
    }
    details = (await clients[0]('/rooms/'+room.id)).room;
    console.log(name + ' · код ' + details.code);
  }
  clock = today;
  await app.tick();
  console.log('Демо готово. anna@example.test, misha@example.test, dasha@example.test, nikita@example.test');
  console.log('Пароль всех демонстрационных аккаунтов: '+passwords);
} finally {
  await app.close();
}
