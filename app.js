/* =========================================================
   Varela Automation — versión Firebase (Etapa 1.5)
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

// ---------- Constantes ----------
const CLAVES = {
  pinHash: 'varela.pinHash',
  pinSalt: 'varela.pinSalt',
  intentos: 'varela.intentos',
  ultimoPorton: 'varela.ultimoPorton',
};
const SESION = 'varela.sesion';
const BLOQUEO_MS = 3000;
const MANTENER_MS = 1000;
const CONFIRMACION_MS = 8000;
const LATIDO_MAX_MS = 90000;
const AUTOBLOQUEO_MS = 5 * 60 * 1000;
const INVITACION_MS = 24 * 60 * 60 * 1000;
const MAX_FALLOS_PIN = 5;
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
let datosPorton = { nombre: '', dueno: null, miembros: {}, invitaciones: {} };
let estadoPorton = null;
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
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW:', e));
  }
}

function mostrar(id) {
  ocultarAviso(); // al cambiar de pantalla, el aviso anterior ya no aplica
  for (const p of PANTALLAS) $(p).hidden = p !== id;
  window.scrollTo(0, 0);
}

function conectarEventos() {
  $('form-login').addEventListener('submit', enviarLogin);
  $('olvide-clave').addEventListener('click', olvideClave);
  $('cambiar-modo-login').addEventListener('click', () => ponerModoRegistro(!modoRegistro));
  $('form-pin').addEventListener('submit', enviarPin);
  $('ir-historial').addEventListener('click', () => mostrar('pantalla-historial'));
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
  $('copiar-uid').addEventListener('click', (e) => copiar(usuario.uid, e.target));
  $('aviso-cerrar').addEventListener('click', ocultarAviso);
  $('selector-porton').addEventListener('change', (e) => seleccionarPorton(e.target.value));
  $('form-codigo').addEventListener('submit', activarCodigo);
  $('form-nombre').addEventListener('submit', guardarNombre);
  $('crear-invitacion').addEventListener('click', crearInvitacion);
  $('copiar-invitacion').addEventListener('click', (e) => copiar($('invitacion-codigo').textContent, e.target));
  $('compartir-invitacion').addEventListener('click', compartirInvitacion);
  $('salir-porton').addEventListener('click', salirDelPorton);
  $('form-nuevo-porton').addEventListener('submit', crearPortonAdmin);
  $('copiar-esp32').addEventListener('click', (e) => copiar($('res-esp32').textContent, e.target));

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
  $('login-titulo').textContent = registro ? 'Crear cuenta' : 'Iniciar sesión';
  $('login-boton').textContent = registro ? 'Crear cuenta' : 'Entrar';
  $('login-clave2-caja').hidden = !registro;
  $('login-clave2').required = registro;
  $('olvide-clave').hidden = registro;
  $('login-clave').autocomplete = registro ? 'new-password' : 'current-password';
  $('cambiar-modo-login').textContent = registro
    ? '¿Ya tienes cuenta? Iniciar sesión'
    : '¿No tienes cuenta? Crear cuenta';
  $('login-error').textContent = '';
}

async function enviarLogin(ev) {
  ev.preventDefault();
  const correo = $('login-correo').value.trim();
  const clave = $('login-clave').value;
  $('login-error').textContent = '';

  if (modoRegistro) {
    if (clave.length < 6) { $('login-error').textContent = 'La contraseña debe tener al menos 6 caracteres.'; return; }
    if (clave !== $('login-clave2').value) { $('login-error').textContent = 'Las contraseñas no coinciden.'; return; }
  }

  $('login-boton').disabled = true;
  try {
    if (modoRegistro) await createUserWithEmailAndPassword(auth, correo, clave);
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
  $('pin').value = ''; $('pin2').value = ''; $('pin-error').textContent = '';
  $('pin2').hidden = !modoCrearPin;
  $('pin2').required = modoCrearPin;
  $('pin-titulo').textContent = modoCrearPin ? 'Crea tu PIN' : 'Ingresa tu PIN';
  $('pin-subtitulo').textContent = modoCrearPin
    ? 'Elige un PIN de 4 a 6 números para abrir la app rápido en este celular.'
    : 'Escribe tu PIN de 4 a 6 números.';
  $('pin-boton').textContent = modoCrearPin ? 'Guardar PIN' : 'Entrar';
  mostrar('pantalla-pin');
  setTimeout(() => $('pin').focus(), 50);
}

async function enviarPin(ev) {
  ev.preventDefault();
  const pin = $('pin').value.trim();
  const error = (t) => { $('pin-error').textContent = t; };
  if (!/^\d{4,6}$/.test(pin)) return error('El PIN debe tener entre 4 y 6 números.');

  if (modoCrearPin) {
    if (pin !== $('pin2').value.trim()) return error('Los dos PIN no coinciden.');
    const salt = aHex(crypto.getRandomValues(new Uint8Array(16)));
    localStorage.setItem(CLAVES.pinSalt, salt);
    localStorage.setItem(CLAVES.pinHash, await hashPin(pin, salt));
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    return entrar();
  }

  const intentos = leer(CLAVES.intentos, { fallos: 0, hasta: 0 });
  if (Date.now() < intentos.hasta) {
    return error(`Demasiados intentos. Espera ${Math.ceil((intentos.hasta - Date.now()) / 1000)} segundos.`);
  }
  $('pin-boton').disabled = true;
  const hash = await hashPin(pin, localStorage.getItem(CLAVES.pinSalt) || '');
  $('pin-boton').disabled = false;

  if (hash === localStorage.getItem(CLAVES.pinHash)) {
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    entrar();
  } else {
    intentos.fallos += 1;
    if (intentos.fallos >= MAX_FALLOS_PIN) {
      const castigo = 30000 * (intentos.fallos - MAX_FALLOS_PIN + 1);
      intentos.hasta = Date.now() + castigo;
      error(`PIN incorrecto. Bloqueado por ${castigo / 1000} segundos.`);
    } else {
      error(`PIN incorrecto. Te quedan ${MAX_FALLOS_PIN - intentos.fallos} intentos.`);
    }
    guardar(CLAVES.intentos, intentos);
    $('pin').value = '';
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
  }, () => { esAdmin = false; $('ir-admin').hidden = true; }));
  desuscribirGeneral.push(onValue(ref(db, `usuarios/${usuario.uid}/portones`), (s) => {
    portones = s.val() || {};
    pintarSelector();
  }, (err) => mostrarAviso('No se pudo leer tu lista de portones: ' + err.message)));
}

function detenerTodo() {
  desuscribirGeneral.forEach((f) => f());
  desuscribirGeneral = [];
  detenerAdmin();
  dejarPorton();
  portones = {};
  portonId = null;
  conectado = false;
  esAdmin = false;
}

function dejarPorton() {
  desuscribirPorton.forEach((f) => f());
  desuscribirPorton = [];
  estadoPorton = null;
  datosPorton = { nombre: '', dueno: null, miembros: {}, invitaciones: {} };
}

function pintarSelector() {
  const ids = Object.keys(portones).filter((k) => portones[k]);
  const select = $('selector-porton');
  select.innerHTML = '';
  $('sin-portones').hidden = ids.length > 0;
  $('con-portones').hidden = ids.length === 0;

  if (ids.length === 0) {
    dejarPorton();
    portonId = null;
    pintarEstado();
    actualizarBoton();
    return;
  }

  for (const id of ids) {
    const op = document.createElement('option');
    op.value = id;
    op.textContent = 'Portón';
    select.append(op);
  }
  $('selector-porton-caja').hidden = ids.length < 2;

  const guardado = leer(CLAVES.ultimoPorton, null);
  const elegido = ids.includes(portonId) ? portonId : (ids.includes(guardado) ? guardado : ids[0]);
  select.value = elegido;
  if (elegido !== portonId || desuscribirPorton.length === 0) seleccionarPorton(elegido);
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
      mostrarAviso('Ya no tienes acceso a uno de tus portones.');
    }
  };

  desuscribirPorton.push(onValue(ref(db, `${base}/nombre`), (s) => {
    datosPorton.nombre = s.val() || 'Portón';
    $('porton-nombre').textContent = datosPorton.nombre;
    const op = [...$('selector-porton').options].find((o) => o.value === id);
    if (op) op.textContent = datosPorton.nombre;
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, sinPermiso));

  desuscribirPorton.push(onValue(ref(db, `${base}/dueno`), (s) => {
    datosPorton.dueno = s.val();
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, () => {}));

  desuscribirPorton.push(onValue(ref(db, `${base}/miembros`), (s) => {
    datosPorton.miembros = s.val() || {};
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, () => {}));

  desuscribirPorton.push(onValue(ref(db, `${base}/invitaciones`), (s) => {
    datosPorton.invitaciones = s.val() || {};
    if (!$('pantalla-porton').hidden) pintarPantallaPorton();
  }, () => {}));

  desuscribirPorton.push(onValue(ref(db, `${base}/estado`), (s) => {
    estadoPorton = s.val();
    pintarEstado();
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
  if (!portonId || !estadoPorton) {
    el.textContent = 'Desconocido';
    el.className = 'estado estado-desconocido';
    disp.textContent = portonId ? 'El dispositivo aún no ha enviado datos' : '';
    return;
  }
  if (!enLinea(estadoPorton)) {
    el.textContent = 'Desconectado';
    el.className = 'estado estado-alerta';
    disp.textContent = 'El dispositivo no está dando señal';
    return;
  }
  const mapa = { abierto: ['Abierto', 'estado-abierto'], cerrado: ['Cerrado', 'estado-cerrado'] };
  const [texto, clase] = mapa[estadoPorton.valor] || ['Desconocido', 'estado-desconocido'];
  el.textContent = texto;
  el.className = 'estado ' + clase;
  disp.textContent = 'Dispositivo en línea';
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
    $('ultimo-resultado').textContent = 'Mantén presionado un segundo completo para abrir.';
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

function actualizarBoton() {
  const boton = $('boton-abrir');
  const ayuda = $('boton-ayuda');
  const enBloqueo = Date.now() < bloqueoHasta;
  boton.disabled = !conectado || !portonId || enBloqueo || !navigator.onLine;

  if (!navigator.onLine) ayuda.textContent = 'Sin internet';
  else if (!conectado) ayuda.textContent = 'Conectando con Firebase…';
  else if (!portonId) ayuda.textContent = 'Sin portón asignado';
  else if (enBloqueo) ayuda.textContent = `Espera ${Math.ceil((bloqueoHasta - Date.now()) / 1000)} s`;
  else ayuda.textContent = 'Mantén presionado 1 segundo';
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

  const base = `portones/${portonId}`;
  const id = push(ref(db, `${base}/historial`)).key;
  $('ultimo-resultado').textContent = 'Enviando comando…';

  try {
    // Las reglas RECHAZAN el comando si llega con más de 10 s de atraso (por ejemplo, si quedó en cola sin internet).
    await set(ref(db, `${base}/comando`), {
      accion: 'abrir',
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
    resultado: 'Enviado, esperando confirmación…',
  }).catch(() => {});

  $('ultimo-resultado').textContent = 'Comando enviado, esperando al portón…';
  esperandoId = id;
  if (estadoPorton && estadoPorton.ultimoComandoId === id) { confirmar(id); return; }

  clearTimeout(timerConfirmacion);
  const pid = portonId;
  timerConfirmacion = setTimeout(() => {
    if (esperandoId !== id) return;
    esperandoId = null;
    $('ultimo-resultado').textContent = '⚠️ El portón no respondió. ¿Está encendido y conectado?';
    update(ref(db, `portones/${pid}/historial/${id}`), { resultado: 'Enviado, pero el portón no confirmó' })
      .catch(() => {});
  }, CONFIRMACION_MS);
}

function confirmar(id) {
  esperandoId = null;
  clearTimeout(timerConfirmacion);
  $('ultimo-resultado').textContent = '✅ El portón confirmó la apertura';
  update(ref(db, `portones/${portonId}/historial/${id}`), { resultado: 'Confirmado: el portón se abrió' })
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

function pintarHistorial(lista) {
  const ul = $('lista-historial');
  ul.innerHTML = '';
  $('historial-vacio').hidden = lista.length > 0;
  for (const r of lista) {
    const li = document.createElement('li');
    const res = String(r.resultado || '');
    li.className = res.startsWith('Confirmado') ? 'ok' : (res.includes('no confirmó') ? 'error' : 'pendiente');
    const f = document.createElement('div');
    f.className = 'hist-fecha';
    f.textContent = formatoFecha(r.ts) + (r.correo ? ' · ' + r.correo : '');
    const t = document.createElement('div');
    t.className = 'hist-resultado';
    t.textContent = res;
    li.append(f, t);
    ul.append(li);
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
    if (portones[porton]) return error('Ya tienes este portón en tu cuenta.');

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
      ? '✅ Portón activado. Eres el dueño: desde "Portón" puedes invitar a tu familia.'
      : '✅ Listo, ya tienes acceso al portón.');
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
    ? 'Eres el dueño de este portón.'
    : 'Eres miembro de este portón. Solo el dueño puede cambiar el nombre e invitar personas.';
  $('caja-invitar').hidden = !dueno;
  $('caja-salir').hidden = dueno;

  // Personas
  const ul = $('lista-miembros');
  ul.innerHTML = '';
  const miembros = Object.entries(datosPorton.miembros || {})
    .sort((a, b) => (a[1].rol === 'dueno' ? -1 : 1) - (b[1].rol === 'dueno' ? -1 : 1));
  for (const [uid, m] of miembros) {
    const li = document.createElement('li');
    const txt = document.createElement('span');
    txt.textContent = (m.correo || uid) + (m.rol === 'dueno' ? ' · dueño' : '') +
      (uid === usuario.uid ? ' (tú)' : '');
    li.append(txt);
    if (dueno && uid !== usuario.uid) {
      const b = document.createElement('button');
      b.className = 'boton-mini boton-mini-peligro';
      b.type = 'button';
      b.textContent = 'Quitar';
      b.addEventListener('click', () => quitarMiembro(uid, m.correo));
      li.append(b);
    }
    ul.append(li);
  }

  // Invitaciones pendientes
  const ulInv = $('lista-invitaciones');
  ulInv.innerHTML = '';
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
  if (!nombre) return;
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
  const texto = `Te invito a mi portón "${datosPorton.nombre}" en Varela Automation.\n` +
    `1) Abre ${location.origin}${location.pathname}\n2) Crea tu cuenta\n` +
    `3) Toca "Agregar portón" y escribe el código: ${codigo}\n(Vale por 24 horas y para una sola persona.)`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Invitación Varela Automation', text: texto }); } catch { /* cancelado */ }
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
  if (!confirm(`¿Quitar el acceso de ${correo || 'esta persona'}? Ya no podrá abrir el portón.`)) return;
  try {
    await update(ref(db), {
      [`portones/${portonId}/miembros/${uid}`]: null,
      [`usuarios/${uid}/portones/${portonId}`]: null,
    });
  } catch (e) { mostrarAviso(traducirErrorDb(e)); }
}

async function salirDelPorton() {
  if (!confirm('¿Salir de este portón? Para volver, el dueño tendrá que invitarte otra vez.')) return;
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
function abrirCuenta() {
  $('cuenta-correo').textContent = usuario ? usuario.email : '';
  $('cuenta-uid').textContent = usuario ? usuario.uid : '';
  $('ir-admin').hidden = !esAdmin;
  mostrar('pantalla-cuenta');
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
  const nombre = $('nuevo-nombre').value.trim().slice(0, 40) || 'Portón';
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
    $('nuevo-nombre').value = 'Portón';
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

  for (const [pid, p] of entradas) {
    const li = document.createElement('li');
    const titulo = document.createElement('strong');
    titulo.textContent = p.nombre || pid;

    const dueno = p.dueno && p.miembros && p.miembros[p.dueno] ? p.miembros[p.dueno].correo : null;
    const nMiembros = p.miembros ? Object.keys(p.miembros).length : 0;
    const info = document.createElement('div');
    info.className = 'texto-suave';
    info.textContent = [
      dueno ? `Dueño: ${dueno}` : `Sin activar · código ${formatoCodigo(p.activacion || '')}`,
      `${nMiembros} persona(s)`,
      enLinea(p.estado) ? 'Dispositivo en línea' : 'Dispositivo sin señal',
      p.creado ? 'Creado ' + formatoFecha(p.creado).split(' · ')[0] : '',
    ].filter(Boolean).join(' · ');

    li.append(titulo, info);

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
  const original = boton ? boton.textContent : '';
  try {
    await navigator.clipboard.writeText(texto);
    if (boton) boton.textContent = '¡Copiado!';
  } catch {
    if (boton) boton.textContent = 'Cópialo a mano';
  }
  if (boton) setTimeout(() => { boton.textContent = original; }, 2000);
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
