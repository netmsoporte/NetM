// Envío del formulario de contacto de la web de NetM.
//
// Es una aplicación web de Google Apps Script que vive en la cuenta netmsoporte@gmail.com: la web le
// manda los datos del formulario (y la foto, si la hay) y este programa los envía por correo a esa
// misma cuenta con la foto adjunta. No guarda nada: solo envía el correo.
//
// Publicación (ya hecha; solo hace falta repetirla si se cambia este código):
//   script.google.com → proyecto «NetM · Formulario» → Implementar → Gestionar implementaciones →
//   editar → Versión: nueva → Implementar. La dirección (.../exec) no cambia y está en js/form.js.
//   Ejecutar como: yo (netmsoporte@gmail.com) · Quién tiene acceso: cualquier usuario.

const DESTINO = 'netmsoporte@gmail.com';
const MAX_FOTO_BYTES = 5 * 1024 * 1024;
const TIPOS_FOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const TIPOS_WEB = { comercio: 'Comercio', evento: 'Evento especial' };
const IDIOMAS = { es: 'Español', en: 'Inglés', eu: 'Euskera' };
const LIMITES = { nombre: 120, email: 200, referencia: 300, mensaje: 5000 };
// Freno contra abusos: como mucho estos envíos por hora entre todos los visitantes.
const MAX_ENVIOS_POR_HORA = 30;
const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Errores con un código que la web traduce a un mensaje que explica la causa.
function errorConCodigo(codigo, detalle) {
  const error = new Error(detalle || codigo);
  error.codigo = codigo;
  return error;
}

function respuesta(datos) {
  return ContentService.createTextOutput(JSON.stringify(datos)).setMimeType(ContentService.MimeType.JSON);
}

function texto(valor, campo) {
  const limpio = String(valor || '').trim();
  if (limpio.length > LIMITES[campo]) throw errorConCodigo('invalid', `${campo} demasiado largo`);
  return limpio;
}

function leerDatos(evento) {
  if (!evento || !evento.postData || !evento.postData.contents) throw errorConCodigo('invalid', 'sin datos');
  let datos;
  try {
    datos = JSON.parse(evento.postData.contents);
  } catch (error) {
    throw errorConCodigo('invalid', 'datos ilegibles');
  }
  const nombre = texto(datos.nombre, 'nombre');
  const email = texto(datos.email, 'email');
  if (!nombre) throw errorConCodigo('invalid', 'falta el nombre');
  if (!EMAIL_VALIDO.test(email)) throw errorConCodigo('invalid', 'email no válido');
  return {
    tipo: TIPOS_WEB[datos.tipo] || 'Sin indicar',
    nombre,
    email,
    referencia: texto(datos.referencia, 'referencia'),
    mensaje: texto(datos.mensaje, 'mensaje'),
    idioma: IDIOMAS[datos.idioma] || 'Español',
    trampa: String(datos.web || ''),
    foto: datos.foto || null
  };
}

function leerFoto(foto) {
  if (!foto) return [];
  if (TIPOS_FOTO.indexOf(foto.tipo) === -1) throw errorConCodigo('photo', `tipo ${foto.tipo}`);
  const bytes = Utilities.base64Decode(String(foto.base64 || ''));
  if (!bytes.length) throw errorConCodigo('photo', 'foto vacía');
  if (bytes.length > MAX_FOTO_BYTES) throw errorConCodigo('photo', 'foto de más de 5 MB');
  const nombre = String(foto.nombre || 'foto').replace(/[^\w.\- ]/g, '_').slice(0, 100);
  return [Utilities.newBlob(bytes, foto.tipo, nombre)];
}

function comprobarLimites() {
  if (MailApp.getRemainingDailyQuota() < 1) throw errorConCodigo('quota');
  const cache = CacheService.getScriptCache();
  const clave = `envios-${Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH')}`;
  const enviados = Number(cache.get(clave) || 0);
  if (enviados >= MAX_ENVIOS_POR_HORA) throw errorConCodigo('tooMany');
  cache.put(clave, String(enviados + 1), 3600);
}

function escaparHtml(valor) {
  return String(valor).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function cuerpoCorreo(datos, tieneFoto) {
  const filas = [
    ['Nombre', datos.nombre],
    ['Email', datos.email],
    ['Tipo de web', datos.tipo],
    ['Página de referencia', datos.referencia || '(ninguna)'],
    ['Idioma de la web', datos.idioma],
    ['Foto', tieneFoto ? 'Adjunta en este correo' : '(sin foto)'],
    ['Consentimiento', 'Acepta que NetM use sus datos para responder']
  ];
  const tabla = filas.map(([campo, valor]) => `<tr><th align="left" style="padding:6px 12px;background:#eef1ff">${campo}</th><td style="padding:6px 12px">${escaparHtml(valor)}</td></tr>`).join('');
  const mensaje = escaparHtml(datos.mensaje || '(sin detalles)').replace(/\n/g, '<br>');
  return `<h2 style="font-family:sans-serif">Nueva solicitud desde la web de NetM</h2>
    <table style="font-family:sans-serif;border-collapse:collapse">${tabla}</table>
    <h3 style="font-family:sans-serif">Su idea</h3><p style="font-family:sans-serif;line-height:1.5">${mensaje}</p>
    <p style="font-family:sans-serif;color:#777">Responde a este correo para contestar directamente a ${escaparHtml(datos.email)}.</p>`;
}

function doPost(evento) {
  try {
    const datos = leerDatos(evento);
    // Campo trampa relleno: es un bot. Se responde como si todo fuera bien y no se envía nada.
    if (datos.trampa) return respuesta({ success: true });
    const adjuntos = leerFoto(datos.foto);
    comprobarLimites();
    MailApp.sendEmail({
      to: DESTINO,
      replyTo: datos.email,
      name: 'Web NetM',
      subject: `Nueva solicitud web NetM: ${datos.tipo} — ${datos.nombre}`,
      htmlBody: cuerpoCorreo(datos, adjuntos.length > 0),
      attachments: adjuntos
    });
    return respuesta({ success: true });
  } catch (error) {
    console.error(error);
    return respuesta({ success: false, code: error.codigo || 'server', message: String(error.message || error) });
  }
}

// Al abrir la dirección en el navegador se ve que el servicio está en marcha.
function doGet() {
  return respuesta({ ok: true, servicio: 'Formulario de NetM' });
}

// Ejecútala una vez desde el editor para conceder el permiso de enviar correos.
function autorizar() {
  console.log(`Correos que quedan hoy: ${MailApp.getRemainingDailyQuota()}`);
}
