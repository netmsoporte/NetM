// Formulario de contacto: se abre en una ventana grande en el centro de la pantalla y cada envío llega
// por correo a netmsoporte@gmail.com, con la foto adjunta si se ha añadido una.
// El correo lo envía un pequeño programa de Google Apps Script de la propia cuenta de NetM (código en
// apps-script/Codigo.gs). Cuando confirma que el correo ha salido, aparece el aviso de "petición enviada".
(function () {
  const NetM = (window.NetM = window.NetM || {});
  // Dirección de la aplicación web de Apps Script (Implementar → Gestionar implementaciones → URL).
  const FORM_ENDPOINT = 'https://script.google.com/macros/s/AKfycbwo-xVavDKBYxDY6E28qXD9xVdr5lATrgbYqHcP1izoeWJhCfCChEuBissvzxCLVF7Opg/exec';
  const FORM_TIMEOUT_MS = 30000;
  // Con foto el envío tarda más: se sube el archivo entero.
  const FORM_TIMEOUT_PHOTO_MS = 60000;
  const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  // Al pulsar "Salir" sin una web anterior a la que volver, se lleva al visitante aquí.
  const EXIT_URL = 'https://www.google.com';
  // Códigos de error que devuelve apps-script/Codigo.gs y el tipo de aviso que corresponde a cada uno.
  const SERVER_ERRORS = { invalid: 'invalidData', photo: 'photoServer', quota: 'quota', tooMany: 'tooMany', server: 'server' };

  function showFormStatus(message, isError = false) {
    const status = NetM.$('#form-status');
    status.textContent = message;
    status.classList.toggle('form-alert', isError);
  }

  // Acepta "ejemplo.com" y le añade https://. Devuelve '' si está vacío y null si no es válida.
  function normalizeReference(value) {
    const text = value.trim();
    if (!text) return '';
    try {
      const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      return url.hostname.includes('.') ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  function checkPhoto(file) {
    if (!file || !file.size) return '';
    if (!PHOTO_TYPES.includes(file.type)) return NetM.t('form.photoType');
    if (file.size > PHOTO_MAX_BYTES) return NetM.t('form.photoTooBig');
    return '';
  }

  // La foto viaja dentro del JSON, en base64 (sin el prefijo "data:...;base64,").
  function readPhoto(photo) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ nombre: photo.name, tipo: photo.type, base64: String(reader.result).split(',')[1] || '' });
      reader.onerror = () => reject(new SendError('photoRead', reader.error ? reader.error.message : ''));
      reader.readAsDataURL(photo);
    });
  }

  // Lo que recibe apps-script/Codigo.gs: el correo se redacta allí, siempre en español.
  async function buildPayload(data, reference, photo) {
    return JSON.stringify({
      tipo: data.get('tipo'),
      nombre: String(data.get('nombre') || '').trim(),
      email: String(data.get('email') || '').trim(),
      referencia: reference,
      mensaje: String(data.get('mensaje') || '').trim(),
      idioma: NetM.lang,
      web: data.get('web') || '',
      foto: photo ? await readPhoto(photo) : null
    });
  }

  // ── Foto adjunta ──────────────────────────────────────────────────────────
  function initPhotoField() {
    const input = NetM.$('#foto');
    const drop = NetM.$('#foto-drop');
    const preview = NetM.$('#foto-preview');
    const image = preview.querySelector('img');
    let objectUrl = '';

    const clear = () => {
      input.value = '';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = '';
      image.removeAttribute('src');
      preview.hidden = true;
      drop.hidden = false;
    };

    const show = () => {
      const file = input.files[0];
      const problem = checkPhoto(file);
      if (!file || problem) {
        if (problem) showFormStatus(problem, true);
        return clear();
      }
      showFormStatus('');
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      image.src = objectUrl;
      NetM.$('#foto-name').textContent = file.name;
      preview.hidden = false;
      drop.hidden = true;
    };

    input.addEventListener('change', show);
    NetM.$('#foto-remove').addEventListener('click', () => { clear(); input.focus(); });
    ['dragenter', 'dragover'].forEach((type) => drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add('is-dragging');
    }));
    ['dragleave', 'drop'].forEach((type) => drop.addEventListener(type, () => drop.classList.remove('is-dragging')));
    drop.addEventListener('drop', (event) => {
      event.preventDefault();
      if (!event.dataTransfer.files.length) return;
      input.files = event.dataTransfer.files;
      show();
    });
    return clear;
  }

  function initCounter() {
    const textarea = NetM.$('#mensaje');
    const counter = NetM.$('#mensaje-count');
    const update = () => { counter.textContent = NetM.t('form.chars', { n: textarea.value.length, max: textarea.maxLength }); };
    textarea.addEventListener('input', update);
    update();
    return update;
  }

  // ── Aviso de "petición enviada" ───────────────────────────────────────────
  function leaveSite() {
    // Una pestaña que no abrió un script no se puede cerrar: se vuelve a la web anterior o se sale a otra.
    let cameFromOtherSite = false;
    try {
      cameFromOtherSite = Boolean(document.referrer) && new URL(document.referrer).origin !== location.origin;
    } catch (error) {
      cameFromOtherSite = false;
    }
    if (cameFromOtherSite) location.href = document.referrer;
    else location.href = EXIT_URL;
  }

  function initSentDialog() {
    const dialog = NetM.createDialog(NetM.$('#sent-dialog'));
    NetM.$('#sent-home').addEventListener('click', async () => {
      await dialog.close({ restoreFocus: false });
      scrollTo({ top: 0, behavior: NetM.prefersReducedMotion ? 'auto' : 'smooth' });
    });
    NetM.$('#sent-exit').addEventListener('click', leaveSite);
    return dialog;
  }

  // ── Envío ─────────────────────────────────────────────────────────────────
  // Cada fallo lleva un tipo (kind) para poder decir al visitante qué ha pasado exactamente;
  // los textos están en js/lang como form.err.<kind>.
  class SendError extends Error {
    constructor(kind, detail = '') {
      super(detail || kind);
      this.kind = kind;
      this.detail = detail;
    }
  }

  async function postForm(payload, hasPhoto) {
    if (!navigator.onLine) throw new SendError('offline');
    let response;
    try {
      // Sin cabeceras propias: así el navegador no hace la consulta previa (CORS) que Apps Script no admite.
      response = await fetch(FORM_ENDPOINT, {
        method: 'POST',
        body: payload,
        signal: AbortSignal.timeout(hasPhoto ? FORM_TIMEOUT_PHOTO_MS : FORM_TIMEOUT_MS)
      });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new SendError(hasPhoto ? 'timeoutPhoto' : 'timeout');
      throw new SendError('network', error.message);
    }
    if (response.status === 413) throw new SendError('tooLarge');
    if (response.status === 429) throw new SendError('tooMany');
    if (response.status >= 500) throw new SendError('server', `HTTP ${response.status}`);
    // Si Apps Script no devuelve JSON (página de Google de error o de permisos), el programa no está bien publicado.
    const result = await response.json().catch(() => null);
    if (!result) throw new SendError('notReady', `HTTP ${response.status}`);
    if (result.success === true) return;
    throw new SendError(SERVER_ERRORS[result.code] || 'rejected', String(result.message || result.code || ''));
  }

  function describeSendError(error) {
    const kind = error instanceof SendError ? error.kind : 'unknown';
    return NetM.t(`form.err.${kind}`, { detail: error.detail || error.message || '' });
  }

  // Comprobaciones de cada campo, en el orden en que aparecen: el aviso dice qué campo falla y por qué.
  function checkFields(form) {
    const { nombre, email } = form.elements;
    if (!nombre.value.trim()) return { error: NetM.t('form.err.nameEmpty'), field: nombre };
    if (!email.value.trim()) return { error: NetM.t('form.err.emailEmpty'), field: email };
    if (email.validity.typeMismatch) return { error: NetM.t('form.err.emailInvalid'), field: email };
    return null;
  }

  function validate(form, data) {
    const fieldProblem = checkFields(form);
    if (fieldProblem) return fieldProblem;
    const reference = normalizeReference(String(data.get('referencia') || ''));
    if (reference === null) return { error: NetM.t('form.badUrl'), field: form.elements.referencia };
    const photo = data.get('attachment');
    const photoProblem = checkPhoto(photo);
    if (photoProblem) return { error: photoProblem, field: NetM.$('#foto') };
    if (!form.elements.consentimiento.checked) return { error: NetM.t('form.err.consent'), field: form.elements.consentimiento };
    if (!FORM_ENDPOINT) return { error: NetM.t('form.offline') };
    return { reference, photo: photo && photo.size ? photo : null };
  }

  // Marca el campo que falla (para lectores de pantalla y estilos) y lleva el foco a él.
  function markInvalid(form, field) {
    form.querySelectorAll('[aria-invalid="true"]').forEach((element) => element.removeAttribute('aria-invalid'));
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    const describedBy = (field.getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
    if (!describedBy.includes('form-status')) field.setAttribute('aria-describedby', [...describedBy, 'form-status'].join(' '));
    field.focus();
  }

  function initForm() {
    const form = NetM.$('#contact-form');
    if (!form) return;
    const contactDialog = NetM.createDialog(NetM.$('#contact-dialog'));
    const sentDialog = initSentDialog();
    const clearPhoto = initPhotoField();
    const updateCounter = initCounter();
    const submit = NetM.$('#form-submit');

    NetM.$('#contact-open').addEventListener('click', () => contactDialog.open(NetM.$('#nombre')));
    // En cuanto se corrige el campo marcado, desaparece la marca de error.
    ['input', 'change'].forEach((type) => form.addEventListener(type, (event) => {
      if (event.target.getAttribute('aria-invalid') === 'true') event.target.removeAttribute('aria-invalid');
    }));
    NetM.$$('[data-project]').forEach((link) => {
      link.addEventListener('click', () => { form.elements.tipo.value = link.dataset.project; });
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      if (data.get('web')) return; // Campo trampa relleno: es un bot.
      const checked = validate(form, data);
      markInvalid(form, checked.field);
      if (checked.error) return showFormStatus(checked.error, true);
      submit.disabled = true;
      showFormStatus(NetM.t('form.sending'));
      try {
        await postForm(await buildPayload(data, checked.reference, checked.photo), Boolean(checked.photo));
        form.reset();
        clearPhoto();
        updateCounter();
        showFormStatus('');
        await contactDialog.close({ restoreFocus: false });
        sentDialog.open();
      } catch (error) {
        console.error('Error al enviar el formulario:', error);
        showFormStatus(describeSendError(error), true);
      } finally {
        submit.disabled = false;
      }
    });
  }

  NetM.initForm = initForm;
})();
