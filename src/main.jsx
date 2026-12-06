import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation} from 'react-router-dom';
import {Bell, Gift, Home, KeyRound, Menu, UserRound, UsersRound, Volume2, VolumeX} from 'lucide-react';
import {api} from './api.js';
import {Auth, DeleteAccount, Mailbox, Verify} from './Auth.jsx';
import {Notifications, Profile} from './Account.jsx';
import {Chat, CreateRoom, Exclusions, JoinRoom, Recipient, Room, Rooms, Wishlist} from './Rooms.jsx';
import './style.css';

function Entry({user}) {
  return <section className="landing">
    <div className="landing-copy">
      <div className="landing-title"><h1>Тайный<br className="mobile-break" /> Санта</h1><p>Создай рождественскую комнату, пригласи друзей и обменяйтесь подарками.</p></div>
      <div className="landing-actions">
        <Link className="button" to={user ? '/rooms/new' : '/register'}>{user ? 'Создать комнату' : 'Зарегистрироваться'}</Link>
        <Link className="button secondary" to={user ? '/my-rooms' : '/login'}>{user ? 'Мои группы' : 'Войти'}</Link>
      </div>
      <Link className="invite-callout" to="/join"><KeyRound size={20} aria-hidden /> Вступить по приглашению</Link>
    </div>
    <div className="landing-art"><img alt="" src="/art/giftwrap-santa.png" /></div>
  </section>;
}

function MainMenu() {
  return <section className="menu-scene">
    <h1 className="page-title">Главное меню</h1>
    <div className="menu-links">
      <Link to="/profile"><UserRound size={24} /> <span><strong>Профиль</strong><small>Имя, аватар и настройки аккаунта</small></span></Link>
      <Link to="/rooms"><Home size={24} /> <span><strong>Главная страница</strong><small>Найти, создать комнату или вступить</small></span></Link>
      <Link to="/my-rooms"><UsersRound size={24} /> <span><strong>Мои группы</strong><small>Комнаты, в которых ты участвуешь</small></span></Link>
    </div>
  </section>;
}

function RequireAuth({user,children}) {
  const route=useLocation();
  return user ? children : <Navigate replace to={'/login?next=' + encodeURIComponent(route.pathname + route.search)} />;
}

function App() {
  const [session,setSession] = useState({loading:true,user:null,error:null});
  const musicRef = useRef(null);
  const [musicPlaying, setMusicPlaying] = useState(false);

  function startMusic() {
    const audio = musicRef.current;
    if (!audio) return;
    audio.volume = 0.35;
    audio.play()
      .then(() => setMusicPlaying(true))
      .catch(() => setMusicPlaying(false));
  }

  function stopMusic() {
    musicRef.current?.pause();
    setMusicPlaying(false);
  }
  const route = useLocation();
  const setUser = user => setSession({loading:false,user,error:null});
  async function loadUser() {
    setSession(prev=>({...prev,loading:true,error:null}));
    try {setUser((await api('/me')).user);}
    catch(err) {setSession({loading:false,user:null,error:err.message});}
  }
  useEffect(() => {void loadUser();}, []);
  async function logout() {
    await api('/auth/logout',{method:'POST'});
    setUser(null);
  }
  const {loading,user,error} = session;
  const locked = child => <RequireAuth user={user}>{child}</RequireAuth>;
  return <div className={'app' + (user ? ' signed-in' : '')}>
    <a className="skip" href="#content">Перейти к содержимому</a>
    <audio ref={musicRef} src="/christmas-music.mp3" loop preload="none" />
    <header className="site-header"><div className="header-inner">
      <Link className="brand" to={user?'/rooms':'/'}><span className="brand-mark"><Gift size={20} aria-hidden /></span> Тайный Санта</Link>
      {user ? <div className="header-actions">
        <button
          className="icon-button"
          type="button"
          aria-label={musicPlaying ? 'Выключить музыку' : 'Включить музыку'}
          title={musicPlaying ? 'Выключить музыку' : 'Включить музыку'}
          onClick={musicPlaying ? stopMusic : startMusic}
        >
          {musicPlaying ? <Volume2 size={20} /> : <VolumeX size={20} />}
        </button>
        <Link className="icon-button" aria-label="Уведомления" to="/notifications"><Bell size={20}/></Link>
        <Link className="icon-button" aria-label="Главное меню" to="/menu"><Menu size={23}/></Link>
      </div> : !loading && route.pathname !== '/login' && <Link className="header-login" to="/login">Войти</Link>}
    </div></header>
    <main id="content" className="content">
      {loading ? <p className="notice" role="status">Загрузка…</p> : error ? <div className="card stack"><p role="alert">{error}</p><button className="button" onClick={loadUser}>Повторить</button></div> :
        <Routes>
          <Route path="/" element={user ? <Navigate to="/rooms" replace /> : <Entry />} />
          <Route path="/login" element={<Auth key="login" mode="login" user={user} setUser={setUser} startMusic={startMusic} stopMusic={stopMusic}/>} />
          <Route path="/register" element={<Auth key="register" mode="register" user={user} setUser={setUser}/>} />
          <Route path="/forgot" element={<Auth key="forgot" mode="forgot" user={user} setUser={setUser}/>} />
          <Route path="/reset" element={<Auth key="reset" mode="reset" user={user} setUser={setUser}/>} />
          <Route path="/verify" element={<Verify setUser={setUser}/>} />
          <Route path="/delete-account" element={<DeleteAccount user={user} setUser={setUser}/>} />
          <Route path="/mailbox" element={<Mailbox/>} />
          <Route path="/join" element={<JoinRoom user={user}/>} />
          <Route path="/join/:invite" element={<JoinRoom user={user}/>} />
          <Route path="/menu" element={locked(<MainMenu/>)} />
          <Route path="/rooms" element={locked(<Rooms user={user}/>)} />
          <Route path="/my-rooms" element={locked(<Rooms user={user} mine/>)} />
          <Route path="/rooms/new" element={locked(<CreateRoom user={user}/>)} />
          <Route path="/rooms/:id" element={locked(<Room user={user}/>)} />
          <Route path="/rooms/:id/wishlist" element={locked(<Wishlist user={user}/>)} />
          <Route path="/rooms/:id/recipient" element={locked(<Recipient user={user}/>)} />
          <Route path="/rooms/:id/chat/:side" element={locked(<Chat user={user}/>)} />
          <Route path="/rooms/:id/exclusions" element={locked(<Exclusions user={user}/>)} />
          <Route path="/profile" element={locked(<Profile user={user} setUser={setUser} logout={logout}/>)} />
          <Route path="/notifications" element={locked(<Notifications/>)} />
          <Route path="*" element={<div className="card stack"><h1>Страница не найдена</h1><Link to="/">Вернуться на главную</Link></div>} />
        </Routes>}
    </main>
    {user && <nav className="bottom-nav" aria-label="Основные разделы">
      <NavLink to="/rooms" end><Home size={20} aria-hidden />Главная</NavLink>
      <NavLink to="/my-rooms"><UsersRound size={20} aria-hidden />Мои группы</NavLink>
      <NavLink to="/profile"><UserRound size={20} aria-hidden />Профиль</NavLink>
    </nav>}
  </div>;
}
createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
