import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.mjs';
import { makeRooms } from './rooms.mjs';
import { DAY, iso } from './http.mjs';

test('takes one reminder snapshot when the room enters its last 24 hours', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let time = Date.UTC(2026,11,15,12);
  const drawAt = time + 2 * DAY;
  const mail = [];
  const rooms = makeRooms(db,{ queue:item => mail.push(item) },{ now:()=>time });
  for (const id of [1,2,3]) {
    db.run('INSERT INTO users(id,email,name,verified_at) VALUES (?,?,?,?)',id,'user'+id+'@example.test','User '+id,time);
  }
  const {room}=rooms.create({id:1},{name:'Гирлянда',budget:1500,drawAt:iso(drawAt),deliveryAt:iso(drawAt+3*DAY)});
  rooms.join({id:2},{code:room.code});
  rooms.join({id:3},{code:room.code});
  rooms.saveWishlist({id:1},room.id,{items:[{title:'Подарок'}],avoid:''});
  rooms.saveWishlist({id:3},room.id,{items:[],avoid:'Без сахара'});

  time = drawAt-DAY-1;
  rooms.runScheduled(time);
  assert.equal(mail.length,0);
  time++;
  rooms.runScheduled(time);
  assert.deepEqual(mail.map(item=>item.user.id),[2]);

  // A later edit must not cause a second room-wide reminder wave.
  rooms.saveWishlist({id:1},room.id,{items:[],avoid:''});
  rooms.runScheduled(++time);
  assert.deepEqual(mail.map(item=>item.user.id),[2]);
  assert.equal(rooms.view({id:1},room.id).room.status,'scheduled');

  time = drawAt;
  rooms.runScheduled(time);
  const finalRoom = rooms.view({id:1},room.id).room;
  assert.equal(finalRoom.status,'active');
  assert.equal(finalRoom.progress.total,3);
  assert.ok(finalRoom.outgoing.recipient.id!==1);
});
