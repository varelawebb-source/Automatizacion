/* =========================================================
   Varela Automation — versión Firebase (Etapa 2.2, correo de bienvenida)
   Registro, activación por código, invitaciones y panel de administración.
   JavaScript puro con módulos. Sin frameworks ni build.
   ========================================================= */
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getDatabase, ref, onValue, get, set, update, push, remove, query, orderByChild, limitToLast,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import { firebaseConfig } from './firebase-config.js';
import { URL_CORREO } from './correo-config.js';

// ---------- Constantes ----------
const CLAVES = {
  pinHash: 'varela.pinHash',
  pinSalt: 'varela.pinSalt',
  intentos: 'varela.intentos',
  ultimoPorton: 'varela.ultimoPorton',
  titulo: 'varela.titulo',
  pinLargo: 'varela.pinLargo',
  nombre: 'varela.nombre',
};
const SESION = 'varela.sesion';
const BLOQUEO_MS = 3000;
const MANTENER_MS = 1000;
const CONFIRMACION_MS = 15000;
const LATIDO_MAX_MS = 90000;
const AUTOBLOQUEO_MS = 5 * 60 * 1000;
const INVITACION_MS = 24 * 60 * 60 * 1000;
const MAX_FALLOS_PIN = 5;
const TITULO_DEFECTO = 'Mis dispositivos';
const NOMBRE_MAX = 15; // largo máximo del nombre de persona
// Colores de los avatares: cada persona tiene siempre el mismo (sale de su código de usuario)
const PALETA_AVATAR = ['#f97316', '#8b5cf6', '#3b82f6', '#14b8a6', '#ec4899', '#f59e0b', '#22c55e', '#ef4444'];
function colorAvatar(uid) {
  let h = 0;
  for (const c of String(uid || '?')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETA_AVATAR[h % PALETA_AVATAR.length];
}
const PANTALLAS_BARRA = ['pantalla-principal', 'pantalla-historial', 'pantalla-porton', 'pantalla-cuenta'];
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para no confundir

const $ = (id) => document.getElementById(id);
const PANTALLAS = ['pantalla-cargando', 'pantalla-login', 'pantalla-pin', 'pantalla-principal',
  'pantalla-historial', 'pantalla-porton', 'pantalla-agregar', 'pantalla-cuenta', 'pantalla-admin'];

function leer(clave, porDefecto) {
  try { const v = localStorage.getItem(clave); return v === null ? porDefecto : JSON.parse(v); }
  catch { return porDefecto; }
}
function guardar(clave, valor) {
  try { localStorage.setItem(clave, JSON.stringify(valor)); } catch { /* sin espacio */ }
}

// ---------- Estado ----------
let auth = null;
let db = null;
let usuario = null;
let esAdmin = false;
let conectado = false;
let desfaseServidor = 0;
let portones = {};
let portonId = null;
let datosPorton = { nombre: '', dueno: null, miembros: {}, invitaciones: {}, nombres: {} };
let miNombre = '';          // nombre que la persona eligió para sí misma
let nombreSincronizado = ''; // evita reintentar la copia del nombre en bucle
let estadoPorton = null;
let accionEnCurso = 'abrir';
let desuscribirPorton = [];
let desuscribirGeneral = [];
let desuscribirAdmin = [];
let bloqueoHasta = 0;
let intervaloBloqueo = null;
let esperandoId = null;
let timerConfirmacion = null;
let ocultoDesde = 0;
let modoCrearPin = false;
let modoRegistro = false;
let pinTecleado = '';
let pinPrimero = null;       // al crear PIN: el primero que escribiste, para compararlo
let desuscribirLista = [];   // nombres/estado de los otros dispositivos
let resumenPortones = {};
let claveLista = '';
let historialActual = [];
let filtroHistorial = 'todo';

const ahoraServidor = () => Date.now() + desfaseServidor;

// =========================================================
// INICIO
// =========================================================
iniciar();

function iniciar() {
  registrarServiceWorker();
  conectarEventos();
  actualizarSinInternet();

  if (!configuracionLista()) {
    $('cargando-texto').textContent =
      'Falta configurar Firebase: abre el archivo firebase-config.js y pega los datos de tu proyecto.';
    return;
  }
  if (!window.isSecureContext || !crypto.subtle) {
    $('cargando-texto').textContent = 'Abre la app desde https:// (por ejemplo GitHub Pages).';
    return;
  }

  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);

  onAuthStateChanged(auth, (u) => {
    usuario = u;
    if (!u) {
      detenerTodo();
      sessionStorage.removeItem(SESION);
      mostrar('pantalla-login');
    } else if (sessionStorage.getItem(SESION) === 'ok') {
      entrar();
    } else {
      prepararPantallaPin();
    }
  });
}

function configuracionLista() {
  const c = firebaseConfig || {};
  return c.apiKey && !String(c.apiKey).includes('PEGA_AQUI') &&
         c.databaseURL && !String(c.databaseURL).includes('PEGA_AQUI');
}

function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Si ya había una versión controlando la página y llega otra, pedimos actualizar (pantalla obligatoria).
  const habiaControl = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (habiaControl) $('pantalla-actualizar').hidden = false;
  });
  $('boton-actualizar').addEventListener('click', () => location.reload());
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const buscar = () => reg.update().catch(() => {});
    setInterval(buscar, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) buscar(); });
  }).catch((e) => console.warn('SW:', e));
}

// Botón "Instalar la app" (solo aparece si el navegador deja instalarla y aún no está instalada)
let avisoInstalar = null;
function prepararInstalar() {
  const caja = $('caja-instalar');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    avisoInstalar = e;
    caja.hidden = false;
  });
  window.addEventListener('appinstalled', () => { avisoInstalar = null; caja.hidden = true; });
  $('boton-instalar').addEventListener('click', async () => {
    if (!avisoInstalar) return;
    avisoInstalar.prompt();
    try { await avisoInstalar.userChoice; } catch (e) { /* nada */ }
    avisoInstalar = null;
    caja.hidden = true;
  });
}

function mostrar(id) {
  ocultarAviso(); // al cambiar de pantalla, el aviso anterior ya no aplica
  for (const p of PANTALLAS) $(p).hidden = p !== id;
  const conBarra = PANTALLAS_BARRA.includes(id);
  $('barra').hidden = !conBarra;
  document.querySelectorAll('.barra-item').forEach((b) => b.classList.toggle('activo', b.dataset.pantalla === id));
  window.scrollTo(0, 0);
}

function conectarEventos() {
  $('form-login').addEventListener('submit', enviarLogin);
  $('olvide-clave').addEventListener('click', olvideClave);
  $('seg-entrar').addEventListener('click', () => ponerModoRegistro(false));
  $('seg-crear').addEventListener('click', () => ponerModoRegistro(true));
  ['login-correo', 'login-clave', 'login-clave2'].forEach((c) =>
    $(c).addEventListener('input', () => limpiarErrorCampo(c)));
  $('form-pin').addEventListener('submit', enviarPin);
  document.querySelectorAll('#teclado [data-d]').forEach((b) =>
    b.addEventListener('click', () => teclearPin(b.dataset.d)));
  $('pin-borrar').addEventListener('click', borrarPin);
  $('pin-olvide').addEventListener('click', cerrarSesion);
  document.addEventListener('keydown', teclaFisicaPin);
  $('ir-inicio').addEventListener('click', () => mostrar('pantalla-principal'));
  $('ir-historial').addEventListener('click', () => mostrar('pantalla-historial'));
  $('editar-titulo').addEventListener('click', editarTitulo);
  $('form-titulo').addEventListener('submit', guardarTitulo);
  $('form-mi-nombre').addEventListener('submit', guardarMiNombre);
  $('borrar-historial').addEventListener('click', borrarHistorial);
  document.querySelectorAll('.avatar-yo').forEach((b) => b.addEventListener('click', abrirCuenta));
  prepararInstalar();
  $('titulo-campo').addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrarEdicionTitulo(); });
  document.querySelectorAll('.filtro').forEach((b) => b.addEventListener('click', () => {
    filtroHistorial = b.dataset.filtro;
    document.querySelectorAll('.filtro').forEach((x) => x.classList.toggle('activo', x === b));
    pintarHistorial(historialActual);
  }));
  $('ir-porton').addEventListener('click', abrirPantallaPorton);
  $('ir-cuenta').addEventListener('click', abrirCuenta);
  $('ir-admin').addEventListener('click', abrirAdmin);
  $('bloquear').addEventListener('click', bloquearApp);
  document.querySelectorAll('[data-volver]').forEach((b) =>
    b.addEventListener('click', () => mostrar('pantalla-principal')));
  document.querySelectorAll('[data-volver-a]').forEach((b) =>
    b.addEventListener('click', () => { detenerAdmin(); mostrar(b.dataset.volverA); }));
  document.querySelectorAll('[data-ir]').forEach((b) =>
    b.addEventListener('click', () => abrirAgregar()));
  $('cambiar-pin').addEventListener('click', cambiarPin);
  $('cerrar-sesion').addEventListener('click', cerrarSesion);
  $('copiar-uid').addEventListener('click', (e) => copiar(usuario.uid, e.currentTarget));
  $('aviso-cerrar').addEventListener('click', ocultarAviso);
  $('selector-porton').addEventListener('change', (e) => seleccionarPorton(e.target.value));
  $('form-codigo').addEventListener('submit', activarCodigo);
  $('form-nombre').addEventListener('submit', guardarNombre);
  $('crear-invitacion').addEventListener('click', crearInvitacion);
  $('copiar-invitacion').addEventListener('click', (e) => copiar($('invitacion-codigo').textContent, e.currentTarget));
  $('compartir-invitacion').addEventListener('click', compartirInvitacion);
  $('salir-porton').addEventListener('click', salirDelPorton);
  $('form-nuevo-porton').addEventListener('submit', crearPortonAdmin);
  $('copiar-esp32').addEventListener('click', (e) => copiar($('res-esp32').textContent, e.currentTarget));

  window.addEventListener('online', () => { actualizarSinInternet(); actualizarBoton(); });
  window.addEventListener('offline', () => { actualizarSinInternet(); actualizarBoton(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ocultoDesde = Date.now();
    else if (ocultoDesde && Date.now() - ocultoDesde > AUTOBLOQUEO_MS &&
             sessionStorage.getItem(SESION) === 'ok') bloquearApp();
  });

  setInterval(pintarEstado, 5000);
  configurarBotonAbrir();
}

// =========================================================
// INICIO DE SESIÓN Y REGISTRO
// =========================================================
function ponerModoRegistro(registro) {
  modoRegistro = registro;
  $('login-subtitulo').textContent = registro
    ? 'Crea tu cuenta para activar tu dispositivo.'
    : 'Control total, desde tu celular.';
  $('login-boton').textContent = registro ? 'Crear cuenta' : 'Entrar';
  $('seg-entrar').classList.toggle('activo', !registro);
  $('seg-crear').classList.toggle('activo', registro);
  $('seg-entrar').setAttribute('aria-selected', String(!registro));
  $('seg-crear').setAttribute('aria-selected', String(registro));
  $('login-clave2-caja').hidden = !registro;
  $('login-clave2').required = registro;
  $('olvide-clave').hidden = registro;
  $('login-clave').autocomplete = registro ? 'new-password' : 'current-password';
  $('login-error').textContent = '';
  ['login-correo', 'login-clave', 'login-clave2'].forEach(limpiarErrorCampo);
}

// Avisa al script de Google para que mande el correo de bienvenida. Si algo falla, no afecta el registro.
function enviarBienvenida(user) {
  if (!URL_CORREO || !user || typeof user.getIdToken !== 'function') return;
  user.getIdToken()
    .then((idToken) => fetch(URL_CORREO, {
      method: 'POST',
      mode: 'no-cors',
      keepalive: true,
      body: JSON.stringify({ idToken, app: location.origin + location.pathname.replace(/index\.html$/, '') }),
    }))
    .catch(() => {});
}

async function enviarLogin(ev) {
  ev.preventDefault();
  const correo = $('login-correo').value.trim();
  const clave = $('login-clave').value;
  $('login-error').textContent = '';

  // Revisión en español (reemplaza las burbujas en inglés del navegador)
  let ok = true;
  if (!correo) ok = errorCampo('login-correo', 'Escribe tu correo.') && false;
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) ok = errorCampo('login-correo', 'Ese correo no parece válido (ejemplo: nombre@gmail.com).') && false;
  if (!clave) ok = errorCampo('login-clave', 'Escribe tu contraseña.') && false;
  else if (modoRegistro && clave.length < 6) ok = errorCampo('login-clave', `Usa al menos 6 caracteres (llevas ${clave.length}).`) && false;
  if (modoRegistro && clave.length >= 6 && clave !== $('login-clave2').value)
    ok = errorCampo('login-clave2', 'Las contraseñas no coinciden.') && false;
  if (!ok) return;

  $('login-boton').disabled = true;
  try {
    if (modoRegistro) enviarBienvenida((await createUserWithEmailAndPassword(auth, correo, clave)).user);
    else await signInWithEmailAndPassword(auth, correo, clave);
    $('login-clave').value = '';
    $('login-clave2').value = '';
    ponerModoRegistro(false);
  } catch (e) {
    $('login-error').textContent = traducirErrorAuth(e);
  } finally {
    $('login-boton').disabled = false;
  }
}

async function olvideClave() {
  const correo = $('login-correo').value.trim();
  if (!correo) { $('login-error').textContent = 'Escribe tu correo arriba y vuelve a tocar "Olvidé mi contraseña".'; return; }
  try {
    await sendPasswordResetEmail(auth, correo);
    $('login-error').textContent = 'Si el correo existe, te llegó un enlace para cambiar la contraseña.';
  } catch (e) {
    $('login-error').textContent = traducirErrorAuth(e);
  }
}

function errorCampo(id, texto) {
  $(id).classList.add('campo-error');
  const err = $('err-' + id.replace('login-', ''));
  if (err) { err.textContent = texto; err.hidden = false; }
  return true;
}
function limpiarErrorCampo(id) {
  $(id).classList.remove('campo-error');
  const err = $('err-' + id.replace('login-', ''));
  if (err) { err.textContent = ''; err.hidden = true; }
}

function traducirErrorAuth(e) {
  const c = e && e.code ? e.code : '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found'))
    return 'Correo o contraseña incorrectos.';
  if (c.includes('email-already-in-use')) return 'Ya existe una cuenta con ese correo. Inicia sesión.';
  if (c.includes('weak-password')) return 'La contraseña es muy débil (mínimo 6 caracteres).';
  if (c.includes('invalid-email')) return 'El correo no tiene un formato válido.';
  if (c.includes('too-many-requests')) return 'Demasiados intentos. Espera unos minutos.';
  if (c.includes('network-request-failed')) return 'Sin conexión a internet.';
  if (c.includes('unauthorized-domain'))
    return 'Este sitio no está autorizado en Firebase (Authentication → Configuración → Dominios autorizados).';
  if (c.includes('admin-restricted-operation'))
    return 'Firebase no permite crear cuentas nuevas: actívalo en Authentication → Configuración → Acciones del usuario.';
  if (c.includes('operation-not-allowed')) return 'Activa "Correo/contraseña" en Firebase Authentication.';
  return 'No se pudo completar: ' + (e.message || c);
}

async function cerrarSesion() {
  if (!confirm('¿Cerrar sesión en este celular? Tendrás que volver a escribir tu correo y contraseña.')) return;
  Object.values(CLAVES).forEach((c) => localStorage.removeItem(c));
  sessionStorage.removeItem(SESION);
  await signOut(auth);
}

// =========================================================
// PIN local
// =========================================================
function aHex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''); }

async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const llave = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 150000, hash: 'SHA-256' }, llave, 256);
  return aHex(new Uint8Array(bits));
}

function prepararPantallaPin() {
  modoCrearPin = !localStorage.getItem(CLAVES.pinHash);
  pinTecleado = '';
  pinPrimero = null;
  $('pin').value = ''; $('pin2').value = ''; $('pin-error').textContent = '';
  textosPin();
  pintarPuntosPin();
  mostrar('pantalla-pin');
}

function textosPin() {
  if (modoCrearPin && pinPrimero === null) {
    $('pin-titulo').textContent = 'Crea tu PIN';
    $('pin-subtitulo').textContent = 'Elige de 4 a 6 números.\nLo usarás para abrir la app en este teléfono.';
  } else if (modoCrearPin) {
    $('pin-titulo').textContent = 'Repite tu PIN';
    $('pin-subtitulo').textContent = 'Escríbelo otra vez para confirmar.';
  } else {
    $('pin-titulo').textContent = 'App bloqueada';
    $('pin-subtitulo').textContent = 'Ingresa tu PIN para seguir.\nTu sesión sigue abierta.';
  }
  $('pin-olvide').hidden = modoCrearPin;
}

function largoPin() {
  // Cuántos números tiene el PIN guardado (para desbloquear apenas escribes el último)
  if (modoCrearPin) return 0;
  const n = parseInt(localStorage.getItem(CLAVES.pinLargo) || '0', 10);
  return n >= 4 && n <= 6 ? n : 0;
}

function pintarPuntosPin() {
  const caja = $('pin-puntos');
  const total = largoPin() || Math.max(4, pinTecleado.length);
  // Al desbloquear nunca se usa el ✓ (se abre solo). Solo aparece al CREAR un PIN nuevo.
  $('pin-boton').style.visibility = modoCrearPin ? 'visible' : 'hidden';
  caja.innerHTML = '';
  for (let i = 0; i < total; i++) {
    const p = document.createElement('span');
    if (i < pinTecleado.length) p.className = 'lleno';
    caja.append(p);
  }
  caja.setAttribute('aria-label', `${pinTecleado.length} dígitos escritos`);
  $('pin').value = pinTecleado;
}

function teclearPin(d) {
  if (pinTecleado.length >= (largoPin() || 6)) return;
  $('pin-error').textContent = '';
  pinTecleado += d;
  pintarPuntosPin();
  if (modoCrearPin) {
    if (pinTecleado.length === 6) setTimeout(() => enviarPin('auto'), 120);
    return;
  }
  // Desbloqueo automático, como en el celular
  const largo = largoPin();
  if (largo) {
    if (pinTecleado.length === largo) setTimeout(() => enviarPin('auto'), 120);
  } else if (pinTecleado.length >= 4) {
    probarSilencioso(pinTecleado); // aún no sabemos el largo: prueba con 4, 5 y 6 números
  }
}

// Prueba el PIN sin contar error (sirve cuando la app aún no sabe cuántos números tiene tu PIN)
async function probarSilencioso(pin) {
  const hash = await hashPin(pin, localStorage.getItem(CLAVES.pinSalt) || '');
  if (pin !== pinTecleado || $('pantalla-pin').hidden) return; // siguió escribiendo o ya entró
  if (hash === localStorage.getItem(CLAVES.pinHash)) {
    const intentos = leer(CLAVES.intentos, { fallos: 0, hasta: 0 });
    if (Date.now() < intentos.hasta) {
      return errorPin(`Demasiados intentos. Espera ${Math.ceil((intentos.hasta - Date.now()) / 1000)} segundos.`);
    }
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    localStorage.setItem(CLAVES.pinLargo, String(pin.length));
    pinTecleado = '';
    entrar();
  } else if (pin.length === 6) {
    enviarPin('auto'); // con 6 números ya no hay más opciones: cuenta como intento fallido
  }
}

function borrarPin() {
  pinTecleado = pinTecleado.slice(0, -1);
  pintarPuntosPin();
}

function teclaFisicaPin(e) {
  if ($('pantalla-pin').hidden) return;
  if (/^[0-9]$/.test(e.key)) { e.preventDefault(); teclearPin(e.key); }
  else if (e.key === 'Backspace') { e.preventDefault(); borrarPin(); }
  else if (e.key === 'Enter') { e.preventDefault(); enviarPin(); }
}

function errorPin(t) {
  $('pin-error').textContent = t;
  const caja = $('pin-puntos');
  caja.classList.remove('sacudir'); void caja.offsetWidth; caja.classList.add('sacudir');
  if (navigator.vibrate) navigator.vibrate(80);
  pinTecleado = '';
  pintarPuntosPin();
}

let revisandoPin = false;
async function enviarPin(ev) {
  const auto = ev === 'auto';
  if (ev && ev.preventDefault) ev.preventDefault();
  if (revisandoPin) return;
  const pin = pinTecleado;
  if (!/^\d{4,6}$/.test(pin)) {
    if (auto) return;
    $('pin-error').textContent = 'El PIN debe tener entre 4 y 6 números.';
    return;
  }

  if (modoCrearPin) {
    if (pinPrimero === null) {
      pinPrimero = pin;
      pinTecleado = '';
      textosPin();
      pintarPuntosPin();
      return;
    }
    if (pin !== pinPrimero) {
      pinPrimero = null;
      textosPin();
      return errorPin('Los dos PIN no coinciden. Empieza de nuevo.');
    }
    const salt = aHex(crypto.getRandomValues(new Uint8Array(16)));
    localStorage.setItem(CLAVES.pinSalt, salt);
    localStorage.setItem(CLAVES.pinHash, await hashPin(pin, salt));
    localStorage.setItem(CLAVES.pinLargo, String(pin.length));
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    pinTecleado = '';
    return entrar();
  }

  const intentos = leer(CLAVES.intentos, { fallos: 0, hasta: 0 });
  if (Date.now() < intentos.hasta) {
    return errorPin(`Demasiados intentos. Espera ${Math.ceil((intentos.hasta - Date.now()) / 1000)} segundos.`);
  }
  revisandoPin = true;
  const hash = await hashPin(pin, localStorage.getItem(CLAVES.pinSalt) || '');
  revisandoPin = false;

  if (hash === localStorage.getItem(CLAVES.pinHash)) {
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    localStorage.setItem(CLAVES.pinLargo, String(pin.length)); // desde ahora se desbloquea solo
    pinTecleado = '';
    entrar();
  } else {
    intentos.fallos += 1;
    let texto;
    if (intentos.fallos >= MAX_FALLOS_PIN) {
      const castigo = 30000 * (intentos.fallos - MAX_FALLOS_PIN + 1);
      intentos.hasta = Date.now() + castigo;
      texto = `PIN incorrecto. Bloqueado por ${castigo / 1000} segundos.`;
    } else {
      texto = `PIN incorrecto. Te quedan ${MAX_FALLOS_PIN - intentos.fallos} intentos.`;
    }
    guardar(CLAVES.intentos, intentos);
    errorPin(texto);
  }
}

function bloquearApp() {
  sessionStorage.removeItem(SESION);
  detenerTodo();
  prepararPantallaPin();
}

function cambiarPin() {
  if (!confirm('¿Quieres crear un PIN nuevo? El actual dejará de funcionar.')) return;
  localStorage.removeItem(CLAVES.pinHash);
  localStorage.removeItem(CLAVES.pinSalt);
  localStorage.removeItem(CLAVES.pinLargo);
  bloquearApp();
}

// =========================================================
// PANTALLA PRINCIPAL
// =========================================================
function entrar() {
  sessionStorage.setItem(SESION, 'ok');
  mostrar('pantalla-principal');
  detenerTodo();

  desuscribirGeneral.push(onValue(ref(db, '.info/connected'), (s) => {
    conectado = s.val() === true;
    pintarConexion();
  }));
  desuscribirGeneral.push(onValue(ref(db, '.info/serverTimeOffset'), (s) => {
    desfaseServidor = s.val() || 0;
  }));
  // ¿Es administradora? (Las reglas de Firebase deciden; esto solo muestra u oculta el botón.)
  desuscribirGeneral.push(onValue(ref(db, `admins/${usuario.uid}`), (s) => {
    esAdmin = s.val() === true;
    $('ir-admin').hidden = !esAdmin;
    suscribirInvitaciones();
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, () => { esAdmin = false; $('ir-admin').hidden = true; }));
  // Título de la pantalla de inicio ("Mis dispositivos" o el que elijas)
  pintarTitulo(leer(CLAVES.titulo + '.' + usuario.uid, null));
  desuscribirGeneral.push(onValue(ref(db, `usuarios/${usuario.uid}/titulo`), (s) => {
    if (typeof s.val() === 'string') {
      guardar(CLAVES.titulo + '.' + usuario.uid, s.val());
      pintarTitulo(s.val());
    }
  }, () => {}));
  // Tu nombre (el que ven las demás personas)
  miNombre = String(leer(CLAVES.nombre + '.' + usuario.uid, '') || '');
  pintarAvatares();
  desuscribirGeneral.push(onValue(ref(db, `usuarios/${usuario.uid}/nombre`), (s) => {
    if (typeof s.val() === 'string') {
      miNombre = s.val();
      guardar(CLAVES.nombre + '.' + usuario.uid, miNombre);
      if (!$('pantalla-cuenta').hidden) pintarCuenta();
      sincronizarNombre();
      repintarNombres();
    }
  }, () => {}));
  desuscribirGeneral.push(onValue(ref(db, `usuarios/${usuario.uid}/portones`), (s) => {
    portones = s.val() || {};
    pintarSelector();
  }, (err) => mostrarAviso('No se pudo leer tu lista de dispositivos: ' + err.message)));
}

function detenerTodo() {
  desuscribirGeneral.forEach((f) => f());
  desuscribirGeneral = [];
  detenerLista();
  cerrarEdicionTitulo();
  detenerAdmin();
  dejarPorton();
  portones = {};
  portonId = null;
  conectado = false;
  esAdmin = false;
  miNombre = '';
  nombreSincronizado = '';
}

function detenerLista() {
  desuscribirLista.forEach((f) => f());
  desuscribirLista = [];
  resumenPortones = {};
  claveLista = '';
}

// ---------- Título editable ----------
function pintarTitulo(t) {
  $('titulo-inicio').textContent = (t && String(t).trim()) || TITULO_DEFECTO;
}
function editarTitulo() {
  $('titulo-campo').value = $('titulo-inicio').textContent;
  $('titulo-caja').hidden = true;
  $('form-titulo').hidden = false;
  $('titulo-campo').focus();
  $('titulo-campo').select();
}
function cerrarEdicionTitulo() {
  $('titulo-caja').hidden = false;
  $('form-titulo').hidden = true;
}
async function guardarTitulo(ev) {
  ev.preventDefault();
  const t = $('titulo-campo').value.trim().slice(0, 30) || TITULO_DEFECTO;
  pintarTitulo(t);
  cerrarEdicionTitulo();
  guardar(CLAVES.titulo + '.' + usuario.uid, t); // queda en este teléfono aunque falle lo de abajo
  try {
    await set(ref(db, `usuarios/${usuario.uid}/titulo`), t);
  } catch (e) {
    console.warn('Título solo guardado en este teléfono (¿publicaste las reglas nuevas?):', e);
  }
}

// La lista de invitaciones pendientes solo la puede leer la administradora (lo exigen las reglas de Firebase).
let desuscribirInv = null;
function suscribirInvitaciones() {
  if (desuscribirInv) { desuscribirInv(); desuscribirInv = null; }
  datosPorton.invitaciones = {};
  if (!esAdmin || !portonId) return;
  desuscribirInv = onValue(ref(db, `portones/${portonId}/invitaciones`), (s) => {
    datosPorton.invitaciones = s.val() || {};
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, () => {});
}

function dejarPorton() {
  if (desuscribirInv) { desuscribirInv(); desuscribirInv = null; }
  desuscribirPorton.forEach((f) => f());
  desuscribirPorton = [];
  estadoPorton = null;
  datosPorton = { nombre: '', dueno: null, miembros: {}, invitaciones: {}, nombres: {} };
}

function pintarSelector() {
  const ids = Object.keys(portones).filter((k) => portones[k]);
  const select = $('selector-porton');
  select.innerHTML = '';
  $('sin-portones').hidden = ids.length > 0;
  $('con-portones').hidden = ids.length === 0;

  if (ids.length === 0) {
    detenerLista();
    pintarOtros();
    dejarPorton();
    portonId = null;
    pintarEstado();
    actualizarBoton();
    return;
  }

  for (const id of ids) {
    const op = document.createElement('option');
    op.value = id;
    op.textContent = (resumenPortones[id] && resumenPortones[id].nombre) || 'Dispositivo';
    select.append(op);
  }

  // Escucha nombre y estado de cada dispositivo (para las tarjetas chicas).
  // Solo se vuelve a suscribir si cambió la lista de dispositivos.
  const clave = ids.slice().sort().join(',');
  if (clave !== claveLista) {
    detenerLista();
    claveLista = clave;
    for (const id of ids) {
      resumenPortones[id] = { nombre: 'Dispositivo', estado: null };
      desuscribirLista.push(onValue(ref(db, `portones/${id}/nombre`), (s) => {
        resumenPortones[id].nombre = s.val() || 'Dispositivo';
        pintarOtros();
      }, () => {}));
      desuscribirLista.push(onValue(ref(db, `portones/${id}/estado`), (s) => {
        resumenPortones[id].estado = s.val();
        pintarOtros();
      }, () => {}));
    }
  }

  const guardado = leer(CLAVES.ultimoPorton, null);
  const elegido = ids.includes(portonId) ? portonId : (ids.includes(guardado) ? guardado : ids[0]);
  select.value = elegido;
  if (elegido !== portonId || desuscribirPorton.length === 0) seleccionarPorton(elegido);
  pintarOtros();
}

function hace(ts) {
  const seg = Math.max(0, Math.round((ahoraServidor() - ts) / 1000));
  if (seg < 60) return `hace ${seg} s`;
  if (seg < 3600) return `hace ${Math.round(seg / 60)} min`;
  if (seg < 86400) return `hace ${Math.round(seg / 3600)} h`;
  return `hace ${Math.round(seg / 86400)} días`;
}

// Tarjetas chicas de los OTROS dispositivos: al tocarlas pasan a ser el principal
function pintarOtros() {
  const caja = $('otros-portones');
  caja.innerHTML = '';
  for (const [id, r] of Object.entries(resumenPortones)) {
    if (id === portonId) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'porton-chico';
    const info = document.createElement('div');
    const n = document.createElement('span');
    n.className = 'nombre';
    n.textContent = r.nombre;
    const d = document.createElement('span');
    const linea = enLinea(r.estado);
    d.className = 'detalle' + (linea ? '' : ' alerta');
    const punto = document.createElement('span');
    punto.className = 'punto ' + (linea ? 'punto-verde' : 'punto-amarillo');
    const txt = document.createElement('span');
    txt.textContent = linea ? 'En línea'
      : (r.estado && r.estado.latido ? 'Sin señal ' + hace(r.estado.latido) : 'Sin datos del equipo');
    d.append(punto, txt);
    info.append(n, d);
    const c = document.createElement('span');
    c.className = 'cambiar';
    c.textContent = 'Usar';
    b.append(info, c);
    b.setAttribute('aria-label', `Cambiar a ${r.nombre}`);
    b.addEventListener('click', () => { $('selector-porton').value = id; seleccionarPorton(id); window.scrollTo(0, 0); });
    caja.append(b);
  }
  for (const op of $('selector-porton').options) {
    if (resumenPortones[op.value]) op.textContent = resumenPortones[op.value].nombre;
  }
}

function seleccionarPorton(id) {
  dejarPorton();
  portonId = id;
  guardar(CLAVES.ultimoPorton, id);
  const base = `portones/${id}`;

  const sinPermiso = (err) => {
    // Si ya no es miembro (por ejemplo, lo quitaron), limpia su lista
    if (/permission/i.test(String(err && (err.code || err.message)))) {
      remove(ref(db, `usuarios/${usuario.uid}/portones/${id}`)).catch(() => {});
      mostrarAviso('Ya no tienes acceso a uno de tus dispositivos.');
    }
  };

  desuscribirPorton.push(onValue(ref(db, `${base}/nombre`), (s) => {
    datosPorton.nombre = s.val() || 'Dispositivo';
    $('porton-nombre').textContent = datosPorton.nombre;
    $('personas-de').textContent = 'Quién puede abrir ' + datosPorton.nombre;
    $('historial-de').textContent = datosPorton.nombre + ' · últimos 50 movimientos';
    const op = [...$('selector-porton').options].find((o) => o.value === id);
    if (op) op.textContent = datosPorton.nombre;
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, sinPermiso));

  desuscribirPorton.push(onValue(ref(db, `${base}/dueno`), (s) => {
    datosPorton.dueno = s.val();
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
    actualizarBorrarHistorial();
  }, () => {}));

  desuscribirPorton.push(onValue(ref(db, `${base}/miembros`), (s) => {
    datosPorton.miembros = s.val() || {};
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
    sincronizarNombre();
  }, () => {}));

  desuscribirPorton.push(onValue(ref(db, `${base}/nombres`), (s) => {
    datosPorton.nombres = s.val() || {};
    repintarNombres();
    sincronizarNombre();
  }, () => {}));

  suscribirInvitaciones();

  desuscribirPorton.push(onValue(ref(db, `${base}/estado`), (s) => {
    estadoPorton = s.val();
    pintarEstado();
    actualizarBoton();
    if (esperandoId && estadoPorton && estadoPorton.ultimoComandoId === esperandoId) confirmar(esperandoId);
  }, () => {}));

  const q = query(ref(db, `${base}/historial`), orderByChild('ts'), limitToLast(50));
  desuscribirPorton.push(onValue(q, (s) => {
    const lista = [];
    s.forEach((h) => { lista.push({ id: h.key, ...h.val() }); });
    pintarHistorial(lista.reverse());
  }, () => {}));

  pintarEstado();
  actualizarBoton();
  pintarOtros();
}

// ---------- Conexión ----------
function pintarConexion() {
  const punto = $('conexion-punto');
  const texto = $('conexion-texto');
  if (conectado) { punto.className = 'punto punto-verde'; texto.textContent = 'Conectado'; }
  else if (navigator.onLine) { punto.className = 'punto punto-amarillo'; texto.textContent = 'Conectando…'; }
  else { punto.className = 'punto punto-rojo'; texto.textContent = 'Sin conexión'; }
  actualizarBoton();
}

// ---------- Estado del portón ----------
function enLinea(estado) {
  return !!(estado && estado.latido && ahoraServidor() - estado.latido < LATIDO_MAX_MS);
}

function pintarEstado() {
  const el = $('estado-texto');
  const disp = $('dispositivo-texto');
  const punto = $('disp-punto');
  if (!portonId || !estadoPorton) {
    el.textContent = 'Desconocido';
    el.className = 'pastilla estado-desconocido';
    punto.className = 'punto punto-gris';
    disp.textContent = portonId ? 'El equipo aún no ha enviado datos' : '';
    return;
  }
  if (!enLinea(estadoPorton)) {
    el.textContent = 'Sin señal';
    el.className = 'pastilla estado-alerta';
    punto.className = 'punto punto-amarillo';
    disp.textContent = estadoPorton.latido ? 'Última señal ' + hace(estadoPorton.latido) : 'El equipo no está dando señal';
    return;
  }
  const mapa = { abierto: ['Abierto', 'estado-abierto'], cerrado: ['Cerrado', 'estado-cerrado'] };
  const [texto, clase] = mapa[estadoPorton.valor] || ['En línea', 'estado-desconocido'];
  el.textContent = texto;
  el.className = 'pastilla ' + clase;
  punto.className = 'punto punto-verde';
  disp.textContent = 'En línea · señal ' + hace(estadoPorton.latido);
}

// =========================================================
// BOTÓN "ABRIR PORTÓN"
// =========================================================
function configurarBotonAbrir() {
  const boton = $('boton-abrir');
  let timer = null, inicio = 0, animacion = null;

  const animar = () => {
    const p = Math.min((performance.now() - inicio) / MANTENER_MS, 1);
    boton.style.setProperty('--progreso', p);
    if (p < 1) animacion = requestAnimationFrame(animar);
  };
  const terminarAnimacion = () => {
    cancelAnimationFrame(animacion);
    boton.classList.remove('presionando');
    boton.style.setProperty('--progreso', 0);
  };
  const comenzar = () => {
    if (boton.disabled || timer) return;
    inicio = performance.now();
    boton.classList.add('presionando');
    animacion = requestAnimationFrame(animar);
    timer = setTimeout(() => {
      timer = null;
      terminarAnimacion();
      if (navigator.vibrate) navigator.vibrate(60);
      abrirPorton();
    }, MANTENER_MS);
  };
  const cancelar = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    terminarAnimacion();
    $('ultimo-resultado').textContent = 'Mantén presionado un segundo completo.';
  };

  boton.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (boton.setPointerCapture) boton.setPointerCapture(e.pointerId);
    comenzar();
  });
  boton.addEventListener('pointerup', cancelar);
  boton.addEventListener('pointercancel', cancelar);
  boton.addEventListener('contextmenu', (e) => e.preventDefault());
  boton.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); comenzar(); }
  });
  boton.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); cancelar(); }
  });
}

// Qué hará el botón la próxima vez: si el equipo dice "abierto" → cerrar; en cualquier otro caso → abrir.
function accionSiguiente() {
  return estadoPorton && estadoPorton.valor === 'abierto' ? 'cerrar' : 'abrir';
}

function actualizarBoton() {
  const boton = $('boton-abrir');
  const ayuda = $('boton-ayuda');
  const enBloqueo = Date.now() < bloqueoHasta;
  const cierra = accionSiguiente() === 'cerrar';
  boton.querySelector('.boton-titulo').textContent = cierra ? 'CERRAR' : 'ABRIR';
  boton.classList.toggle('modo-cerrar', cierra);
  boton.disabled = !conectado || !portonId || enBloqueo || !navigator.onLine;

  if (!navigator.onLine) ayuda.textContent = 'Sin internet';
  else if (!conectado) ayuda.textContent = 'Conectando con Firebase…';
  else if (!portonId) ayuda.textContent = 'Sin dispositivo asignado';
  else if (esperandoId) ayuda.textContent = 'Enviando orden…';
  else if (enBloqueo) ayuda.textContent = 'Un momento…';
  else ayuda.textContent = 'Mantén presionado';
}

function iniciarBloqueo() {
  bloqueoHasta = Date.now() + BLOQUEO_MS;
  clearInterval(intervaloBloqueo);
  actualizarBoton();
  intervaloBloqueo = setInterval(() => {
    actualizarBoton();
    if (Date.now() >= bloqueoHasta) clearInterval(intervaloBloqueo);
  }, 250);
}

async function abrirPorton() {
  if (Date.now() < bloqueoHasta) return;
  if (!conectado || !portonId || !navigator.onLine) {
    mostrarAviso('No hay conexión con Firebase. El comando NO se envió.');
    return;
  }
  iniciarBloqueo();

  const accion = accionSiguiente();
  accionEnCurso = accion;
  const base = `portones/${portonId}`;
  const id = push(ref(db, `${base}/historial`)).key;
  $('ultimo-resultado').textContent = 'Enviando comando…';

  try {
    // Las reglas RECHAZAN el comando si llega con más de 10 s de atraso (por ejemplo, si quedó en cola sin internet).
    await set(ref(db, `${base}/comando`), {
      accion,
      id,
      uid: usuario.uid,
      ts: serverTimestamp(),
      tsCliente: ahoraServidor(),
    });
  } catch (e) {
    $('ultimo-resultado').textContent = '❌ No se pudo enviar';
    mostrarAviso(traducirErrorDb(e));
    return;
  }

  set(ref(db, `${base}/historial/${id}`), {
    ts: serverTimestamp(),
    uid: usuario.uid,
    correo: usuario.email || '',
    accion,
    resultado: 'Enviado, esperando confirmación…',
  }).catch(() => {});

  $('ultimo-resultado').textContent = 'Orden enviada, esperando al equipo…';
  esperandoId = id;
  actualizarBoton();
  if (estadoPorton && estadoPorton.ultimoComandoId === id) { confirmar(id); return; }

  clearTimeout(timerConfirmacion);
  const pid = portonId;
  timerConfirmacion = setTimeout(() => {
    if (esperandoId !== id) return;
    esperandoId = null;
    actualizarBoton();
    $('ultimo-resultado').textContent = '⚠️ El equipo no respondió. ¿Está encendido y conectado?';
    update(ref(db, `portones/${pid}/historial/${id}`), { resultado: 'Enviado, pero el equipo no confirmó' })
      .catch(() => {});
  }, CONFIRMACION_MS);
}

// Cartelito que sale abajo unos segundos y desaparece solo
let timerToast = null;
function mostrarToast(titulo, detalle, color) {
  const t = $('toast-accion');
  t.querySelector('.toast-punto').className = 'toast-punto ' + (color || 'verde');
  $('toast-titulo').textContent = titulo;
  $('toast-detalle').textContent = detalle || '';
  t.classList.add('visible');
  clearTimeout(timerToast);
  timerToast = setTimeout(() => t.classList.remove('visible'), 3000);
}

function confirmar(id) {
  const cerro = accionEnCurso === 'cerrar';
  esperandoId = null;
  clearTimeout(timerConfirmacion);
  actualizarBoton();
  $('ultimo-resultado').textContent = '';
  mostrarToast(cerro ? 'Cerrado' : 'Abierto', 'por ' + (miNombre ? miNombre.slice(0, NOMBRE_MAX) : 'ti'), cerro ? 'rojo' : 'verde');
  update(ref(db, `portones/${portonId}/historial/${id}`), { resultado: cerro ? 'Confirmado: se cerró' : 'Confirmado: se abrió' })
    .catch(() => {});
}

function traducirErrorDb(e) {
  const t = String((e && (e.code || e.message)) || '');
  if (/permission/i.test(t)) {
    return 'Firebase rechazó la acción: no tienes permiso, se pulsó muy seguido, o la orden llegó atrasada. ' +
           'No se cambió nada.';
  }
  return 'Error de Firebase: ' + ((e && e.message) || t);
}

// =========================================================
// HISTORIAL
// =========================================================
function formatoFecha(ts) {
  const f = typeof ts === 'number' ? new Date(ts) : new Date();
  return f.toLocaleDateString('es-CL') + ' · ' +
    f.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function tipoEvento(r) {
  const res = String(r.resultado || '');
  return res.startsWith('Confirmado') ? 'ok' : (res.includes('no confirmó') ? 'error' : 'pendiente');
}
// Nombre con el que se muestra a una persona: el que ella eligió o, si no eligió, lo que va antes de la @ del correo.
function nombreDe(uid, correo) {
  const n = uid && datosPorton.nombres && datosPorton.nombres[uid];
  if (n) return String(n).slice(0, NOMBRE_MAX);
  return correo ? correo.split('@')[0] : 'Alguien';
}
function esMio(r) {
  return !!usuario && (r.uid ? r.uid === usuario.uid : r.correo === usuario.email);
}
function repintarNombres() {
  if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  if (historialActual) pintarHistorial(historialActual);
}
// Copia tu nombre al dispositivo que estás mirando, para que los demás miembros lo vean.
async function sincronizarNombre() {
  if (!usuario || !portonId || !miNombre) return;
  if (!datosPorton.miembros || !datosPorton.miembros[usuario.uid]) return;
  if (datosPorton.nombres && datosPorton.nombres[usuario.uid] === miNombre) return;
  const clave = portonId + '|' + miNombre;
  if (nombreSincronizado === clave) return;
  nombreSincronizado = clave;
  try { await set(ref(db, `portones/${portonId}/nombres/${usuario.uid}`), miNombre); }
  catch (e) { console.warn('No se pudo copiar tu nombre al dispositivo (¿publicaste las reglas nuevas?):', e); }
}
function etiquetaDia(ts) {
  const f = new Date(typeof ts === 'number' ? ts : Date.now());
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const dia = new Date(f); dia.setHours(0, 0, 0, 0);
  const dif = Math.round((hoy - dia) / 86400000);
  if (dif === 0) return 'HOY';
  if (dif === 1) return 'AYER';
  return f.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
}
function horaCorta(ts) {
  return new Date(typeof ts === 'number' ? ts : Date.now()).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
}

const VERBOS = {
  abrir:  { ok: 'abrió',  error: 'intentó abrir',  pendiente: 'envió la orden' },
  cerrar: { ok: 'cerró',  error: 'intentó cerrar', pendiente: 'envió la orden' },
};
const VERBOS_TU = {
  abrir:  { ok: 'abriste',  error: 'intentaste abrir',  pendiente: 'enviaste la orden' },
  cerrar: { ok: 'cerraste', error: 'intentaste cerrar', pendiente: 'enviaste la orden' },
};
// "Tú abriste", "Rayen cerró"… sale del historial compartido, así que se ve igual en todos los teléfonos.
function fraseEvento(r) {
  const yo = esMio(r);
  const v = (yo ? VERBOS_TU : VERBOS)[r.accion === 'cerrar' ? 'cerrar' : 'abrir'][tipoEvento(r)];
  return yo ? `Tú ${v}` : `${nombreDe(r.uid, r.correo)} ${v}`;
}

// Solo el dueño del dispositivo puede borrar el historial (las reglas de Firebase también lo exigen).
function actualizarBorrarHistorial() {
  $('borrar-historial').hidden = !(soyDueno() && historialActual && historialActual.length > 0);
}
async function borrarHistorial() {
  if (!portonId || !soyDueno()) return;
  if (!confirm(`¿Borrar todo el historial de "${datosPorton.nombre}"?\nNo se puede deshacer.`)) return;
  $('borrar-historial').disabled = true;
  try {
    await remove(ref(db, `portones/${portonId}/historial`));
    mostrarAviso('Historial borrado.');
  } catch (e) {
    mostrarAviso(traducirErrorDb(e));
  } finally {
    $('borrar-historial').disabled = false;
  }
}

function pintarHistorial(lista) {
  historialActual = lista;
  actualizarBorrarHistorial();
  // Línea bajo el botón (pantalla de inicio): el último movimiento, igual para todos
  const ultima = lista[0];
  $('ultima-apertura').textContent = ultima
    ? `${fraseEvento(ultima)} · ${etiquetaDia(ultima.ts).toLowerCase()} ${horaCorta(ultima.ts)}` +
      (tipoEvento(ultima) === 'error' ? ' · sin confirmar' : '')
    : '';

  const caja = $('lista-historial');
  caja.innerHTML = '';
  const accionDe = (r) => (r.accion === 'cerrar' ? 'cerrar' : 'abrir');
  const filtrada = lista.filter((r) => filtroHistorial === 'todo'
    || (filtroHistorial === 'error' ? tipoEvento(r) === 'error' : accionDe(r) === filtroHistorial));
  $('historial-vacio').hidden = filtrada.length > 0;
  $('historial-vacio').textContent = lista.length === 0 ? 'Aún no hay movimientos registrados.' : 'No hay registros con este filtro.';

  let grupo = null, diaActual = null;
  for (const r of filtrada) {
    const dia = etiquetaDia(r.ts);
    if (dia !== diaActual) {
      diaActual = dia;
      grupo = document.createElement('section');
      grupo.className = 'grupo-dia';
      const h = document.createElement('h3');
      h.textContent = dia;
      grupo.append(h);
      caja.append(grupo);
    }
    const tipo = tipoEvento(r);
    const fila = document.createElement('div');
    fila.className = 'evento';
    const ic = document.createElement('span');
    ic.className = 'icono-evento ' + tipo;
    ic.textContent = (esMio(r) && miNombre ? miNombre : nombreDe(r.uid, r.correo)).charAt(0).toUpperCase();
    const info = document.createElement('div');
    const quien = document.createElement('span');
    quien.className = 'quien';
    quien.textContent = fraseEvento(r);
    const que = document.createElement('span');
    que.className = 'que';
    const estadoTxt = tipo === 'ok' ? 'Confirmada por el equipo'
      : (tipo === 'error' ? 'El equipo no respondió' : String(r.resultado || 'Esperando confirmación'));
    que.textContent = `${datosPorton.nombre} · ${estadoTxt}`;
    info.append(quien, que);
    const lado = document.createElement('div');
    lado.className = 'lado';
    const tag = document.createElement('span');
    tag.className = 'tag-accion ' + accionDe(r);
    tag.textContent = accionDe(r) === 'cerrar' ? 'Cierre' : 'Apertura';
    const hora = document.createElement('span');
    hora.className = 'hora';
    hora.textContent = horaCorta(r.ts);
    lado.append(tag, hora);
    fila.append(ic, info, lado);
    grupo.append(fila);
  }
}

// =========================================================
// CÓDIGOS (activación e invitación)
// =========================================================
function codigoAleatorio(prefijo) {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return prefijo + Array.from(bytes, (b) => ALFABETO[b % ALFABETO.length]).join('');
}
// "VA7K3P9QXM" → "VA-7K3P-9QXM"
function formatoCodigo(c) {
  return c.length === 10 ? `${c.slice(0, 2)}-${c.slice(2, 6)}-${c.slice(6)}` : c;
}
// Acepta mayúsculas/minúsculas, espacios y guiones
function normalizarCodigo(t) {
  return String(t).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function abrirAgregar() {
  $('codigo-campo').value = '';
  $('codigo-error').textContent = '';
  mostrar('pantalla-agregar');
  setTimeout(() => $('codigo-campo').focus(), 50);
}

async function activarCodigo(ev) {
  ev.preventDefault();
  const error = (t) => { $('codigo-error').textContent = t; };
  const codigo = normalizarCodigo($('codigo-campo').value);
  if (codigo.length !== 10) return error('El código tiene 10 caracteres, por ejemplo VA-7K3P-9QXM.');

  $('codigo-boton').disabled = true;
  try {
    const snap = await get(ref(db, `codigos/${codigo}`));
    if (!snap.exists()) return error('Ese código no existe. Revisa que esté bien escrito.');
    const { porton, tipo } = snap.val();
    if (portones[porton]) return error('Ya tienes este dispositivo en tu cuenta.');

    const uid = usuario.uid;
    const cambios = {
      [`portones/${porton}/canje/${uid}`]: codigo,
      [`portones/${porton}/miembros/${uid}`]: {
        rol: tipo === 'activacion' ? 'dueno' : 'miembro',
        correo: usuario.email || '',
        desde: serverTimestamp(),
      },
      [`usuarios/${uid}/portones/${porton}`]: true,
    };
    if (tipo === 'activacion') cambios[`portones/${porton}/dueno`] = uid;
    else cambios[`portones/${porton}/invitaciones/${codigo}`] = null; // la invitación se usa una sola vez

    guardar(CLAVES.ultimoPorton, porton); // para que quede seleccionado el portón nuevo
    await update(ref(db), cambios);
    portonId = null;
    pintarSelector();
    mostrar('pantalla-principal');
    mostrarAviso(tipo === 'activacion'
      ? '✅ Dispositivo activado. Eres el dueño: desde "Personas" puedes invitar a tu familia.'
      : '✅ Listo, ya tienes acceso al dispositivo.');
  } catch (e) {
    if (/permission/i.test(String(e.code || e.message))) {
      error('No se pudo usar el código: ya fue usado, la invitación venció o fue cancelada.');
    } else {
      error(traducirErrorDb(e));
    }
  } finally {
    $('codigo-boton').disabled = false;
  }
}

// =========================================================
// PANTALLA "PORTÓN": nombre, personas e invitaciones
// =========================================================
function soyDueno() { return !!usuario && datosPorton.dueno === usuario.uid; }

function abrirPantallaPorton() {
  $('invitacion-nueva').hidden = true;
  pintarPantallaPorton();
  mostrar('pantalla-porton');
}

function pintarPantallaPorton() {
  $('porton-sin').hidden = !!portonId;
  $('porton-con').hidden = !portonId;
  if (!portonId) return;

  const dueno = soyDueno();
  const campo = $('porton-nombre-campo');
  if (document.activeElement !== campo) campo.value = datosPorton.nombre;
  campo.disabled = !dueno;
  $('guardar-nombre').hidden = !dueno;
  $('porton-rol').textContent = dueno
    ? 'Eres el dueño de este dispositivo.'
    : 'Eres miembro de este dispositivo. Solo el dueño puede cambiar el nombre e invitar personas.';
  $('caja-invitar').hidden = !dueno;
  $('caja-salir').hidden = dueno;

  // Personas
  const ul = $('lista-miembros');
  ul.innerHTML = '';
  const miembros = Object.entries(datosPorton.miembros || {})
    .sort((a, b) => (a[1].rol === 'dueno' ? -1 : 1) - (b[1].rol === 'dueno' ? -1 : 1));
  miembros.forEach(([uid, m], i) => {
    const li = document.createElement('li');
    const av = document.createElement('span');
    av.className = 'avatar';
    av.style.background = colorAvatar(uid);
    av.style.color = '#0b0d10';
    av.textContent = nombreDe(uid, m.correo).charAt(0).toUpperCase();
    const info = document.createElement('div');
    info.className = 'info';
    const n = document.createElement('strong');
    n.textContent = nombreDe(uid, m.correo) + (uid === usuario.uid ? ' (tú)' : '');
    const d = document.createElement('span');
    d.textContent = m.correo || '';
    info.append(n, d);
    li.append(av, info);
    if (m.rol === 'dueno') {
      const r = document.createElement('span');
      r.className = 'rol';
      r.textContent = 'Dueño';
      li.append(r);
    } else if (dueno && uid !== usuario.uid) {
      const b = document.createElement('button');
      b.className = 'quitar';
      b.type = 'button';
      b.textContent = '✕';
      b.setAttribute('aria-label', 'Quitar a ' + (m.correo || 'esta persona'));
      b.addEventListener('click', () => quitarMiembro(uid, m.correo));
      li.append(b);
    }
    ul.append(li);
  });

  // Invitaciones pendientes: solo para la administradora
  $('bloque-pendientes').hidden = !esAdmin;
  const ulInv = $('lista-invitaciones');
  ulInv.innerHTML = '';
  if (!esAdmin) return;
  const ahora = ahoraServidor();
  const pendientes = Object.entries(datosPorton.invitaciones || {});
  if (pendientes.length === 0) {
    const li = document.createElement('li');
    li.className = 'texto-suave';
    li.textContent = 'No hay invitaciones pendientes.';
    ulInv.append(li);
  }
  for (const [codigo, inv] of pendientes) {
    const li = document.createElement('li');
    const txt = document.createElement('span');
    const vencida = inv.expira < ahora;
    txt.textContent = formatoCodigo(codigo) + (vencida ? ' · vencida' : ' · vence ' + formatoFecha(inv.expira));
    const b = document.createElement('button');
    b.className = 'boton-mini boton-mini-peligro';
    b.type = 'button';
    b.textContent = vencida ? 'Borrar' : 'Cancelar';
    b.addEventListener('click', () => cancelarInvitacion(codigo));
    li.append(txt, b);
    ulInv.append(li);
  }
}

async function guardarNombre(ev) {
  ev.preventDefault();
  const nombre = $('porton-nombre-campo').value.trim();
  const err = $('err-nombre');
  err.hidden = true;
  $('porton-nombre-campo').classList.remove('campo-error');
  if (!nombre) {
    err.textContent = 'Escribe un nombre (por ejemplo "Casa").';
    err.hidden = false;
    $('porton-nombre-campo').classList.add('campo-error');
    return;
  }
  try {
    await set(ref(db, `portones/${portonId}/nombre`), nombre.slice(0, 40));
    mostrarAviso('Nombre guardado.');
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

async function crearInvitacion() {
  const codigo = codigoAleatorio('IN');
  try {
    await update(ref(db), {
      [`codigos/${codigo}`]: { porton: portonId, tipo: 'invitacion' },
      [`portones/${portonId}/invitaciones/${codigo}`]: {
        creada: serverTimestamp(),
        expira: ahoraServidor() + INVITACION_MS,
        por: usuario.uid,
      },
    });
    $('invitacion-codigo').textContent = formatoCodigo(codigo);
    $('invitacion-nueva').hidden = false;
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

async function compartirInvitacion() {
  const codigo = $('invitacion-codigo').textContent;
  const quien = miNombre || (usuario && usuario.email ? usuario.email.split('@')[0] : 'Una persona');
  const enlace = location.origin + location.pathname.replace(/index\.html$/, '');
  const texto = `Buen día,\n\n` +
    `${quien} te invita a unirte al dispositivo "${datosPorton.nombre}" en Varela Automation.\n\n` +
    `🔑 Tu código de invitación:\n\n      ${codigo}\n\n` +
    `Para activarlo:\n` +
    `1. Abre la app: ${enlace}\n` +
    `2. Crea tu cuenta o inicia sesión\n` +
    `3. Entra a "Agregar dispositivo"\n` +
    `4. Ingresa el código\n\n` +
    `El código tiene una vigencia de 24 horas y puede usarse una sola vez.\n\n` +
    `Quedamos atentos a cualquier consulta.\n` +
    `Saludos cordiales,\n${quien}\nVarela Automation`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Invitación a Varela Automation', text: texto }); } catch { /* cancelado */ }
  } else {
    copiar(texto, $('compartir-invitacion'));
  }
}

async function cancelarInvitacion(codigo) {
  try {
    await update(ref(db), {
      [`codigos/${codigo}`]: null,
      [`portones/${portonId}/invitaciones/${codigo}`]: null,
    });
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

async function quitarMiembro(uid, correo) {
  if (!confirm(`¿Quitar el acceso de ${correo || 'esta persona'}? Ya no podrá usar este dispositivo.`)) return;
  try {
    await update(ref(db), {
      [`portones/${portonId}/miembros/${uid}`]: null,
      [`usuarios/${uid}/portones/${portonId}`]: null,
    });
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

async function salirDelPorton() {
  if (!confirm('¿Salir de este dispositivo? Para volver, el dueño tendrá que invitarte otra vez.')) return;
  const pid = portonId;
  try {
    await update(ref(db), {
      [`portones/${pid}/miembros/${usuario.uid}`]: null,
      [`usuarios/${usuario.uid}/portones/${pid}`]: null,
    });
    localStorage.removeItem(CLAVES.ultimoPorton);
    mostrar('pantalla-principal');
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

// =========================================================
// CUENTA
// =========================================================
function pintarAvatares() {
  if (!usuario) return;
  const letra = (miNombre || usuario.email || '?').charAt(0).toUpperCase();
  const color = colorAvatar(usuario.uid);
  document.querySelectorAll('.avatar-yo').forEach((b) => { b.textContent = letra; b.style.background = color; });
}

function pintarCuenta() {
  pintarAvatares();
  const correo = usuario ? usuario.email || '' : '';
  $('cuenta-correo').textContent = miNombre || correo;
  $('cuenta-sub').textContent = miNombre ? correo : 'Sesión iniciada en este teléfono';
  $('cuenta-uid').textContent = usuario ? usuario.uid : '';
  $('cuenta-inicial').textContent = (miNombre || correo || '?').charAt(0).toUpperCase();
  $('cuenta-inicial').style.background = colorAvatar(usuario && usuario.uid);
  if (document.activeElement !== $('mi-nombre')) $('mi-nombre').value = miNombre;
  $('ir-admin').hidden = !esAdmin;
}
function abrirCuenta() {
  $('mi-nombre-msg').textContent = '';
  pintarCuenta();
  mostrar('pantalla-cuenta');
}
async function guardarMiNombre(ev) {
  ev.preventDefault();
  const msg = $('mi-nombre-msg');
  const n = $('mi-nombre').value.trim().replace(/\s+/g, ' ');
  msg.className = 'chico error';
  if (n.length < 1) { msg.textContent = 'Escribe cómo quieres que te llamen.'; return; }
  if (n.length > NOMBRE_MAX) { msg.textContent = `Máximo ${NOMBRE_MAX} letras (llevas ${n.length}).`; return; }
  $('guardar-mi-nombre').disabled = true;
  try {
    await set(ref(db, `usuarios/${usuario.uid}/nombre`), n);
    miNombre = n;
    guardar(CLAVES.nombre + '.' + usuario.uid, n);
    // Copia el nombre a cada dispositivo donde participas (si alguno falla, no importa: se reintenta al abrirlo)
    const copias = Object.keys(portones || {}).map((pid) =>
      set(ref(db, `portones/${pid}/nombres/${usuario.uid}`), n).catch(() => {}));
    await Promise.all(copias);
    nombreSincronizado = '';
    pintarCuenta();
    repintarNombres();
    msg.className = 'chico texto-suave';
    msg.textContent = 'Listo, ahora te ven como "' + n + '".';
  } catch (e) {
    msg.textContent = traducirErrorDb(e);
  } finally {
    $('guardar-mi-nombre').disabled = false;
  }
}

// =========================================================
// ADMINISTRACIÓN (solo funciona si tu UID está en "admins" en Firebase)
// =========================================================
function abrirAdmin() {
  if (!esAdmin) return;
  $('admin-resultado').hidden = true;
  $('admin-error').textContent = '';
  mostrar('pantalla-admin');
  detenerAdmin();

  let lista = {};
  let creds = {};
  const pintar = () => pintarListaAdmin(lista, creds);
  desuscribirAdmin.push(onValue(ref(db, 'portones'), (s) => { lista = s.val() || {}; pintar(); },
    (e) => { $('admin-error').textContent = traducirErrorDb(e); }));
  desuscribirAdmin.push(onValue(ref(db, 'dispositivos'), (s) => { creds = s.val() || {}; pintar(); }, () => {}));
}

function detenerAdmin() {
  desuscribirAdmin.forEach((f) => f());
  desuscribirAdmin = [];
}

function claveAleatoria() {
  const letras = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (b) => letras[b % letras.length]).join('');
}

function textoEsp32(pid, d) {
  return `PORTON_ID     = "${pid}"\nDISP_CORREO   = "${d.correo}"\nDISP_CLAVE    = "${d.clave}"\n` +
         `FIREBASE_URL  = "${firebaseConfig.databaseURL}"\nFIREBASE_API_KEY = "${firebaseConfig.apiKey}"`;
}

async function crearPortonAdmin(ev) {
  ev.preventDefault();
  const nombre = $('nuevo-nombre').value.trim().slice(0, 40) || 'Dispositivo';
  $('admin-error').textContent = '';
  $('nuevo-boton').disabled = true;

  const pid = push(ref(db, 'portones')).key;
  const codigo = codigoAleatorio('VA');
  const correoDisp = `disp-${pid.toLowerCase().replace(/[^a-z0-9]/g, '')}@dispositivos.varela-automation.app`;
  const claveDisp = claveAleatoria();

  // Crea la cuenta del ESP32 en una "segunda app" para no cerrar tu propia sesión
  let appSecundaria = null;
  try {
    appSecundaria = initializeApp(firebaseConfig, 'secundaria-' + Date.now());
    const auth2 = getAuth(appSecundaria);
    const cred = await createUserWithEmailAndPassword(auth2, correoDisp, claveDisp);
    const uidDisp = cred.user.uid;
    await signOut(auth2);

    await update(ref(db), {
      [`portones/${pid}`]: { nombre, creado: serverTimestamp(), activacion: codigo, dispositivo: uidDisp },
      [`codigos/${codigo}`]: { porton: pid, tipo: 'activacion' },
      [`dispositivos/${pid}`]: { correo: correoDisp, clave: claveDisp, uid: uidDisp },
    });

    $('res-codigo').textContent = formatoCodigo(codigo);
    $('res-esp32').textContent = textoEsp32(pid, { correo: correoDisp, clave: claveDisp });
    $('admin-resultado').hidden = false;
    $('nuevo-nombre').value = 'Dispositivo';
  } catch (e) {
    $('admin-error').textContent = e.code && e.code.startsWith('auth/') ? traducirErrorAuth(e) : traducirErrorDb(e);
  } finally {
    if (appSecundaria) deleteApp(appSecundaria).catch(() => {});
    $('nuevo-boton').disabled = false;
  }
}

function pintarListaAdmin(lista, creds) {
  const ul = $('lista-admin');
  ul.innerHTML = '';
  const entradas = Object.entries(lista).sort((a, b) => (b[1].creado || 0) - (a[1].creado || 0));
  $('admin-vacio').hidden = entradas.length > 0;
  $('cifra-total').textContent = entradas.length;
  $('cifra-activos').textContent = entradas.filter(([, p]) => p.dueno).length;
  $('cifra-linea').textContent = entradas.filter(([, p]) => enLinea(p.estado)).length;

  for (const [pid, p] of entradas) {
    const li = document.createElement('li');
    const cab = document.createElement('div');
    cab.className = 'admin-cabeza';
    const titulo = document.createElement('strong');
    titulo.textContent = p.nombre || pid;
    const est = document.createElement('span');
    const linea = enLinea(p.estado);
    est.className = 'pastilla ' + (linea ? 'estado-abierto' : 'estado-alerta');
    est.textContent = linea ? 'En línea' : 'Sin señal';
    cab.append(titulo, est);

    const dueno = p.dueno && p.miembros && p.miembros[p.dueno] ? p.miembros[p.dueno].correo : null;
    const nMiembros = p.miembros ? Object.keys(p.miembros).length : 0;
    const datos = document.createElement('div');
    datos.className = 'admin-datos';
    const filas = [
      dueno ? `Dueño: ${dueno}` : `Sin activar · código ${formatoCodigo(p.activacion || '')}`,
      `${nMiembros} persona${nMiembros === 1 ? '' : 's'} con acceso`,
      p.creado ? 'Creado el ' + formatoFecha(p.creado).split(' · ')[0] : '',
    ].filter(Boolean);
    for (const t of filas) {
      const sp = document.createElement('span');
      sp.textContent = t;
      datos.append(sp);
    }
    li.append(cab, datos);

    if (creds[pid]) {
      const b = document.createElement('button');
      b.className = 'boton-mini';
      b.type = 'button';
      b.textContent = 'Copiar datos ESP32';
      b.addEventListener('click', () => copiar(textoEsp32(pid, creds[pid]), b));
      li.append(b);
    }
    ul.append(li);
  }
}

// =========================================================
// UTILIDADES Y AVISOS
// =========================================================
async function copiar(texto, boton) {
  const original = boton ? boton.innerHTML : '';
  try {
    await navigator.clipboard.writeText(texto);
    if (boton) boton.textContent = '¡Copiado!';
  } catch {
    if (boton) boton.textContent = 'Cópialo a mano';
  }
  if (boton) setTimeout(() => { boton.innerHTML = original; }, 2000);
}

let timerAviso = null;
// Los avisos se cierran solos a los 8 s (o con la ✕) para no tapar los botones de arriba
function mostrarAviso(texto) {
  $('aviso-texto').textContent = texto;
  $('aviso').hidden = false;
  clearTimeout(timerAviso);
  timerAviso = setTimeout(ocultarAviso, 8000);
}
function ocultarAviso() { $('aviso').hidden = true; }
function actualizarSinInternet() { $('sin-internet').hidden = navigator.onLine; pintarConexion(); }
