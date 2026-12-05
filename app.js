/* =========================================================
   Varela Automation — versión Firebase (Etapa 1)
   JavaScript puro con módulos. Sin frameworks ni build.
   ========================================================= */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getDatabase, ref, onValue, set, update, push, query, orderByChild, limitToLast, serverTimestamp,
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
const LATIDO_MAX_MS = 90000;            // si el ESP32 no da señal en 90 s, se considera desconectado
const AUTOBLOQUEO_MS = 5 * 60 * 1000;
const MAX_FALLOS_PIN = 5;

const $ = (id) => document.getElementById(id);
const PANTALLAS = ['pantalla-cargando', 'pantalla-login', 'pantalla-pin', 'pantalla-principal',
  'pantalla-historial', 'pantalla-cuenta'];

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
let conectado = false;
let desfaseServidor = 0;       // diferencia entre el reloj del celular y el de Firebase
let portones = {};             // { id: true }
let portonId = null;
let estadoPorton = null;       // lo que publica el ESP32
let desuscribirPorton = [];    // funciones para dejar de escuchar el portón anterior
let desuscribirGeneral = [];
let bloqueoHasta = 0;
let intervaloBloqueo = null;
let esperandoId = null;
let timerConfirmacion = null;
let ocultoDesde = 0;
let modoCrearPin = false;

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
  for (const p of PANTALLAS) $(p).hidden = p !== id;
  window.scrollTo(0, 0);
}

function conectarEventos() {
  $('form-login').addEventListener('submit', iniciarSesion);
  $('olvide-clave').addEventListener('click', olvideClave);
  $('form-pin').addEventListener('submit', enviarPin);
  $('ir-historial').addEventListener('click', () => mostrar('pantalla-historial'));
  $('ir-cuenta').addEventListener('click', abrirCuenta);
  $('bloquear').addEventListener('click', bloquearApp);
  document.querySelectorAll('[data-volver]').forEach((b) =>
    b.addEventListener('click', () => mostrar('pantalla-principal')));
  $('cambiar-pin').addEventListener('click', cambiarPin);
  $('cerrar-sesion').addEventListener('click', cerrarSesion);
  $('copiar-uid').addEventListener('click', copiarUid);
  $('aviso-cerrar').addEventListener('click', ocultarAviso);
  $('selector-porton').addEventListener('change', (e) => seleccionarPorton(e.target.value));

  window.addEventListener('online', () => { actualizarSinInternet(); actualizarBoton(); });
  window.addEventListener('offline', () => { actualizarSinInternet(); actualizarBoton(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ocultoDesde = Date.now();
    else if (ocultoDesde && Date.now() - ocultoDesde > AUTOBLOQUEO_MS &&
             sessionStorage.getItem(SESION) === 'ok') bloquearApp();
  });

  // Revisa cada 5 s si el ESP32 sigue dando señal de vida
  setInterval(pintarEstado, 5000);

  configurarBotonAbrir();
}

// =========================================================
// INICIO DE SESIÓN (Firebase Authentication)
// =========================================================
async function iniciarSesion(ev) {
  ev.preventDefault();
  $('login-error').textContent = '';
  $('login-boton').disabled = true;
  try {
    await signInWithEmailAndPassword(auth, $('login-correo').value.trim(), $('login-clave').value);
    $('login-clave').value = '';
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
  if (c.includes('invalid-email')) return 'El correo no tiene un formato válido.';
  if (c.includes('too-many-requests')) return 'Demasiados intentos. Espera unos minutos.';
  if (c.includes('network-request-failed')) return 'Sin conexión a internet.';
  if (c.includes('unauthorized-domain'))
    return 'Este sitio no está autorizado en Firebase (Authentication → Settings → Authorized domains).';
  if (c.includes('operation-not-allowed')) return 'Activa "Correo/contraseña" en Firebase Authentication.';
  return 'No se pudo iniciar sesión: ' + (e.message || c);
}

async function cerrarSesion() {
  if (!confirm('¿Cerrar sesión en este celular? Tendrás que volver a escribir tu correo y contraseña.')) return;
  localStorage.removeItem(CLAVES.pinHash);
  localStorage.removeItem(CLAVES.pinSalt);
  localStorage.removeItem(CLAVES.intentos);
  localStorage.removeItem(CLAVES.ultimoPorton);
  sessionStorage.removeItem(SESION);
  await signOut(auth);
}

// =========================================================
// PIN local (bloqueo rápido del celular)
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

  // ¿Estamos conectados a Firebase?
  desuscribirGeneral.push(onValue(ref(db, '.info/connected'), (s) => {
    conectado = s.val() === true;
    pintarConexion();
  }));
  // Diferencia de reloj con el servidor (para saber si el ESP32 está en línea)
  desuscribirGeneral.push(onValue(ref(db, '.info/serverTimeOffset'), (s) => {
    desfaseServidor = s.val() || 0;
  }));
  // Portones a los que tiene acceso este usuario
  desuscribirGeneral.push(onValue(ref(db, `usuarios/${usuario.uid}/portones`), (s) => {
    portones = s.val() || {};
    pintarSelector();
  }, (err) => mostrarAviso('No se pudo leer tu lista de portones: ' + err.message)));
}

function detenerTodo() {
  desuscribirGeneral.forEach((f) => f());
  desuscribirGeneral = [];
  dejarPorton();
  portones = {};
  portonId = null;
  conectado = false;
}

function dejarPorton() {
  desuscribirPorton.forEach((f) => f());
  desuscribirPorton = [];
  estadoPorton = null;
}

function pintarSelector() {
  const ids = Object.keys(portones).filter((k) => portones[k]);
  const select = $('selector-porton');
  select.innerHTML = '';

  if (ids.length === 0) {
    dejarPorton();
    portonId = null;
    $('selector-porton-caja').hidden = true;
    $('porton-nombre').textContent = 'Sin portones asignados';
    mostrarAviso('Tu cuenta aún no tiene portones. En Cuenta encontrarás tu UID para darte acceso en Firebase.');
    pintarEstado();
    return;
  }

  for (const id of ids) {
    const op = document.createElement('option');
    op.value = id;
    op.textContent = id;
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
  ocultarAviso();
  const base = `portones/${id}`;

  desuscribirPorton.push(onValue(ref(db, `${base}/nombre`), (s) => {
    const nombre = s.val() || id;
    $('porton-nombre').textContent = nombre;
    const op = [...$('selector-porton').options].find((o) => o.value === id);
    if (op) op.textContent = nombre;
  }, (err) => mostrarAviso(traducirErrorDb(err))));

  desuscribirPorton.push(onValue(ref(db, `${base}/estado`), (s) => {
    estadoPorton = s.val();
    pintarEstado();
    // ¿El ESP32 confirmó nuestro último comando?
    if (esperandoId && estadoPorton && estadoPorton.ultimoComandoId === esperandoId) {
      confirmar(esperandoId);
    }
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
function dispositivoEnLinea() {
  if (!estadoPorton || !estadoPorton.latido) return false;
  return (Date.now() + desfaseServidor) - estadoPorton.latido < LATIDO_MAX_MS;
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
  if (!dispositivoEnLinea()) {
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
  const id = push(ref(db, `${base}/historial`)).key; // mismo código para comando e historial
  $('ultimo-resultado').textContent = 'Enviando comando…';

  try {
    // tsCliente: la hora "ahora" según Firebase. Las reglas RECHAZAN el comando si llega
    // con más de 10 s de atraso (por ejemplo, si quedó en cola sin internet).
    await set(ref(db, `${base}/comando`), {
      accion: 'abrir',
      id,
      uid: usuario.uid,
      ts: serverTimestamp(),
      tsCliente: Date.now() + desfaseServidor,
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
  timerConfirmacion = setTimeout(() => {
    if (esperandoId !== id) return;
    esperandoId = null;
    $('ultimo-resultado').textContent = '⚠️ El portón no respondió. ¿Está encendido y conectado?';
    update(ref(db, `${base}/historial/${id}`), { resultado: 'Enviado, pero el portón no confirmó' })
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
    return 'Firebase rechazó la acción: no tienes permiso para este portón, se pulsó muy seguido, ' +
           'o la orden llegó atrasada. No se abrió nada.';
  }
  return 'Error de Firebase: ' + ((e && e.message) || t);
}

// =========================================================
// HISTORIAL
// =========================================================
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
    const fecha = typeof r.ts === 'number' ? new Date(r.ts) : new Date();
    f.textContent = fecha.toLocaleDateString('es-CL') + ' · ' +
      fecha.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
      (r.correo ? ' · ' + r.correo : '');

    const t = document.createElement('div');
    t.className = 'hist-resultado';
    t.textContent = res;
    li.append(f, t);
    ul.append(li);
  }
}

// =========================================================
// CUENTA
// =========================================================
function abrirCuenta() {
  $('cuenta-correo').textContent = usuario ? usuario.email : '';
  $('cuenta-uid').textContent = usuario ? usuario.uid : '';
  mostrar('pantalla-cuenta');
}

async function copiarUid() {
  try {
    await navigator.clipboard.writeText(usuario.uid);
    $('copiar-uid').textContent = '¡Copiado!';
  } catch {
    $('copiar-uid').textContent = 'Cópialo a mano';
  }
  setTimeout(() => { $('copiar-uid').textContent = 'Copiar'; }, 2000);
}

// =========================================================
// AVISOS
// =========================================================
function mostrarAviso(texto) { $('aviso-texto').textContent = texto; $('aviso').hidden = false; }
function ocultarAviso() { $('aviso').hidden = true; }
function actualizarSinInternet() { $('sin-internet').hidden = navigator.onLine; pintarConexion(); }
