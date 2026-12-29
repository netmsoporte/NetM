// Caja de comentarios de la portada. El primer comentario (el de NetM) está escrito en el HTML y
// siempre va fijado arriba; el resto llega en directo desde Firestore (ver comments-config.js).
// Cada comentario se publica con la cuenta de Google de quien lo escribe; la sesión queda iniciada
// para que pueda editarlo durante 15 minutos o borrarlo cuando quiera. El admin borra cualquiera.
(function () {
  const NetM = window.NetM;
  const { $, t } = NetM;
  const SDK_BASE = 'https://www.gstatic.com/firebasejs/10.14.1/';
  // Huella de cada archivo del SDK: si alguien cambiara lo que sirve gstatic, el navegador no lo ejecutaría.
  // Al subir de versión hay que recalcularlas (openssl dgst -sha384 -binary archivo | openssl base64 -A).
  const SDK_INTEGRITY = {
    'firebase-app-compat.js': 'sha384-ZaR6mWzmJtrRibZ1Vm7SoHFr8OXjyAuGAXalGDKqbxFT18oi/z+oZLIRFkpeNor1',
    'firebase-auth-compat.js': 'sha384-I1LYojsZ5RM1cOda44Z2h42Qa6YfsQ1XkXxREnhp4ueYBR/4d1pG1K+NZM537Vsj',
    'firebase-firestore-compat.js': 'sha384-Ke0FJhH7LyRqDxZ0wt+/OXV38yfQVu7g9VPEEGjYmB4RVOY/ta04uecRhsMwT7V3'
  };
  const COLLECTION = 'comentarios';
  const EDIT_WINDOW_MS = 15 * 60 * 1000;
  // Tiempo mínimo entre dos comentarios de la misma cuenta (lo impone también firestore.rules).
  const POST_INTERVAL_MS = 5 * 60 * 1000;
  const MAX_COMMENTS = 100;
  const DELETE_CONFIRM_MS = 4000;
  const REFRESH_MS = 30000;
  const DEFAULT_SCORE = 8;
  // Códigos de error de Google/Firebase con un motivo propio; el resto cae en el aviso de cada acción.
  const ERROR_KEYS = {
    'auth/popup-closed-by-user': 'c.signInCancelled',
    'auth/cancelled-popup-request': 'c.signInCancelled',
    'auth/popup-blocked': 'c.err.popupBlocked',
    'auth/unauthorized-domain': 'c.err.domain',
    'auth/operation-not-allowed': 'c.err.providerOff',
    'auth/network-request-failed': 'c.err.network',
    'auth/too-many-requests': 'c.err.tooMany',
    'auth/user-disabled': 'c.err.userDisabled',
    unavailable: 'c.err.network',
    'deadline-exceeded': 'c.err.network',
    'resource-exhausted': 'c.err.quota',
    unauthenticated: 'c.err.session'
  };
  const CANCELLED_CODES = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'];
  // "Permiso denegado" significa cosas distintas según lo que se intentaba hacer.
  const DENIED_KEYS = { save: 'c.err.denied', edit: 'c.editExpired', delete: 'c.err.deleteDenied', load: 'c.err.readDenied' };
  const FALLBACK_KEYS = { signIn: 'c.signInError', save: 'c.saveError', edit: 'c.saveError', delete: 'c.deleteError', load: 'c.loadError' };

  const state = { auth: null, db: null, user: null, isAdmin: false, comments: [], editingId: null };

  function explainError(error, action) {
    const code = (error && error.code) || '';
    const key = code === 'permission-denied' ? DENIED_KEYS[action] : ERROR_KEYS[code];
    return t(key || FALLBACK_KEYS[action], { detail: code || (error && error.message) || '' });
  }

  // Error ya explicado (validaciones propias): su mensaje se muestra tal cual.
  class ShownError extends Error {}

  const isConfigured = () => Boolean(NetM.FIREBASE_CONFIG && NetM.FIREBASE_CONFIG.apiKey);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function loadSdkFile(name) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const src = `${SDK_BASE}${name}`;
      script.src = src;
      script.integrity = SDK_INTEGRITY[name];
      script.crossOrigin = 'anonymous';
      script.onload = resolve;
      script.onerror = () => reject(new Error(`No se ha podido cargar ${src}`));
      document.head.append(script);
    });
  }

  // El SDK solo se descarga si los comentarios están configurados.
  async function loadFirebase() {
    await loadSdkFile('firebase-app-compat.js');
    await Promise.all([loadSdkFile('firebase-auth-compat.js'), loadSdkFile('firebase-firestore-compat.js')]);
    const app = firebase.initializeApp(NetM.FIREBASE_CONFIG);
    state.auth = app.auth();
    state.db = app.firestore();
    state.auth.useDeviceLanguage();
  }

  // ── Presentación ──────────────────────────────────────────────────────────
  function setBoxState(message) {
    $('#comments-state').textContent = message || '';
  }

  function formatWhen(date) {
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    const relative = new Intl.RelativeTimeFormat(NetM.locale, { numeric: 'auto' });
    if (Math.abs(seconds) < 60) return relative.format(0, 'second');
    if (Math.abs(seconds) < 3600) return relative.format(Math.round(seconds / 60), 'minute');
    if (Math.abs(seconds) < 86400) return relative.format(Math.round(seconds / 3600), 'hour');
    return new Intl.DateTimeFormat(NetM.locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  }

  function buildScore(score) {
    const wrapper = el('span', 'comment-score');
    wrapper.setAttribute('aria-label', t('c.score', { n: score }));
    const bar = el('span', 'comment-score-bar');
    bar.setAttribute('aria-hidden', 'true');
    bar.style.setProperty('--score', String(score / 10));
    const value = el('span', 'label text-ice', `${score}/10`);
    value.setAttribute('aria-hidden', 'true');
    wrapper.append(bar, value);
    return wrapper;
  }

  const editMinutesLeft = (comment) => Math.ceil((comment.creado.getTime() + EDIT_WINDOW_MS - Date.now()) / 60000);

  function buildActions(comment) {
    const isOwner = Boolean(state.user && state.user.uid === comment.uid);
    if (!isOwner && !state.isAdmin) return null;
    const actions = el('div', 'mt-3 flex flex-wrap gap-x-5 gap-y-2');
    const minutes = editMinutesLeft(comment);
    if (isOwner && minutes > 0) {
      const edit = el('button', 'comment-action label', t('c.edit', { min: minutes }));
      edit.type = 'button';
      edit.addEventListener('click', () => openComposer(comment));
      actions.append(edit);
    }
    const remove = el('button', 'comment-action is-danger label', isOwner ? t('c.delete') : t('c.adminDelete'));
    remove.type = 'button';
    remove.addEventListener('click', () => confirmDelete(remove, comment));
    actions.append(remove);
    return actions;
  }

  function buildComment(comment) {
    const item = el('li', 'comment');
    const isOwner = Boolean(state.user && state.user.uid === comment.uid);
    const avatar = el('span', 'comment-avatar', (comment.nombre.trim()[0] || '?').toUpperCase());
    avatar.setAttribute('aria-hidden', 'true');

    const body = el('div', 'min-w-0 flex-1');
    const head = el('p', 'flex flex-wrap items-center gap-x-3 gap-y-1');
    head.append(el('span', 'font-semibold', comment.nombre));
    if (isOwner) head.append(el('span', 'comment-badge label', t('c.you')));
    head.append(buildScore(comment.nota));
    const when = el('time', 'label text-faint', formatWhen(comment.creado));
    when.dateTime = comment.creado.toISOString();
    head.append(when);
    if (comment.editado) head.append(el('span', 'label text-faint', `· ${t('c.edited')}`));

    // textContent: lo que escribe la gente nunca se interpreta como HTML.
    body.append(head, el('p', 'comment-text mt-2 leading-relaxed text-ice/85', comment.texto));
    const actions = buildActions(comment);
    if (actions) body.append(actions);
    item.append(avatar, body);
    return item;
  }

  function renderSummary() {
    const total = state.comments.length;
    $('#comments-summary').hidden = total === 0;
    if (!total) return;
    const average = state.comments.reduce((sum, comment) => sum + comment.nota, 0) / total;
    $('#comments-average').textContent = new Intl.NumberFormat(NetM.locale, { maximumFractionDigits: 1 }).format(average);
    $('#comments-count').textContent = total === 1 ? t('c.count1') : t('c.countN', { n: total });
  }

  function renderList() {
    const list = $('#comments-list');
    list.querySelectorAll('.comment:not(.is-pinned)').forEach((item) => item.remove());
    list.append(...state.comments.map(buildComment));
    renderSummary();
  }

  function renderSession() {
    const session = $('#comment-session');
    session.hidden = !state.user;
    $('#comment-sign-in-row').hidden = Boolean(state.user);
    if (!state.user) return;
    $('#comment-session-name').textContent = state.user.displayName || state.user.email || t('c.anonymous');
    $('#comment-session-admin').hidden = !state.isAdmin;
  }

  function confirmDelete(button, comment) {
    if (button.dataset.armed !== 'true') {
      button.dataset.armed = 'true';
      button.textContent = t('c.confirmDelete');
      setTimeout(() => {
        if (!button.isConnected) return;
        button.dataset.armed = 'false';
        button.textContent = state.user && state.user.uid === comment.uid ? t('c.delete') : t('c.adminDelete');
      }, DELETE_CONFIRM_MS);
      return;
    }
    button.disabled = true;
    state.db.collection(COLLECTION).doc(comment.id).delete().catch((error) => {
      console.error('Error al borrar el comentario:', error);
      button.disabled = false;
      setBoxState(explainError(error, 'delete'));
    });
  }

  // ── Ventana para escribir ─────────────────────────────────────────────────
  let composer = null;

  function setComposerStatus(message) {
    const status = $('#comment-status');
    status.textContent = message || '';
    status.classList.toggle('form-alert', Boolean(message));
  }

  function paintScore(value) {
    const range = $('#comment-score');
    range.style.setProperty('--fill', `${((value - 1) / 9) * 100}%`);
    range.setAttribute('aria-valuetext', t('c.score', { n: value }));
    $('#comment-score-value').textContent = value;
  }

  function updateSubmitLabel() {
    const label = state.editingId ? t('c.save') : state.user ? t('c.publish') : t('c.publishGoogle');
    $('#comment-submit-label').textContent = label;
  }

  function openComposer(comment) {
    state.editingId = comment ? comment.id : null;
    $('#comment-title').textContent = comment ? t('c.editTitle') : t('c.newTitle');
    $('#comment-text').value = comment ? comment.texto : '';
    $('#comment-score').value = comment ? comment.nota : DEFAULT_SCORE;
    paintScore(Number($('#comment-score').value));
    setComposerStatus('');
    updateSubmitLabel();
    composer.open($('#comment-score'));
  }

  function readComposer() {
    const texto = $('#comment-text').value.trim();
    const nota = Number($('#comment-score').value);
    if (!texto) throw new ShownError(t('c.emptyText'));
    return { texto, nota: Math.min(Math.max(Math.round(nota), 1), 10) };
  }

  async function signIn() {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      // El usuario se toma de la respuesta: onAuthStateChanged puede avisar después y el comentario
      // se guarda justo a continuación.
      const credential = await state.auth.signInWithPopup(provider);
      state.user = (credential && credential.user) || state.auth.currentUser;
    } catch (error) {
      console.error('Error al iniciar sesión con Google:', error);
      const shown = new ShownError(explainError(error, 'signIn'));
      shown.code = error && error.code;
      throw shown;
    }
  }

  // Entrar sin publicar nada (sobre todo para que el admin pueda borrar comentarios).
  async function signInOnly() {
    const button = $('#comment-sign-in');
    button.disabled = true;
    try {
      await signIn();
      setBoxState('');
    } catch (error) {
      // Cerrar la ventana de Google es una decisión del visitante, no un error que haya que explicar.
      if (!CANCELLED_CODES.includes(error.code)) setBoxState(error.message);
    } finally {
      button.disabled = false;
    }
  }

  async function saveComment(content) {
    const { FieldValue } = firebase.firestore;
    const collection = state.db.collection(COLLECTION);
    if (state.editingId) {
      const comment = state.comments.find((item) => item.id === state.editingId);
      if (!comment || editMinutesLeft(comment) <= 0) throw new ShownError(t('c.editExpired'));
      try {
        await collection.doc(state.editingId).update({ ...content, editado: FieldValue.serverTimestamp() });
      } catch (error) {
        throw new ShownError(explainError(error, 'edit'));
      }
      return;
    }
    // Se guarda el nombre exacto de la cuenta: las reglas de Firestore lo comparan con el de Google.
    // Si la cuenta no tiene nombre se guarda vacío y al mostrarlo sale "Usuario de Google".
    const nombre = state.user.displayName || '';
    const lastPost = Math.max(0, ...state.comments.filter((item) => item.uid === state.user.uid).map((item) => item.creado.getTime()));
    const waitMs = lastPost + POST_INTERVAL_MS - Date.now();
    if (waitMs > 0) throw new ShownError(t('c.err.tooSoon', { n: Math.ceil(waitMs / 60000) }));
    try {
      const batch = state.db.batch();
      const ref = collection.doc();
      batch.set(ref, { uid: state.user.uid, nombre, ...content, creado: FieldValue.serverTimestamp(), editado: null });
      batch.set(state.db.collection('limites').doc(state.user.uid), { ultimo: FieldValue.serverTimestamp(), comentario: ref.id });
      await batch.commit();
    } catch (error) {
      throw new ShownError(explainError(error, 'save'));
    }
  }

  async function submitComment(event) {
    event.preventDefault();
    const submit = $('#comment-submit');
    let content;
    try {
      content = readComposer();
    } catch (error) {
      return setComposerStatus(error.message);
    }
    if (!state.db) return setComposerStatus(t('c.offline'));
    submit.disabled = true;
    setComposerStatus('');
    try {
      if (!state.user) await signIn();
      await saveComment(content);
      await composer.close();
    } catch (error) {
      if (!(error instanceof ShownError)) console.error('Error al guardar el comentario:', error);
      setComposerStatus(error instanceof ShownError ? error.message : explainError(error, 'save'));
    } finally {
      submit.disabled = false;
      updateSubmitLabel();
    }
  }

  function initComposer() {
    composer = NetM.createDialog($('#comment-dialog'));
    const range = $('#comment-score');
    range.addEventListener('input', () => paintScore(Number(range.value)));
    $('#comment-form').addEventListener('submit', submitComment);
    $('#comment-open').addEventListener('click', () => openComposer(null));
  }

  // ── Datos ─────────────────────────────────────────────────────────────────
  function toComment(doc) {
    const data = doc.data({ serverTimestamps: 'estimate' });
    return {
      id: doc.id,
      uid: data.uid,
      nombre: String(data.nombre || t('c.anonymous')),
      texto: String(data.texto || ''),
      nota: Number(data.nota) || 1,
      creado: data.creado ? data.creado.toDate() : new Date(),
      editado: Boolean(data.editado)
    };
  }

  function listenComments() {
    setBoxState(t('c.loading'));
    state.db.collection(COLLECTION).orderBy('creado', 'desc').limit(MAX_COMMENTS).onSnapshot((snapshot) => {
      state.comments = snapshot.docs.map(toComment);
      setBoxState('');
      renderList();
    }, (error) => {
      console.error('Error al leer los comentarios:', error);
      setBoxState(explainError(error, 'load'));
    });
  }

  function listenSession() {
    state.auth.onAuthStateChanged((user) => {
      state.user = user;
      state.isAdmin = Boolean(user && user.emailVerified && user.email === NetM.COMMENTS_ADMIN_EMAIL);
      renderSession();
      renderList();
      updateSubmitLabel();
    });
    $('#comment-sign-out').addEventListener('click', () => state.auth.signOut());
    $('#comment-sign-in').addEventListener('click', signInOnly);
  }

  async function initComments() {
    if (!$('#opiniones')) return;
    initComposer();
    if (!isConfigured()) return setBoxState(t('c.offline'));
    try {
      await loadFirebase();
    } catch (error) {
      console.error('Error al cargar Firebase:', error);
      return setBoxState(t('c.err.sdk'));
    }
    listenSession();
    listenComments();
    // Los minutos que quedan para editar y las fechas relativas se refrescan solos.
    setInterval(() => { if (!document.hidden) renderList(); }, REFRESH_MS);
  }

  NetM.initComments = initComments;
})();
