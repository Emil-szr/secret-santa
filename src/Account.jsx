import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Bell, ImagePlus, LogOut, Mail, Trash2, UserRound} from 'lucide-react';
import {api, localPath} from './api.js';
import {isLocal} from './Auth.jsx';

async function avatarData(file) {
  if (!file || !['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 12_000_000) {
    throw new Error('Выбери PNG, JPEG или WebP размером до 12 МБ.');
  }
  const image = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = 224;
  c.height = 224;
  const edge = Math.min(image.width,image.height);
  c.getContext('2d').drawImage(image,(image.width-edge)/2,(image.height-edge)/2,edge,edge,0,0,224,224);
  image.close();
  return c.toDataURL('image/webp',0.84);
}

export function Profile({user,setUser,logout}) {
  const [name,setName] = useState(user.name);
  const [avatar,setAvatar] = useState(user.avatar || '');
  const [phone, setPhone] = useState(user.phone || '');
  const [address, setAddress] = useState(user.address || '');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  const [deleteSent,setDeleteSent] = useState(false);

  async function save(event) {
    event.preventDefault();
    setBusy(true);setError('');setStatus('');
    try {
      const result = await api('/me',{method:'PATCH',body: { name, avatar, phone, address }});
      setUser(result.user);setStatus('Профиль сохранён.');
    } catch (err) {setError(err.message);}
    finally {setBusy(false);}
  }
  async function requestDelete() {
    setBusy(true);setError('');setStatus('');
    try {
      await api('/me/delete-request',{method:'POST',body:{}});
      setDeleteSent(true);
    } catch(err) {setError(err.message);}
    finally {setBusy(false);}
  }

  return <section className="page-wrap stack">
    <h1 className="page-title">Профиль</h1>
    <div className="card profile-banner">
      {avatar ? <img className="avatar large" src={avatar} alt="" /> : <span className="avatar large"><UserRound /></span>}
      <div><h2>{user.name}</h2><p>{user.email}</p></div>
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {status && <p className="notice success" role="status">{status}</p>}
    <form className="card stack" onSubmit={save}>
      <label className="field">Имя<input value={name} onChange={(e)=>setName(e.target.value)} required maxLength={60} /></label>
      <label className="field">Номер телефона
        <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} maxLength={30} autoComplete="tel" />
      </label>
      <label className="field">Адрес для доставки
        <textarea value={address} onChange={e => setAddress(e.target.value)} maxLength={300} autoComplete="street-address" />
      </label>
      <p className="muted">Телефон и адрес увидит участник, который дарит тебе подарок, после жеребьёвки.</p>
      <label className="file-pick">
        <ImagePlus size={19} aria-hidden /> Загрузить аватар
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e=>{
          const file = e.target.files?.[0];
          if (!file) return;
          setError('');
          try {setAvatar(await avatarData(file));} catch(err){setError(err.message || 'Не удалось открыть изображение.');}
        }} />
      </label>
      {avatar && <button className="text-button" type="button" onClick={()=>setAvatar('')}>Убрать аватар</button>}
      <button className="button" disabled={busy}>Сохранить профиль</button>
    </form>
    <div className="card stack">
      <Link to="/notifications" className="button secondary"><Bell size={18} aria-hidden /> Уведомления</Link>
      {isLocal && <Link to={'/mailbox?email=' + encodeURIComponent(user.email)} className="button secondary"><Mail size={18} aria-hidden /> Локальная почта</Link>}
      <button className="button secondary" onClick={async()=>{try{await logout();}catch(err){setError(err.message);}}}><LogOut size={18} aria-hidden /> Выйти</button>
      {deleteSent ? <p className="notice">Ссылка подтверждения отправлена на {user.email}.</p> :
        <button className="text-button danger" disabled={busy} onClick={requestDelete}><Trash2 size={17} aria-hidden /> Удалить аккаунт</button>}
    </div>
  </section>;
}

export function Notifications() {
  const [list,setList] = useState(null);
  const [error,setError] = useState('');
  async function load() {
    try { setList((await api('/notifications')).notifications);setError(''); }
    catch (err) {setError(err.message);}
  }
  useEffect(() => {void load();}, []);
  async function read(id) {
    try {await api('/notifications/read',{method:'POST',body:id ? {id} : {}});await load();}
    catch(err){setError(err.message);}
  }
  return <section className="page-wrap stack">
    <div className="row spread"><h1 className="page-title">Уведомления</h1>
      {!!list?.some(item=>!item.read && !item.readAt) && <button className="button secondary small" onClick={()=>read()}>Прочитать все</button>}
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {list === null && !error && <p className="notice" role="status">Загрузка…</p>}
    {list?.length === 0 && <div className="card empty">Новых уведомлений пока нет.</div>}
    {list?.map(item => <article key={item.id} className="card stack">
      <div className="row spread"><h2>{item.title || item.subject}</h2>{!item.read && !item.readAt && <span className="pill">Новое</span>}</div>
      {(item.body || item.text) && <p>{item.body || item.text}</p>}
      <div className="actions">
        {localPath(item.href || item.url) && <Link to={item.href || item.url} className="button secondary small" onClick={()=>read(item.id)}>Открыть</Link>}
        {!item.read && !item.readAt && <button className="text-button" onClick={()=>read(item.id)}>Прочитано</button>}
      </div>
    </article>)}
  </section>;
}
