// Sign-in screen, and pairing of a phone with the computer.
import { html, useState, useEffect, useRef } from '../preact.js';
import { t } from '../i18n.js';
import { IS_WEB, DEFAULT_SITE, api, IS_NATIVE, IS_EXT, IS_IOS, IS_STANDALONE, ANDROID_APK_URL } from '../env.js';
import { Icon } from '../icons.js';
import { isCancelled, cleanErr, tHtml } from '../tools.js';
import { LangSwitch, Steps, Overlay, CloseButton } from '../components.js';

function LoginCard({ title, intro, error, onLang, expired, onDemo, onOffline, busy, children }) {
  return html`
    <div class="login-wrap">
      <div class="card login-card">
        <div class="row"><div class="brand-logo big">M+</div><span class="grow"></span><${LangSwitch} onLang=${onLang} /></div>
        <h1>${title}</h1>
        <p class="muted" style=${{ margin: 0 }}>${intro}</p>
        ${children}
        ${error && html`<div class="error" role="alert">${error}</div>`}
        <div class="divider">${t('common.or')}</div>
        ${expired
          ? html`<button class="btn block" onClick=${onOffline}>${t('app.offline')}</button>`
          : html`<button class="btn block" onClick=${onDemo} disabled=${busy}><${Icon} name="sparkles" cls="sm" /> ${t('common.demoButton')}</button>`}
        ${(!IS_WEB || expired) && html`<p class="faint small login-privacy"><${Icon} name="lock" cls="sm" /> ${t('login.privacy')}</p>`}
      </div>
    </div>`;
}

export function LoginScreen({ onLoggedIn, expiredAccount, onOffline, onLang }) {
  const [url, setUrl] = useState(() => {
    if (expiredAccount) return expiredAccount.siteUrl;
    try { return localStorage.getItem('lastSite') || DEFAULT_SITE; } catch { return DEFAULT_SITE; }
  });
  const [site, setSite] = useState(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');

  /** Runs an action, showing that it is pending, then its error if any (nothing when the user cancelled it). */
  const attempt = async (setPending, fn) => {
    setError('');
    setPending(true);
    try { await fn(); } catch (e) { setError(isCancelled(e) ? '' : cleanErr(e)); } finally { setPending(false); }
  };
  const check = () => attempt(setBusy, async () => {
    setSite(await api.checkSite(url));
    try { localStorage.setItem('lastSite', url); } catch { /* private browsing */ }
  });
  const login = () => attempt(setWaiting, async () => onLoggedIn(await api.login({ siteUrl: site.siteUrl, siteName: site.siteName, launchUrl: site.launchUrl })));
  const pair = (link) => attempt(setBusy, async () => onLoggedIn(await api.pairWithLink(link)));
  const demo = () => attempt(setBusy, async () => onLoggedIn(await api.startDemo()));

  // Session expired: the address is already known, so the "Sign in" button is prepared right away
  useEffect(() => { if (expiredAccount && !IS_WEB) check(); }, []);

  const card = { error, busy, onLang, onDemo: demo, onOffline, expired: !!expiredAccount };
  if (IS_WEB) return html`<${PhoneLogin} card=${card} onPair=${pair} />`;

  return html`
    <${LoginCard} ...${card} title=${t(expiredAccount ? 'login.expired' : 'login.welcome')} intro=${t(expiredAccount ? 'login.expiredText' : 'app.tagline')}>
      ${!site && html`
        <form onSubmit=${(e) => { e.preventDefault(); check(); }} style=${{ marginTop: '22px' }}>
          <label class="small muted" for="site" style=${{ fontWeight: 600 }}>${t('login.siteLabel')}</label>
          <input id="site" class="input" dir="ltr" type="text" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck=${false} style=${{ marginTop: '6px' }} placeholder="moodle.mon-universite.fr" value=${url} onInput=${(e) => setUrl(e.target.value)} autofocus />
          <button class="btn primary block" style=${{ marginTop: '12px' }} disabled=${busy || !url.trim()}>
            ${busy && html`<${Icon} name="refresh" cls="sm spin" />`} ${t('login.continue')}
          </button>
        </form>`}
      ${site && html`
        <div class="site-preview">
          ${site.logo ? html`<img src=${site.logo} alt="" />` : html`<div class="brand-logo" style=${{ background: 'var(--accent)' }}><${Icon} name="book" /></div>`}
          <div class="grow">
            <div class="align" dir="auto" style=${{ fontWeight: 650 }}>${site.siteName}</div>
            <div class="faint small ellipsis align" dir="ltr">${site.siteUrl}</div>
          </div>
          ${!waiting && html`<button class="btn ghost sm" onClick=${() => { setSite(null); setError(''); }}>${t('login.change')}</button>`}
        </div>
        <${Steps} keys=${[IS_NATIVE ? 'login.step1.native' : IS_EXT ? 'login.step1.ext' : 'login.step1.app', 'login.step2', IS_NATIVE ? 'login.step3.native' : 'login.step3.app']} />
        ${waiting
          ? html`<div class="waiting"><${Icon} name="shield" cls="lg" /><div><b>${t('login.waiting')}</b><div class="small">${t('login.waitingHint')}</div></div></div>`
          : html`<button class="btn primary block" onClick=${login}><${Icon} name="lock" cls="sm" /> ${t('login.signIn')}</button>`}
      `}
    <//>`;
}

/** Web app (iPhone): signs in thanks to the computer, by scanning a QR code or pasting the connection link. */
function PhoneLogin({ card, onPair }) {
  const [link, setLink] = useState('');
  const input = useRef(null);
  const type = (e) => {
    const text = e.target.value;
    setLink(text);
    if (/#pair=[\w-]{20,}/.test(text)) onPair(text); // whole link pasted: no need for another tap
  };
  const paste = async () => {
    let text = link.trim();
    if (!text) {
      try { text = (await navigator.clipboard.readText()).trim(); } catch { /* refused: the user pastes into the field */ }
    }
    if (text) onPair(text);
    else input.current.focus();
  };
  const android = /android/i.test(navigator.userAgent);
  const fromHome = IS_IOS && IS_STANDALONE; // the iPhone keeps Safari's data and the home screen app's data apart
  return html`
    <${LoginCard} ...${card} title=${t(card.expired ? 'phone.expired' : 'phone.title')} intro=${t(card.expired ? 'phone.expiredText' : 'phone.intro')}>
      ${android && html`
        <div class="waiting">
          <${Icon} name="download" cls="lg" />
          <div><b>${t('phone.androidTitle')}</b><div class="small">${t('phone.androidText')}</div>
          <a class="btn primary sm" style=${{ marginTop: '8px' }} href=${ANDROID_APK_URL}>${t('phone.androidButton')}</a></div>
        </div>`}
      ${fromHome && !card.expired && html`<div class="waiting"><${Icon} name="link" cls="lg" /><div><b>${t('phone.homeTitle')}</b><div class="small">${tHtml('phone.homeText')}</div></div></div>`}
      ${!fromHome && html`<${Steps} keys=${['phone.step1', 'phone.step2', 'phone.step3', 'phone.step4']} />`}
      <form class="paste-link" onSubmit=${(e) => { e.preventDefault(); paste(); }}>
        <label class="small muted" for="link" style=${{ fontWeight: 600 }}>${t('phone.linkLabel')}</label>
        <div class="row">
          <input id="link" ref=${input} class="input" dir="ltr" type="text" autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck=${false} placeholder="https://…#pair=…" value=${link} onInput=${type} />
          <button class="btn primary" disabled=${card.busy}>${card.busy && html`<${Icon} name="refresh" cls="sm spin" />`} ${t(link.trim() ? 'login.continue' : 'phone.paste')}</button>
        </div>
      </form>
    <//>`;
}

export function PairingModal({ onClose, ctx }) {
  const [pair, setPair] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.phonePairing().then(setPair).catch((e) => setError(cleanErr(e))); }, []);
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal">
        <div class="row"><h2 class="grow">${t('pair.title')}</h2><${CloseButton} onClose=${onClose} /></div>
        ${error && html`<div class="error">${error}</div>`}
        ${pair && html`
          <div class="pair">
            <img class="qr" src=${pair.qr} alt=${t('pair.alt')} />
            <${Steps} keys=${['pair.step1', 'pair.step2', 'pair.step3']} />
          </div>
          <button class="btn sm" style=${{ marginTop: '14px' }} onClick=${() => ctx.copy(pair.link, 'pair.copied')}><${Icon} name="link" cls="sm" /> ${t('pair.copy')}</button>
          <p class="small warn-text" style=${{ marginBottom: 0 }}><${Icon} name="lock" cls="sm" /> ${t('pair.warning')}</p>`}
        ${!pair && !error && html`<div class="empty"><${Icon} name="refresh" cls="spin" /></div>`}
      </div>
    <//>`;
}
