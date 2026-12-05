/* =========================================================
   Control de Portón — PWA de práctica con MQTT
   JavaScript puro, sin frameworks.
   ========================================================= */
'use strict';

// ---------- Constantes ----------
const CLAVES = {
  pinHash: 'porton.pinHash',
  pinSalt: 'porton.pinSalt',
  config: 'porton.config',
  historial: 'porton.historial',
  intentos: 'porton.intentos',
};
const SESION = 'porton.sesion';         // sessionStorage: se borra al cerrar la app
const BLOQUEO_MS = 3000;                // espera entre pulsaciones
const MANTENER_MS = 1000;               // tiempo que hay que mantener el botón
const CONFIRMACION_MS = 5000;           // tiempo para esperar respuesta del ESP32
const AUTOBLOQUEO_MS = 5 * 60 * 1000;   // pide PIN si la app estuvo 5 min en segundo plano
const MAX_HISTORIAL = 100;
const MAX_FALLOS_PIN = 5;

// ---------- Atajos ----------
const $ = (id) => document.getElementById(id);

function leer(clave, porDefecto) {
  try {
    const v = localStorage.getItem(clave);
    return v === null ? porDefecto : JSON.parse(v);
  } catch {
    return porDefecto;
  }
}
function guardar(clave, valor) {
  try {
    localStorage.setItem(clave, JSON.stringify(valor));
  } catch (e) {
    mostrarAviso('No se pudo guardar en el celular: ' + e.message);
  }
}

// ---------- Estado de la app ----------
let cliente = null;            // cliente MQTT
let conectado = false;
let bloqueoHasta = 0;          // marca de tiempo hasta la que el botón está bloqueado
let intervaloBloqueo = null;
let esperandoId = null;        // id del registro del historial que espera confirmación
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

  if (!window.isSecureContext || !window.crypto || !crypto.subtle) {
    mostrar('pantalla-pin');
    $('pin-titulo').textContent = 'Abre la app por HTTPS';
    $('pin-subtitulo').textContent =
      'Por seguridad, esta app solo funciona desde https:// (por ejemplo GitHub Pages) o desde localhost.';
    $('form-pin').hidden = true;
    return;
  }

  if (sessionStorage.getItem(SESION) === 'ok') {
    entrar();
  } else {
    prepararPantallaPin();
  }
}

function registrarServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((e) => {
      console.warn('No se pudo registrar el service worker:', e);
    });
  }
}

function mostrar(idPantalla) {
  for (const id of ['pantalla-pin', 'pantalla-principal', 'pantalla-config', 'pantalla-historial']) {
    $(id).hidden = id !== idPantalla;
  }
  window.scrollTo(0, 0);
}

function conectarEventos() {
  $('form-pin').addEventListener('submit', enviarPin);
  $('form-config').addEventListener('submit', guardarConfig);
  $('ir-historial').addEventListener('click', () => { pintarHistorial(); mostrar('pantalla-historial'); });
  $('ir-config').addEventListener('click', abrirConfig);
  $('bloquear').addEventListener('click', bloquearApp);
  document.querySelectorAll('[data-volver]').forEach((b) =>
    b.addEventListener('click', () => mostrar('pantalla-principal')));
  $('borrar-historial').addEventListener('click', borrarHistorial);
  $('cambiar-pin').addEventListener('click', cambiarPin);
  $('borrar-todo').addEventListener('click', borrarTodo);
  $('aviso-cerrar').addEventListener('click', ocultarAviso);
  $('ver-clave').addEventListener('click', () => {
    const campo = $('cfg-clave');
    const ver = campo.type === 'password';
    campo.type = ver ? 'text' : 'password';
    $('ver-clave').textContent = ver ? 'Ocultar' : 'Ver';
  });
  $('cfg-tema').addEventListener('input', () => {
    const base = limpiarTema($('cfg-tema').value) || 'casa/porton';
    $('ej-comando').textContent = base + '/comando';
    $('ej-estado').textContent = base + '/estado';
  });

  window.addEventListener('online', () => { actualizarSinInternet(); actualizarBoton(); });
  window.addEventListener('offline', () => { actualizarSinInternet(); actualizarBoton(); });

  // Pide el PIN de nuevo si la app estuvo mucho rato en segundo plano
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      ocultoDesde = Date.now();
    } else if (ocultoDesde && Date.now() - ocultoDesde > AUTOBLOQUEO_MS &&
               sessionStorage.getItem(SESION) === 'ok') {
      bloquearApp();
    }
  });

  configurarBotonAbrir();
}

// =========================================================
// PIN (se guarda solo su "hash", nunca el PIN en sí)
// =========================================================
function aHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// PBKDF2 + SHA-256: convierte el PIN en un código irreversible.
async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const llave = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 150000, hash: 'SHA-256' },
    llave,
    256
  );
  return aHex(new Uint8Array(bits));
}

function prepararPantallaPin() {
  modoCrearPin = !localStorage.getItem(CLAVES.pinHash);
  $('pin').value = '';
  $('pin2').value = '';
  $('pin-error').textContent = '';
  $('pin2').hidden = !modoCrearPin;
  $('pin2').required = modoCrearPin;
  if (modoCrearPin) {
    $('pin-titulo').textContent = 'Crea tu PIN';
    $('pin-subtitulo').textContent = 'Elige un PIN de 4 a 6 números. Lo pediremos cada vez que abras la app.';
    $('pin-boton').textContent = 'Guardar PIN';
  } else {
    $('pin-titulo').textContent = 'Ingresa tu PIN';
    $('pin-subtitulo').textContent = 'Escribe tu PIN de 4 a 6 números.';
    $('pin-boton').textContent = 'Entrar';
  }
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
    const hash = await hashPin(pin, salt);
    localStorage.setItem(CLAVES.pinSalt, salt);
    localStorage.setItem(CLAVES.pinHash, hash);
    guardar(CLAVES.intentos, { fallos: 0, hasta: 0 });
    entrar();
    return;
  }

  // Protección contra adivinar: tras 5 fallos, espera creciente
  const intentos = leer(CLAVES.intentos, { fallos: 0, hasta: 0 });
  if (Date.now() < intentos.hasta) {
    const seg = Math.ceil((intentos.hasta - Date.now()) / 1000);
    return error(`Demasiados intentos. Espera ${seg} segundos.`);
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
      const castigo = 30000 * (intentos.fallos - MAX_FALLOS_PIN + 1); // 30 s, 60 s, 90 s...
      intentos.hasta = Date.now() + castigo;
      error(`PIN incorrecto. Bloqueado por ${castigo / 1000} segundos.`);
    } else {
      error(`PIN incorrecto. Te quedan ${MAX_FALLOS_PIN - intentos.fallos} intentos.`);
    }
    guardar(CLAVES.intentos, intentos);
    $('pin').value = '';
  }
}

function entrar() {
  sessionStorage.setItem(SESION, 'ok');
  $('pin').value = '';
  $('pin2').value = '';
  mostrar('pantalla-principal');
  pintarEstado('desconocido');
  actualizarBoton();

  if (!leer(CLAVES.config, null)) {
    abrirConfig();
    mostrarAviso('Primero configura los datos de tu broker MQTT.');
  } else {
    conectarMQTT();
  }
}

function bloquearApp() {
  sessionStorage.removeItem(SESION);
  desconectarMQTT();
  prepararPantallaPin();
}

function cambiarPin() {
  if (!confirm('¿Quieres crear un PIN nuevo? El actual dejará de funcionar.')) return;
  localStorage.removeItem(CLAVES.pinHash);
  localStorage.removeItem(CLAVES.pinSalt);
  bloquearApp();
}

function borrarTodo() {
  if (!confirm('Se borrarán el PIN, la configuración y el historial de este celular. ¿Continuar?')) return;
  desconectarMQTT();
  Object.values(CLAVES).forEach((c) => localStorage.removeItem(c));
  sessionStorage.removeItem(SESION);
  location.reload();
}

// =========================================================
// CONFIGURACIÓN
// =========================================================
function limpiarTema(t) {
  return t.trim().replace(/^\/+|\/+$/g, '');
}

function abrirConfig() {
  const cfg = leer(CLAVES.config, {});
  $('cfg-host').value = cfg.host || '';
  $('cfg-puerto').value = cfg.puerto || 8084;
  $('cfg-ruta').value = cfg.ruta || '/mqtt';
  $('cfg-usuario').value = cfg.usuario || '';
  $('cfg-clave').value = cfg.clave || '';
  $('cfg-tema').value = cfg.tema || 'casa/porton';
  $('cfg-tema').dispatchEvent(new Event('input'));
  $('cfg-error').textContent = '';
  mostrar('pantalla-config');
}

function guardarConfig(ev) {
  ev.preventDefault();
  const error = (t) => { $('cfg-error').textContent = t; };

  // Quita "wss://", "https://" y barras finales si el usuario las pegó
  const host = $('cfg-host').value.trim().replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '');
  const puerto = parseInt($('cfg-puerto').value, 10);
  let ruta = $('cfg-ruta').value.trim() || '/mqtt';
  if (!ruta.startsWith('/')) ruta = '/' + ruta;
  const tema = limpiarTema($('cfg-tema').value);

  if (!host) return error('Escribe la dirección del broker.');
  if (!(puerto > 0 && puerto < 65536)) return error('El puerto no es válido.');
  if (!tema || /[#+]/.test(tema)) return error('El tema base no puede estar vacío ni tener # o +.');

  guardar(CLAVES.config, {
    host,
    puerto,
    ruta,
    usuario: $('cfg-usuario').value.trim(),
    clave: $('cfg-clave').value,
    tema,
  });
  $('cfg-clave').type = 'password';
  $('ver-clave').textContent = 'Ver';
  mostrar('pantalla-principal');
  conectarMQTT();
}

function temaComando() { return leer(CLAVES.config, {}).tema + '/comando'; }
function temaEstado() { return leer(CLAVES.config, {}).tema + '/estado'; }

// =========================================================
// MQTT
// =========================================================
function conectarMQTT() {
  const cfg = leer(CLAVES.config, null);
  if (!cfg) return;

  if (typeof mqtt === 'undefined') {
    pintarConexion('error');
    mostrarAviso('No se pudo cargar la librería MQTT. Revisa tu internet y vuelve a abrir la app.');
    return;
  }

  desconectarMQTT();
  pintarConexion('conectando');

  const url = `wss://${cfg.host}:${cfg.puerto}${cfg.ruta}`;
  cliente = mqtt.connect(url, {
    username: cfg.usuario,
    password: cfg.clave,
    clientId: 'porton-app-' + Math.random().toString(16).slice(2, 10),
    clean: true,             // sesión limpia: no se guardan mensajes viejos
    reconnectPeriod: 5000,   // reintenta cada 5 s
    connectTimeout: 10000,
    keepalive: 60,           // cada 60 s la app avisa al broker "sigo aquí"
    timerVariant: 'native',  // relojes normales del navegador (más estables en celulares)
    queueQoSZero: false,     // si no hay conexión, NO guarda el comando para después
  });

  cliente.on('connect', () => {
    conectado = true;
    pintarConexion('ok');
    ocultarAviso();

    cliente.subscribe(temaEstado(), { qos: 0 }, (err) => {
      // Si la conexión se cortó antes de responder, no es un error real: se reintentará solo.
      if (err && conectado) mostrarAviso('Conectado, pero no se pudo leer el estado: ' + err.message);
    });
    // Nota: la app NUNCA publica comandos retenidos, y el ESP32 ignora lo que llega
    // en sus primeros 2 segundos de conexión. Así no hay aperturas al reconectar.
  });

  cliente.on('reconnect', () => pintarConexion('conectando'));
  cliente.on('offline', () => { conectado = false; pintarConexion('desconectado'); });
  cliente.on('close', () => { conectado = false; pintarConexion('desconectado'); });

  cliente.on('error', (err) => {
    // Códigos 4 y 5 = usuario/contraseña incorrectos o sin permiso: no sirve reintentar
    if (err && (err.code === 4 || err.code === 5 || err.code === 134 || err.code === 135)) {
      mostrarAviso('Usuario o contraseña MQTT incorrectos (o sin permisos). Revisa la Configuración.');
      desconectarMQTT();
      pintarConexion('error');
    } else if (err && /keepalive/i.test(err.message || '')) {
      mostrarAviso('Se cortó la conexión con el broker. Reconectando sola…');
    } else {
      mostrarAviso('Error de conexión MQTT: ' + (err && err.message ? err.message : 'desconocido'));
    }
  });

  cliente.on('message', (tema, mensaje) => {
    if (tema === temaEstado()) {
      recibirEstado(mensaje.toString().trim().toLowerCase());
    }
  });
}

function desconectarMQTT() {
  if (cliente) {
    cliente.removeAllListeners();
    cliente.end(true);
    cliente = null;
  }
  conectado = false;
  pintarConexion('desconectado');
}

function pintarConexion(estado) {
  const punto = $('conexion-punto');
  const texto = $('conexion-texto');
  const mapa = {
    ok: ['punto-verde', 'Conectado'],
    conectando: ['punto-amarillo', 'Conectando…'],
    desconectado: ['punto-rojo', 'Sin conexión'],
    error: ['punto-rojo', 'Error de conexión'],
  };
  const [clase, etiqueta] = mapa[estado] || mapa.desconectado;
  punto.className = 'punto ' + clase;
  texto.textContent = etiqueta;
  actualizarBoton();
}

// ---------- Estado del portón ----------
function recibirEstado(valor) {
  if (!valor) return; // mensaje vacío: se ignora
  pintarEstado(valor);

  if (valor === 'abierto' && esperandoId) {
    actualizarRegistro(esperandoId, 'Confirmado: el portón se abrió', 'ok');
    $('ultimo-resultado').textContent = '✅ El ESP32 confirmó la apertura';
    esperandoId = null;
    clearTimeout(timerConfirmacion);
  }
}

function pintarEstado(valor) {
  const el = $('estado-texto');
  const mapa = {
    abierto: ['Abierto', 'estado-abierto'],
    cerrado: ['Cerrado', 'estado-cerrado'],
    desconectado: ['ESP32 desconectado', 'estado-alerta'],
  };
  const [texto, clase] = mapa[valor] || ['Desconocido', 'estado-desconocido'];
  el.textContent = texto;
  el.className = 'estado ' + clase;
}

// =========================================================
// BOTÓN "ABRIR PORTÓN" (mantener 1 segundo)
// =========================================================
function configurarBotonAbrir() {
  const boton = $('boton-abrir');
  let timer = null;
  let inicio = 0;
  let animacion = null;

  const animar = () => {
    const p = Math.min((performance.now() - inicio) / MANTENER_MS, 1);
    boton.style.setProperty('--progreso', p);
    if (p < 1) animacion = requestAnimationFrame(animar);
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

  const terminarAnimacion = () => {
    cancelAnimationFrame(animacion);
    boton.classList.remove('presionando');
    boton.style.setProperty('--progreso', 0);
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
  boton.addEventListener('contextmenu', (e) => e.preventDefault()); // evita menú al mantener

  // También funciona con teclado (Espacio o Enter mantenidos)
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

  boton.disabled = !conectado || enBloqueo || !navigator.onLine;

  if (!navigator.onLine) ayuda.textContent = 'Sin internet';
  else if (!conectado) ayuda.textContent = 'Esperando conexión MQTT';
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

function abrirPorton() {
  if (Date.now() < bloqueoHasta) return;

  if (!cliente || !conectado || !navigator.onLine) {
    agregarRegistro('Error: sin conexión, no se envió', 'error');
    mostrarAviso('No hay conexión con el broker. El comando NO se envió.');
    return;
  }

  iniciarBloqueo();
  const registro = agregarRegistro('Enviando…', 'pendiente');
  $('ultimo-resultado').textContent = 'Enviando comando…';

  // QoS 0 y retain=false: se envía una sola vez y NO queda guardado en el broker.
  // Así el portón nunca se abre "solo" cuando algo se reconecta.
  cliente.publish(temaComando(), 'abrir', { qos: 0, retain: false }, (err) => {
    if (err) {
      actualizarRegistro(registro.id, 'Error al enviar: ' + err.message, 'error');
      $('ultimo-resultado').textContent = '❌ No se pudo enviar';
      mostrarAviso('Error al enviar el comando: ' + err.message);
      return;
    }
    actualizarRegistro(registro.id, 'Enviado, esperando confirmación…', 'pendiente');
    $('ultimo-resultado').textContent = 'Comando enviado, esperando al ESP32…';
    esperandoId = registro.id;
    clearTimeout(timerConfirmacion);
    timerConfirmacion = setTimeout(() => {
      if (esperandoId === registro.id) {
        actualizarRegistro(registro.id, 'Enviado, pero el ESP32 no confirmó', 'error');
        $('ultimo-resultado').textContent = '⚠️ El ESP32 no respondió. ¿Está encendido y conectado?';
        esperandoId = null;
      }
    }, CONFIRMACION_MS);
  });
}

// =========================================================
// HISTORIAL
// =========================================================
function agregarRegistro(resultado, tipo) {
  const lista = leer(CLAVES.historial, []);
  const registro = { id: Date.now() + '-' + Math.random().toString(16).slice(2, 6), fecha: new Date().toISOString(), resultado, tipo };
  lista.unshift(registro);
  guardar(CLAVES.historial, lista.slice(0, MAX_HISTORIAL));
  return registro;
}

function actualizarRegistro(id, resultado, tipo) {
  const lista = leer(CLAVES.historial, []);
  const r = lista.find((x) => x.id === id);
  if (r) {
    r.resultado = resultado;
    r.tipo = tipo;
    guardar(CLAVES.historial, lista);
  }
  if (!$('pantalla-historial').hidden) pintarHistorial();
}

function pintarHistorial() {
  const lista = leer(CLAVES.historial, []);
  const ul = $('lista-historial');
  ul.innerHTML = '';
  $('historial-vacio').hidden = lista.length > 0;
  $('borrar-historial').hidden = lista.length === 0;

  for (const r of lista) {
    const fecha = new Date(r.fecha);
    const li = document.createElement('li');
    li.className = r.tipo || '';
    const f = document.createElement('div');
    f.className = 'hist-fecha';
    f.textContent = fecha.toLocaleDateString('es-CL') + ' · ' +
      fecha.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const t = document.createElement('div');
    t.className = 'hist-resultado';
    t.textContent = r.resultado; // textContent evita inyectar HTML
    li.append(f, t);
    ul.append(li);
  }
}

function borrarHistorial() {
  if (!confirm('¿Borrar todo el historial?')) return;
  guardar(CLAVES.historial, []);
  pintarHistorial();
}

// =========================================================
// AVISOS
// =========================================================
function mostrarAviso(texto) {
  $('aviso-texto').textContent = texto;
  $('aviso').hidden = false;
}
function ocultarAviso() {
  $('aviso').hidden = true;
}
function actualizarSinInternet() {
  $('sin-internet').hidden = navigator.onLine;
}
