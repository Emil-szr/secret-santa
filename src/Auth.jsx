import {useEffect, useRef, useState} from 'react';
import {Link, Navigate, useLocation, useNavigate, useSearchParams} from 'react-router-dom';
import {CircleCheck, Gift, Mail, ShieldCheck} from 'lucide-react';
import {api, localPath} from './api.js';

const nextKey = 'santa:return-after-auth';
export const isLocal = ['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);

function rememberNext(value) {
  const valid = localPath(value);
  if (valid) localStorage.setItem(nextKey, valid);
  return valid || localPath(localStorage.getItem(nextKey)) || '/rooms';
}
function nextQuery(next) {
  return next ? '?next=' + encodeURIComponent(next) : '';
}

export function Auth({mode, user, setUser, startMusic, stopMusic}) {
  const [params] = useSearchParams();
  const next = localPath(params.get('next'));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [email, setEmail] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const signUp = mode === 'register';
  const reset = mode === 'reset';
  const forgot = mode === 'forgot';
  const token = params.get('token');
  if (user && !reset) return <Navigate to={next || '/rooms'} replace />;
  const heading = signUp ? 'Создать аккаунт' : reset ? 'Новый пароль' : forgot ? 'Восстановить пароль' : 'Вход';

  async function submit(event) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget).entries());
    setPending(true);
    setError('');
    if (mode === 'login') startMusic();
    try {
      if (reset) {
        await api('/auth/reset', {method:'POST', body:{token,password:form.password}});
        setUser(null);
        navigate('/login', {replace:true, state:{reset:true}});
      } else if (forgot || signUp) {
        rememberNext(next);
        await api('/auth/' + (forgot ? 'forgot' : 'register'), {method:'POST', body:form});
        setSent(forgot ? 'Если аккаунт существует, письмо со ссылкой для сброса уже отправлено.' : 'Аккаунт создан. Теперь войди с указанной почтой и паролем.');
      } else {
        const {user: loggedIn} = await api('/auth/login', {method:'POST', body:form});
        const destination = rememberNext(next);
        localStorage.removeItem(nextKey);
        setUser(loggedIn);
        navigate(destination, {replace:true});
      }
    } catch (err) {
      setError(err.message);
      if (mode === 'login') stopMusic();
    } finally {setPending(false);}
  }

  if (sent) return <div className="card auth-card stack">
    <Mail className="accent-icon" />
    <h1 className="page-title">Проверь почту</h1>
    <p>{sent}</p>
    <p className="muted">{email}</p>
    {isLocal && <Link className="button secondary" to={'/mailbox?email=' + encodeURIComponent(email)}>Открыть локальную почту</Link>}
    <Link to={'/login' + nextQuery(next)}>На экран входа</Link>
  </div>;

  return <section className="card auth-card stack">
    <Gift className="accent-icon" />
    <h1 className="page-title">{heading}</h1>
    {location.state?.reset && <p className="notice success">Пароль обновлён. Войди с новым паролем.</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {reset && !token ? <p className="notice error">Открой ссылку из письма для сброса пароля.</p> :
      <form className="stack" onSubmit={submit}>
        {signUp && <label className="field">Как тебя зовут<input name="name" autoComplete="name" required maxLength={60} /></label>}
        {!reset && <label className="field">Электронная почта<input type="email" name="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required maxLength={254} /></label>}
        {!forgot && <label className="field">Пароль<input name="password" type="password" autoComplete={signUp || reset ? 'new-password' : 'current-password'} required minLength={signUp || reset ? 8 : undefined} maxLength={128} /></label>}
        {signUp && <p className="muted">Используй не менее восьми символов.</p>}
        <button className="button" disabled={pending}>{pending ? 'Подожди…' : signUp ? 'Зарегистрироваться' : forgot ? 'Отправить ссылку' : reset ? 'Сохранить пароль' : 'Войти'}</button>
      </form>}
    {mode === 'login' && <><Link to={'/forgot' + nextQuery(next)}>Забыли пароль?</Link><Link to={'/register' + nextQuery(next)}>Создать аккаунт</Link></>}
    {mode !== 'login' && <Link to={'/login' + nextQuery(next)}>Вернуться ко входу</Link>}
  </section>;
}

export function Verify({setUser}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const started = useRef(false);
  const token = params.get('token');
  useEffect(() => {
    if (started.current || !token) return;
    started.current = true;
    api('/auth/verify', {method:'POST', body:{token}}).then(async data => {
      const current = data.user || (await api('/me')).user;
      const next = rememberNext(params.get('next'));
      localStorage.removeItem(nextKey);
      setUser(current);
      navigate(current ? next : '/login' + nextQuery(next), {replace:true, state:{verified:true}});
    }).catch(err => setError(err.message));
  }, [token, params, navigate, setUser]);
  return <section className="card auth-card stack">
    <ShieldCheck className="accent-icon" />
    <h1 className="page-title">Подтверждение почты</h1>
    {!token || error ? <><p className="notice error" role="alert">{error || 'Открой ссылку из письма.'}</p><Link to="/login">На экран входа</Link></> : <p role="status">Проверяю ссылку…</p>}
  </section>;
}

export function Mailbox() {
  const [params] = useSearchParams();
  const [email,setEmail] = useState(params.get('email') || '');
  const [messages,setMessages] = useState([]);
  const [error,setError] = useState('');
  const [pending,setPending] = useState(false);
  async function load(address) {
    setPending(true);
    setError('');
    setMessages([]);
    try { setMessages((await api('/dev/mail?email=' + encodeURIComponent(address))).messages); }
    catch (err) {setError(err.status === 404 ? 'Этот ящик доступен в локальном режиме. Проверь письма в своём почтовом сервисе.' : err.message);}
    finally {setPending(false);}
  }
  const initialEmail = useRef(params.get('email'));
  useEffect(() => { if (initialEmail.current) void load(initialEmail.current); }, []);
  return <section className="stack page-wrap">
    <div><h1 className="page-title">Локальная почта</h1><p className="page-subtitle">Письма, которые создал сервер на этом устройстве.</p></div>
    <form className="card stack" onSubmit={event => {event.preventDefault(); void load(email);}}>
      <label className="field">Адрес получателя<input type="email" value={email} onChange={event=>setEmail(event.target.value)} required /></label>
      <button className="button" disabled={pending}>{pending ? 'Загрузка…' : 'Показать письма'}</button>
    </form>
    {error && <p className="notice error" role="alert">{error}</p>}
    {messages.map(message=><article key={message.id} className="card stack">
      <h2>{message.subject}</h2><p className="mail-text">{message.text}</p>
      {message.url && <Link className="button secondary" to={mailPath(message.url)}>Открыть ссылку из письма</Link>}
    </article>)}
    {!messages.length && !pending && !error && initialEmail.current && <p className="notice">Письма пока не появились. Нажми «Показать письма» ещё раз.</p>}
  </section>;
}
function mailPath(value) {
  try {
    const url = new URL(value, location.origin);
    return localPath(url.pathname + url.search) || '/';
  } catch {return '/';}
}

export function DeleteAccount({user,setUser}) {
  const [params] = useSearchParams();
  const {pathname,search} = useLocation();
  const [error,setError] = useState('');
  const [pending,setPending] = useState(false);
  const [done,setDone] = useState(false);
  const token = params.get('token');
  async function remove() {
    setPending(true);
    try {
      await api('/me', {method:'DELETE',body:{token}});
      setUser(null);
      setDone(true);
    } catch(err) {setError(err.message);}
    finally {setPending(false);}
  }
  return <section className="card auth-card stack">
    {done && <CircleCheck className="accent-icon" />}
    <h1 className="page-title">{done ? 'Аккаунт удалён' : 'Удалить аккаунт?'}</h1>
    {error && <p className="notice error" role="alert">{error}</p>}
    {!done && token && user && <><p>Это действие удалит данные профиля.</p><button className="button danger" disabled={pending} onClick={remove}>Подтвердить удаление</button></>}
    {!done && token && !user && <Link className="button" to={'/login' + nextQuery(pathname + search)}>Войти для подтверждения</Link>}
    {!done && !token && <p className="notice">Открой ссылку из письма.</p>}
    <Link to={done ? '/' : '/profile'}>Вернуться</Link>
  </section>;
}
