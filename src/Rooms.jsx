import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from './api.js';
import './Rooms.css';

const stages = {
  scheduled: 'Жеребьёвка запланирована',
  active: 'Обмен идёт',
  completed: 'Обмен завершён',
  incomplete: 'Срок вручения прошёл',
  cancelled: 'Обмен отменён',
  blocked: 'Нужны изменения'
};

const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
});
const timeFormat = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });
const rubles = new Intl.NumberFormat('ru', {
  style: 'currency', currency: 'KZT', maximumFractionDigits: 2
});
const dateText = value => value ? dateFormat.format(new Date(value)) : '—';
const roomUrl = id => '/rooms/' + encodeURIComponent(id);
const hasWishes = list => Boolean(list?.items?.length || list?.avoid?.trim());

function useResource(path, interval = 0) {
  const [result, setResult] = useState({ path: null });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let active = true;
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const data = await api(path, { signal: controller.signal });
        if (active) setResult({ path, data });
      } catch (error) {
        if (active) setResult(previous => ({
          path, error,
          data: previous.path === path && ![401, 403, 404].includes(error.status) ? previous.data : undefined
        }));
      } finally {
        pending = false;
      }
    }
    load();
    const timer = interval ? setInterval(() => {
      if (!document.hidden) load();
    }, interval) : null;
    return () => {
      active = false;
      controller.abort();
      if (timer !== null) clearInterval(timer);
    };
  }, [path, interval, revision]);
  return {
    ...(result.path === path ? result : {}),
    reload: () => setRevision(value => value + 1)
  };
}

function useAction() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function run(task) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      return await task();
    } catch (failure) {
      setError(failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function Heading({ title, children, back }) {
  return <header className="room-heading">
    {back && <Link className="inline-back" to={back}>← Назад в комнату</Link>}
    <h1 className="page-title">{title}</h1>
    {children && <p className="page-subtitle">{children}</p>}
  </header>;
}

function Notice({ tone, children }) {
  return <div className={'notice' + (tone ? ' ' + tone : '')} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

function ErrorMessage({ error }) {
  return error ? <Notice tone="error">{error.message}</Notice> : null;
}

function Unavailable({ error, reload }) {
  if (!error) return <p className="notice" role="status">Загрузка…</p>;
  return <div className="stack">
    <ErrorMessage error={error} />
    <button className="button secondary" onClick={reload}>Повторить</button>
  </div>;
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function RoomAvatar({ person }) {
  const initials = person.name?.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '✦';
  return person.avatar
    ? <img className="avatar" src={person.avatar} alt="" referrerPolicy="no-referrer" />
    : <span className="avatar" aria-hidden="true">{initials}</span>;
}

function RoomFacts({ room }) {
  return <dl className="room-facts">
    <div><dt>Бюджет подарка</dt><dd>{rubles.format(room.budget)}</dd></div>
    <div><dt>Жеребьёвка</dt><dd>{dateText(room.drawAt)}</dd></div>
    <div><dt>Вручение</dt><dd>{dateText(room.deliveryAt)}</dd></div>
  </dl>;
}

export function Rooms({ mine = false }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const resource = useResource('/rooms?' + new URLSearchParams({ ...(mine ? { mine: '1' } : {}), q: query }));
  return <div className="stack">
    <Heading title={mine ? 'Мои группы' : 'Комнаты'}>
      {mine ? 'Твои обмены подарками.' : 'Найди комнату или начни свой обмен.'}
    </Heading>
    <div className="actions">
      <Link to="/rooms/new" className="button">Создать комнату</Link>
      <Link to="/join" className="button secondary">Вступить по коду</Link>
    </div>
    <form className="card stack room-search" role="search" onSubmit={event => {
      event.preventDefault();
      const next = search.trim();
      if (query === next) resource.reload();
      setQuery(next);
    }}>
      <Field label="Поиск комнаты">
        <input type="search" placeholder="Название или организатор" value={search} maxLength={100}
          onChange={event => {
            setSearch(event.target.value);
            if (!event.target.value) setQuery('');
          }} />
      </Field>
      <button className="button secondary" type="submit">Найти</button>
    </form>
    {resource.data ? <>
      <ErrorMessage error={resource.error} />
      {resource.data.rooms.length ? <ul className="room-list">
        {resource.data.rooms.map(room => <li key={room.id}>
          <Link className="room-card card" to={roomUrl(room.id)}>
            <div className="row room-card-title"><h2>{room.name}</h2><span aria-hidden="true">→</span></div>
            <p className="muted">{room.organizerName} · {room.memberCount} участн.</p>
            <span className="pill">{stages[room.status] || stages.scheduled}</span>
            <p className="muted">Вручение {dateText(room.deliveryAt)}</p>
          </Link>
        </li>)}
      </ul> : <div className="card empty">{query ? 'По этому запросу ничего не найдено.' : 'Здесь пока нет комнат.'}</div>}
    </> : <Unavailable {...resource} />}
  </div>;
}

function defaultDate(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(19, 0, 0, 0);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function CreateRoom() {
  const action = useAction();
  const navigate = useNavigate();
  const [drawAt, setDrawAt] = useState(() => defaultDate(2));
  const [deliveryAt, setDeliveryAt] = useState(() => defaultDate(9));
  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    action.run(async () => {
      const draw = new Date(drawAt);
      const delivery = new Date(deliveryAt);
      if (!Number.isFinite(draw.getTime()) || !Number.isFinite(delivery.getTime()) || draw <= new Date() || delivery <= draw) {
        throw new Error('Жеребьёвка должна быть в будущем, а вручение — после жеребьёвки.');
      }
      const { room } = await api('/rooms', { method: 'POST', body: {
        name: data.get('name').trim(),
        budget: Number(data.get('budget')),
        drawAt: draw.toISOString(),
        deliveryAt: delivery.toISOString()
      } });
      navigate(roomUrl(room.id));
    });
  }
  return <div className="stack">
    <Heading title="Создать комнату">Выбери бюджет и даты обмена подарками.</Heading>
    <form className="card stack" onSubmit={submit}>
      <Field label="Название комнаты">
        <input name="name" required maxLength={80} placeholder="Снежный вечер" />
      </Field>
      <Field label="Бюджет подарка">
        <input name="budget" type="number" min="1" max="10000000" step="0.01" required placeholder="1500" />
      </Field>
      <Field label="Дата и время жеребьёвки">
        <input type="datetime-local" value={drawAt} onChange={event => setDrawAt(event.target.value)} required />
      </Field>
      <Field label="Дата и время вручения">
        <input type="datetime-local" value={deliveryAt} onChange={event => setDeliveryAt(event.target.value)} required />
      </Field>
      <Notice>
        <strong>Автоматическая жеребьёвка</strong>
        <p>За день система отправит письмо только участникам с пустым вишлистом. В выбранную дату состоится жеребьёвка. Если пожеланий нет, даритель увидит пустой список.</p>
      </Notice>
      <ErrorMessage error={action.error} />
      <button className="button" disabled={action.busy} type="submit">
        {action.busy ? 'Создаём комнату…' : 'Создать комнату'}
      </button>
    </form>
  </div>;
}

export function JoinRoom({ user }) {
  const { invite } = useParams();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const query = useResource(invite ? '/invites/' + encodeURIComponent(invite) : null);
  const action = useAction();
  const [code, setCode] = useState('');
  const codeInput = useRef(null);
  const next = encodeURIComponent(pathname + search);
  const validInvite = Boolean(invite && query.data?.room);
  async function join(body) {
    const success = await action.run(async () => {
      const { room } = await api('/rooms/join', {
        method: 'POST', body
      });
      navigate(roomUrl(room.id), { replace: true });
      return true;
    });
    if (!success && body.code) codeInput.current?.focus();
  }
  return <div className="stack">
    <Heading title={query.data?.room?.name || 'Вступить в комнату'}>
      {invite ? 'Тебя пригласили на рождественский обмен.' : 'Попроси четырёхзначный код у организатора.'}
    </Heading>
    {invite && !query.data && !query.error && <p className="notice" role="status">Проверяем приглашение…</p>}
    <ErrorMessage error={query.error} />
    {!user ? <div className="card stack">
      <p>Войди или зарегистрируйся, чтобы присоединиться. После входа откроется это же приглашение.</p>
      <Link to={'/login?next=' + next} className="button">Войти</Link>
      <Link to={'/register?next=' + next} className="button secondary">Создать аккаунт</Link>
    </div> : <>
      {validInvite && <button className="button" disabled={action.busy} onClick={() => join({ invite })}>Принять приглашение</button>}
      <form className="card stack" onSubmit={event => {
        event.preventDefault();
        join(validInvite ? { code, invite } : { code });
      }}>
        <Field label="Код комнаты">
          <input ref={codeInput} className="room-code-input" inputMode="numeric"
            autoComplete="off" maxLength={4} pattern="[0-9]{4}" required value={code}
            placeholder="0000" onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 4))} />
        </Field>
        <button className={'button' + (validInvite ? ' secondary' : '')} type="submit" disabled={action.busy || code.length !== 4}>
          {action.busy ? 'Проверяем…' : action.error ? 'Повторить ввод' : 'Вступить по коду'}
        </button>
      </form>
      <ErrorMessage error={action.error} />
    </>}
  </div>;
}

function Invite({ room }) {
  const [qr, setQr] = useState('');
  const [feedback, setFeedback] = useState('');
  const input = useRef(null);
  const link = window.location.origin + '/join/' + encodeURIComponent(room.invite);
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(link, { width: 192, margin: 3 }).then(result => {
      if (active) setQr(result);
    }).catch(() => {
      if (active) setFeedback('Ссылку можно скопировать из поля.');
    });
    return () => { active = false; };
  }, [link]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setFeedback('Ссылка скопирована.');
    } catch {
      input.current?.focus();
      input.current?.select();
      setFeedback('Скопируй выделенную ссылку.');
    }
  }
  return <details className="card invitation-card">
    <summary>Пригласить участников</summary>
    <div className="stack invitation-body">
      <p className="muted">Код комнаты <strong className="invite-code">{room.code}</strong></p>
      {qr && <img className="invite-qr" width="160" height="160" src={qr} alt="QR-код приглашения" />}
      <Field label="Ссылка на приглашение"><input ref={input} value={link} readOnly /></Field>
      <button className="button secondary" onClick={copy}>Скопировать ссылку</button>
      {feedback && <p role="status" className="muted">{feedback}</p>}
    </div>
  </details>;
}

function RoomRoster({ room, user, busy, removeMember }) {
  if (!room.members?.length) return null;

  const canRemove = room.isOrganizer && ['scheduled', 'blocked'].includes(room.status);

  return <section className="card stack">
    <h2>Участники <span className="pill">{room.memberCount}</span></h2>
    <ul className="room-roster">
      {room.members.map(person => <li className="row" key={person.id}>
        <RoomAvatar person={person} />
        <strong>{person.name}{person.id === user?.id ? ' · Ты' : ''}</strong>
        {canRemove && person.id !== user?.id &&
          <button className="button danger small" disabled={busy} onClick={() => {
            if (window.confirm(`Удалить ${person.name} из комнаты? Участник не сможет вступить снова по этой ссылке или коду.`)) {
              removeMember(person.id);
            }
          }}>Удалить</button>}
      </li>)}
    </ul>
  </section>;
}

function ExchangeProgress({ progress }) {
  return <section className="card stack">
    <h2>Общий прогресс</h2>
    <div className="room-progress">
      <label>Подарки куплены <strong>{progress.bought} из {progress.total}</strong>
        <progress value={progress.bought} max={progress.total || 1} />
      </label>
      <label>Подарки получены <strong>{progress.received} из {progress.total}</strong>
        <progress value={progress.received} max={progress.total || 1} />
      </label>
    </div>
  </section>;
}

function ExchangeLinks({ room, url, busy, perform }) {
  if (!room.outgoing && !room.incoming) return null;
  return <section className="card stack">
    <h2>Мой обмен</h2>
    {room.outgoing && <>
      <Link className="button" to={url + '/recipient'}>Мой получатель</Link>
      <Link className="button secondary" to={url + '/chat/outgoing'}>Написать получателю</Link>
    </>}
    {room.incoming && <Link className="button secondary" to={url + '/chat/incoming'}>Написать Тайному Санте</Link>}
    {room.incoming?.received && <Notice tone="success">Ты отметил получение подарка.</Notice>}
    {room.incoming && !room.incoming.received && room.status === 'active' &&
      <button className="button secondary" disabled={busy} onClick={() => perform('/received')}>Подарок получен</button>}
  </section>;
}

function Reveal({ room, busy, perform }) {
  if (room.revealedPairs?.length) return <section className="card stack">
    <h2>Кто кому дарил</h2>
    <p className="muted">Большинство участников проголосовало за раскрытие пар.</p>
    <ul className="reveal-pairs">
      {room.revealedPairs.map(({ giver, recipient }) => <li key={giver.id}>{giver.name} <span aria-label="дарил">→</span> {recipient.name}</li>)}
    </ul>
  </section>;
  if (!room.canReveal) return null;
  return <section className="card stack">
    <h2>Показать пары?</h2>
    <p>Список откроется проголосовавшим "за", когда таких голосов станет больше половины всех участников.</p>
    {room.myVote == null ? <>
      <button className="button" disabled={busy} onClick={() => perform('/vote', { agree: true })}>Раскрыть пары</button>
      <button className="button secondary" disabled={busy} onClick={() => perform('/vote', { agree: false })}>Оставить в тайне</button>
    </> : <p className="muted">
      {room.myVote ? 'Твой голос учтён. Список откроется, когда "за" проголосует большинство.' : 'Твой голос учтён. Ты выбрал сохранить тайну.'}
    </p>}
  </section>;
}

export function Room({ user }) {
  const { id } = useParams();
  const url = roomUrl(id);
  const resource = useResource(url, 8000);
  const action = useAction();
  const room = resource.data?.room;
  function perform(path, body) {
    action.run(async () => {
      await api(url + path, { method: 'POST', body });
      resource.reload();
    });
  }
  if (!room) return <Unavailable {...resource} />;
  const isPending = ['scheduled', 'blocked'].includes(room.status);
  const progress = room.progress;
  return <div className="stack">
    <section className="room-hero card stack">
      <div className="row room-card-title">
        <span className="pill">{stages[room.status] || stages.scheduled}</span>
        {room.isOrganizer && <span className="pill">Ты организатор</span>}
      </div>
      <h1>{room.name}</h1>
      <RoomFacts room={room} />
    </section>
    <ErrorMessage error={resource.error} />
    <ErrorMessage error={action.error} />
    {!room.isMember ? <section className="card stack">
      <h2>Обмен подарками</h2>
      <p>Организатор: {room.organizerName}. В комнате {room.memberCount} участн.</p>
      {room.status === 'scheduled' && <Link className="button" to="/join">Вступить по коду</Link>}
    </section> : <>
      {room.drawError && <Notice tone="error">{room.drawError}</Notice>}
      {isPending && <>
        <Notice><strong>Система распределит пары в назначенную дату.</strong>
          <p>За день письмо получат только участники с пустым вишлистом. Пустые списки тоже участвуют в обмене.</p>
        </Notice>
        {room.isOrganizer && room.code && room.invite && <Invite room={room} />}
        <Link className="button" to={url + '/wishlist'}>Мой вишлист</Link>
        {room.isOrganizer && <Link className="button secondary" to={url + '/exclusions'}>Исключения для жеребьёвки</Link>}
      </>}
      <RoomRoster room={room} user={user} busy={action.busy} removeMember={memberId => {
        action.run(async () => {
          await api(url + '/members/' + memberId, { method: 'DELETE' });
          resource.reload();
        });
      }} />
      <ExchangeLinks room={room} url={url} busy={action.busy} perform={perform} />
      {room.isOrganizer && progress && <ExchangeProgress progress={progress} />}
      {room.isOrganizer && isPending &&
        <button className="button secondary" disabled={action.busy} onClick={() => {
          if (window.confirm('Провести жеребьёвку сейчас? После распределения новые участники не смогут вступить в комнату.')) {
            perform('/draw-now');
          }
        }}>Провести жеребьёвку сейчас</button>}

      {room.isOrganizer && room.status === 'active' &&
        <button className="button secondary" disabled={action.busy} onClick={() => {
          if (window.confirm('Завершить обмен сейчас? Если не все отметили получение, обмен будет помечен как незавершённый.')) {
            perform('/finish');
          }
        }}>Завершить обмен сейчас</button>}

      <Reveal room={room} busy={action.busy} perform={perform} />

      {room.isOrganizer && isPending &&
        <button className="button danger" disabled={action.busy} onClick={() => {
          if (window.confirm('Отменить обмен в этой комнате?')) perform('/cancel');
        }}>Отменить обмен</button>}
    </>}
  </div>;
}

function WishListDisplay({ wishlist }) {
  return <section className="card stack">
    <h2>Вишлист</h2>
    {!hasWishes(wishlist) && <p className="muted">Вишлист пуст. Можно выбрать подарок самостоятельно или уточнить пожелания в чате.</p>}
    {wishlist?.items?.length > 0 && <ul className="wish-items">
      {wishlist.items.map((item, index) => <li key={item.id ?? index}>
        <strong>{item.title}</strong>
        {item.comment && <p>{item.comment}</p>}
        {/^https?:\/\//i.test(item.url ?? '') &&
          <a href={item.url} target="_blank" rel="noopener noreferrer">Посмотреть подарок ↗</a>}
      </li>)}
    </ul>}
    {wishlist?.avoid && <div className="notice"><strong>Что не дарить</strong><p>{wishlist.avoid}</p></div>}
  </section>;
}

function EditWishlist({ room, url }) {
  const [items, setItems] = useState(() => (room.wishlist?.items || []).map((item, index) => ({
    key: index, title: item.title || '', comment: item.comment || '', url: item.url || ''
  })));
  const [avoid, setAvoid] = useState(room.wishlist?.avoid || '');
  const [saved, setSaved] = useState(false);
  const nextKey = useRef(items.length);
  const action = useAction();
  function change(key, field, value) {
    setItems(current => current.map(item => item.key === key ? { ...item, [field]: value } : item));
    setSaved(false);
  }
  return <form className="card stack wishlist-form" onSubmit={event => {
    event.preventDefault();
    action.run(async () => {
      await api(url + '/wishlist', { method: 'PUT', body: {
        items: items.map(({ title, comment, url: link }) => ({ title: title.trim(), comment: comment.trim(), url: link.trim() })),
        avoid: avoid.trim()
      } });
      setSaved(true);
    });
  }}>
    {items.map((item, index) => <fieldset className="stack wish-edit-item" key={item.key} disabled={action.busy}>
      <legend>Желание {index + 1}</legend>
      <Field label="Название"><input required maxLength={120} value={item.title}
        onChange={event => change(item.key, 'title', event.target.value)} /></Field>
      <Field label="Комментарий"><textarea rows={2} maxLength={500} value={item.comment}
        onChange={event => change(item.key, 'comment', event.target.value)} /></Field>
      <Field label="Ссылка"><input type="url" maxLength={1000} placeholder="https://…" value={item.url}
        onChange={event => change(item.key, 'url', event.target.value)} /></Field>
      <button className="button secondary small" type="button" onClick={() => {
        setItems(current => current.filter(entry => entry.key !== item.key));
        setSaved(false);
      }}>Удалить желание {index + 1}</button>
    </fieldset>)}
    {!items.length && <p className="muted">В списке пока нет пожеланий.</p>}
    <button className="button secondary" type="button" disabled={items.length >= 20 || action.busy} onClick={() => {
      const key = nextKey.current++;
      setItems(current => [...current, { key, title: '', comment: '', url: '' }]);
      setSaved(false);
    }}>Добавить желание</button>
    <Field label="Что не дарить"><textarea value={avoid} rows={3} maxLength={500} disabled={action.busy}
      onChange={event => { setAvoid(event.target.value); setSaved(false); }} /></Field>
    <ErrorMessage error={action.error} />
    {saved && <Notice tone="success">Вишлист сохранён.</Notice>}
    <button type="submit" className="button" disabled={action.busy}>{action.busy ? 'Сохраняем…' : 'Сохранить вишлист'}</button>
  </form>;
}

export function Wishlist() {
  const { id } = useParams();
  const url = roomUrl(id);
  const resource = useResource(url);
  const room = resource.data?.room;
  if (!room) return <Unavailable {...resource} />;
  if (!room.isMember) return <Notice tone="error">Сначала вступи в комнату.</Notice>;
  const editable = ['scheduled', 'blocked'].includes(room.status);
  return <div className="stack">
    <Heading title="Мой вишлист" back={url}>
      {editable ? 'Добавь пожелания до жеребьёвки. Пустой вишлист тоже получит твой даритель.' : 'Твой список пожеланий для этого обмена.'}
    </Heading>
    {editable ? <EditWishlist key={id} room={room} url={url} /> : <WishListDisplay wishlist={room.wishlist} />}
  </div>;
}

export function Recipient() {
  const { id } = useParams();
  const url = roomUrl(id);
  const resource = useResource(url, 8000);
  const action = useAction();
  const room = resource.data?.room;
  if (!room) return <Unavailable {...resource} />;
  if (!room.outgoing) return <div className="stack">
    <Heading title="Мой получатель" back={url} />
    <Notice>Получатель появится после жеребьёвки.</Notice>
  </div>;
  const { recipient, wishlist, bought, received } = room.outgoing;
  return <div className="stack">
    <Heading title="Мой получатель" back={url} />
    <div className="card row recipient-card"><RoomAvatar person={recipient} /><h2>{recipient.name}</h2></div>
    {(recipient.phone || recipient.address) && <div className="card stack">
      {recipient.phone && <p>Телефон: <a href={'tel:' + recipient.phone}>{recipient.phone}</a></p>}
      {recipient.address && <p>Адрес: {recipient.address}</p>}
    </div>}
    {received ? <Notice tone="success">Получатель отметил, что подарок у него.</Notice>
      : bought && <Notice tone="success">Покупка подарка отмечена.</Notice>}
    <WishListDisplay wishlist={wishlist} />
    <ErrorMessage error={action.error} />
    {room.status === 'active' && !bought && <button className="button" disabled={action.busy} onClick={() => {
      action.run(async () => {
        await api(url + '/bought', { method: 'POST' });
        resource.reload();
      });
    }}>Подарок куплен</button>}
    <Link className="button secondary" to={url + '/chat/outgoing'}>Написать получателю</Link>
  </div>;
}

export function Chat() {
  const { id, side } = useParams();
  const url = roomUrl(id);
  const validSide = side === 'incoming' || side === 'outgoing';
  const chatPath = url + '/chat/' + side;
  const room = useResource(validSide ? url : null);
  const resource = useResource(validSide ? chatPath : null, 3000);
  const action = useAction();
  const [text, setText] = useState('');
  const data = resource.data?.messages;
  const thread = useRef(null);
  const follow = useRef(true);
  const messages = data || [];
  const last = messages.at(-1)?.id;
  useEffect(() => {
    if (follow.current && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [last]);
  useEffect(() => {
    setText('');
    follow.current = true;
  }, [chatPath]);
  if (!validSide) return <Notice tone="error">Диалог не найден.</Notice>;
  const incoming = side === 'incoming';
  const title = incoming ? 'Тайный Санта' : room.data?.room?.outgoing?.recipient?.name ?? 'Мой получатель';
  const canWrite = ['active', 'completed', 'incomplete'].includes(room.data?.room?.status);
  return <div className="stack">
    <Heading title={title} back={url}>{incoming ? 'Имя дарителя скрыто.' : 'Получатель видит твои сообщения от Тайного Санты.'}</Heading>
    {data ? <>
      <ErrorMessage error={resource.error} />
      <section ref={thread} className="card room-thread" aria-label="Сообщения" role="log" onScroll={event => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 50;
      }}>
        {!messages.length && <p className="muted">Здесь появятся первые сообщения.</p>}
        <ol className="room-messages">
          {messages.map(message => <li key={message.id} className={message.sender === 'me' ? 'self' : ''}>
            <strong>{message.sender === 'me' ? 'Ты' : title}</strong>
            <p>{message.text}</p>
            <time dateTime={message.createdAt}>{timeFormat.format(new Date(message.createdAt))}</time>
          </li>)}
        </ol>
      </section>
      {canWrite && <form className="card stack" onSubmit={event => {
        event.preventDefault();
        const value = text.trim();
        if (!value) return;
        action.run(async () => {
          await api(chatPath, { method: 'POST', body: { text: value } });
          setText('');
          follow.current = true;
          resource.reload();
        });
      }}>
        <Field label="Написать сообщение">
          <textarea rows={2} maxLength={1000} value={text} disabled={action.busy} onChange={event => setText(event.target.value)} required />
        </Field>
        <ErrorMessage error={action.error} />
        <button className="button" type="submit" disabled={action.busy || !text.trim()}>Отправить</button>
      </form>}
    </> : <Unavailable {...resource} />}
  </div>;
}

function EditExclusions({ room, url }) {
  const members = room.members || [];
  const [pairs, setPairs] = useState(room.exclusions || []);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const same = (a, b) => String(a) === String(b);
  const person = id => members.find(member => same(member.id, id));
  const existing = pairs.some(({ a, b }) => (
    (same(first, a) && same(second, b)) || (same(first, b) && same(second, a))
  ));
  return <div className="card stack">
    <Field label="Первый участник"><select value={first} disabled={action.busy} onChange={event => {
      const value = event.target.value;
      setFirst(value);
      if (same(value, second)) setSecond('');
    }}>
      <option value="">Выбери участника</option>
      {members.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
    </select></Field>
    <Field label="Второй участник"><select value={second} disabled={action.busy} onChange={event => setSecond(event.target.value)}>
      <option value="">Выбери участника</option>
      {members.filter(person => !same(person.id, first)).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
    </select></Field>
    <button className="button secondary" disabled={action.busy || !first || !second || same(first, second) || existing}
      onClick={() => {
        setPairs(current => [...current, { a: person(first).id, b: person(second).id }]);
        setFirst('');
        setSecond('');
        setSaved(false);
      }}>Добавить исключение</button>
    {pairs.length > 0 && <ul className="room-roster">
      {pairs.map(({ a, b }, index) => <li className="row" key={[a, b].join(':')}>
        <span>{person(a)?.name} и {person(b)?.name}</span>
        <button className="button secondary small" disabled={action.busy} aria-label={'Удалить исключение ' + (index + 1)} onClick={() => {
          setPairs(current => current.filter((_, position) => position !== index));
          setSaved(false);
        }}>Удалить</button>
      </li>)}
    </ul>}
    <ErrorMessage error={action.error} />
    {saved && <Notice tone="success">Исключения сохранены.</Notice>}
    <button className="button" disabled={action.busy} onClick={() => {
      action.run(async () => {
        await api(url + '/exclusions', { method: 'PUT', body: { exclusions: pairs } });
        setSaved(true);
      });
    }}>Сохранить исключения</button>
  </div>;
}

export function Exclusions() {
  const { id } = useParams();
  const url = roomUrl(id);
  const resource = useResource(url);
  const room = resource.data?.room;
  if (!room) return <Unavailable {...resource} />;
  return <div className="stack">
    <Heading title="Исключения" back={url}>Выбери участников, которые не должны дарить друг другу.</Heading>
    {room.isOrganizer && ['scheduled', 'blocked'].includes(room.status)
      ? <EditExclusions key={id} room={room} url={url} />
      : <Notice>Настройка исключений доступна организатору перед жеребьёвкой.</Notice>}
  </div>;
}
