# Varela Automation — control de portón por MQTT (proyecto de práctica)

App para el celular (PWA) que manda la orden "abrir" a un ESP32 por internet usando **MQTT**.
El ESP32 enciende un LED 1 segundo (más adelante, un relevador) y avisa si el portón está "abierto" o "cerrado".

> ⚠️ **Solo para practicar.** Las credenciales se guardan en el celular sin cifrar.
> No la uses para un portón real sin agregar más seguridad.

---

## 1. ¿Cómo funciona? (explicación sencilla)

Imagina un **tablero de anuncios** en internet (el *broker* MQTT, en este caso HiveMQ Cloud):

- Cada anuncio se pega en un **tema** (como una carpeta con nombre): `casa/porton/comando` y `casa/porton/estado`.
- La **app** pega el anuncio "abrir" en `casa/porton/comando`.
- El **ESP32** está "suscrito" a ese tema: apenas aparece "abrir", enciende el LED.
- Luego el ESP32 pega "abierto" y después "cerrado" en `casa/porton/estado`, y la app lo muestra.

```
 Celular (app)  --"abrir"-->  HiveMQ Cloud  --"abrir"-->  ESP32 (LED)
 Celular (app)  <--"abierto"/"cerrado"--  HiveMQ  <--  ESP32
```

**Palabras clave**

| Palabra | Qué significa |
|---|---|
| Broker | El servidor que recibe y reparte los mensajes (HiveMQ Cloud). |
| Tema (topic) | La "dirección" del mensaje, por ejemplo `casa/porton/comando`. |
| Publicar | Enviar un mensaje a un tema. |
| Suscribirse | Pedir recibir los mensajes de un tema. |
| Mensaje retenido | Un mensaje que el broker guarda y entrega a cualquiera que se conecte después. Lo usamos **solo para el estado**, nunca para el comando. |
| wss:// | Conexión WebSocket segura (cifrada). Es la forma en que un navegador habla MQTT. |
| PWA | Página web que se puede "instalar" en el celular como si fuera una app. |

---

## 2. Archivos

```
porton-pwa/
├── index.html        ← las pantallas (PIN, principal, historial, configuración)
├── styles.css        ← diseño oscuro, botones grandes
├── app.js            ← toda la lógica (PIN, MQTT, botón, historial)
├── manifest.json     ← nombre, iconos y modo "app" para instalarla
├── sw.js             ← service worker: guarda la interfaz para abrir sin internet
├── icons/            ← iconos de la app (192 y 512 px)
└── esp32/porton_esp32/porton_esp32.ino   ← código Arduino (NO se sube a GitHub Pages)
```

**¿Qué hace cada medida de seguridad?**

- **PIN con hash:** el PIN nunca se guarda tal cual; se guarda un código irreversible (PBKDF2-SHA-256 con "sal" aleatoria). Tras 5 errores, la app se bloquea 30 s (y más cada vez).
- **Mantener 1 segundo:** evita aperturas por un toque accidental.
- **Bloqueo de 3 segundos:** después de abrir, el botón se desactiva 3 s. El ESP32 también ignora órdenes repetidas en 3 s.
- **Sin comandos retenidos:** la app publica "abrir" con `retain: false` y QoS 0. Si no hay conexión, el mensaje se descarta (no queda en cola para enviarse "solo" al reconectar).
- **Limpieza al conectar:** la app borra cualquier comando retenido que haya quedado por error en el broker.
- **Ventana de gracia en el ESP32:** ignora órdenes que llegan en los primeros 2 s después de conectarse.
- **Auto-bloqueo:** si la app pasa más de 5 minutos en segundo plano, vuelve a pedir el PIN.

---

## 3. Crear el broker gratis en HiveMQ Cloud

1. Entra a <https://www.hivemq.com/mqtt/cloud-broker/> y crea una cuenta gratis (plan **Serverless / Free**).
2. Crea un **cluster**. Al terminar verás la **Cluster URL**, algo como `abc123def456.s1.eu.hivemq.cloud`. Cópiala.
3. Ve a **Access Management** (o "Credentials") y crea **dos usuarios**:
   - `app-porton` con una contraseña (para el celular).
   - `esp32-porton` con otra contraseña (para el ESP32).
   Dales permiso de **publicar y suscribirse** (Publish and Subscribe).
4. Anota los puertos:
   - **8884** → WebSocket seguro, ruta `/mqtt` (lo usa la **app**).
   - **8883** → MQTT con TLS (lo usa el **ESP32**).

---

## 4. Subir la app a GitHub y activar GitHub Pages

1. Crea una cuenta en <https://github.com> si no tienes.
2. Arriba a la derecha toca **+ → New repository**.
   - Nombre: `porton` (o el que quieras).
   - Marca **Public** (GitHub Pages gratis requiere repositorio público).
   - Toca **Create repository**.
3. En la página del repositorio, toca **uploading an existing file** (o **Add file → Upload files**).
4. Arrastra **estos archivos y la carpeta `icons`**: `index.html`, `styles.css`, `app.js`, `manifest.json`, `sw.js`, `icons/`.
   (La carpeta `esp32` no hace falta subirla; si la subes, revisa que **no** tenga tus contraseñas.)
5. Abajo toca **Commit changes**.
6. Ve a **Settings → Pages** (menú de la izquierda).
7. En **Build and deployment → Source** elige **Deploy from a branch**.
   En **Branch** elige `main` y carpeta `/ (root)`. Toca **Save**.
8. Espera 1–2 minutos y recarga. Aparecerá tu enlace: `https://TU_USUARIO.github.io/porton/`.

> No hay contraseñas en el código: se escriben dentro de la app, en la pantalla Configuración.
> Por eso es seguro que el repositorio sea público.

**Instalarla en el celular**

- **Android (Chrome):** abre el enlace → menú ⋮ → **Instalar app** o **Agregar a pantalla principal**.
- **iPhone (Safari):** abre el enlace → botón Compartir → **Agregar a inicio**.

**Primer uso**

1. Crea tu PIN (4 a 6 números) y repítelo.
2. Se abrirá Configuración. Escribe:
   - Servidor: tu Cluster URL (sin `https://`)
   - Puerto: `8884` · Ruta: `/mqtt`
   - Usuario y contraseña: los de `app-porton`
   - Tema base: `casa/porton`
3. Toca **Guardar y conectar**. El punto debe ponerse **verde**.

**Si cambias el código después:** sube los archivos nuevos y cambia en `sw.js` la línea
`const VERSION = 'varela-v2';` por `'varela-v3'` (y así sucesivamente). Así el celular baja la versión nueva.
Puede que tengas que cerrar y abrir la app dos veces.

---

## 5. Preparar el ESP32 (Arduino IDE)

1. Instala **Arduino IDE 2** desde <https://www.arduino.cc/en/software>.
2. Agrega las placas ESP32: **Herramientas → Placa → Gestor de placas**, busca **esp32** (de Espressif Systems) e instálalo.
3. Instala la librería: **Herramientas → Administrar bibliotecas**, busca **PubSubClient** (de Nick O'Leary) e instálala.
   Las librerías `WiFi` y `WiFiClientSecure` ya vienen con la placa ESP32.
4. Abre `esp32/porton_esp32/porton_esp32.ino` y cambia los datos de la sección **CAMBIA ESTOS DATOS**:
   nombre y clave de tu WiFi, Cluster URL, usuario `esp32-porton` y su contraseña.
5. Elige la placa (**ESP32 Dev Module**, por ejemplo) y el puerto USB. Toca **Subir** (flecha →).
6. Abre el **Monitor serie** a **115200** baudios. Deberías ver:
   ```
   WiFi conectado. IP: 192.168.x.x
   Sincronizando hora... listo.
   Conectando a MQTT ... ¡conectado!
   Estado publicado: cerrado
   ```

**Conexión del LED:** muchas placas traen un LED en el GPIO 2. Si usas uno externo:
GPIO 2 → resistencia de 220 Ω → pata larga del LED → pata corta → GND.

**Cuando pases a un relevador:** usa un **módulo** de relevador (con transistor y diodo incluidos), no un relevador suelto.
Muchos se activan con señal baja: en ese caso cambia `SALIDA_ACTIVA_EN_ALTO` a `false`.
Si vas a conectar algo de 220 V, pide ayuda a alguien con experiencia en electricidad.

**Errores comunes en el Monitor serie**

| Código | Qué significa | Qué hacer |
|---|---|---|
| `-2` | No se pudo abrir la conexión segura | Revisa la Cluster URL, el puerto 8883 y que la hora se haya sincronizado. |
| `-4` | El broker no respondió | Revisa el internet del WiFi. |
| `4` | Usuario o contraseña incorrectos | Revisa los datos de `esp32-porton`. |
| `5` | Sin permiso | En HiveMQ dale permiso de publicar y suscribirse. |

---

## 6. Lista de pruebas

Marca cada una cuando funcione.

**PIN**
- [ ] La primera vez pide **crear** el PIN y repetirlo.
- [ ] Un PIN de 3 números o con letras muestra error.
- [ ] Si los dos PIN no coinciden, muestra error.
- [ ] Al cerrar la app y abrirla de nuevo, pide el PIN.
- [ ] 5 PIN incorrectos seguidos bloquean el ingreso 30 segundos.
- [ ] En el navegador (F12 → Application → Local Storage) **no** aparece el PIN, solo un código largo.
- [ ] "Bloquear" vuelve a la pantalla de PIN.

**Configuración y conexión**
- [ ] Sin configuración, la app te lleva a Configuración.
- [ ] Con datos correctos, el punto pasa de amarillo (Conectando…) a **verde** (Conectado).
- [ ] Con contraseña incorrecta aparece el aviso "Usuario o contraseña MQTT incorrectos".
- [ ] Con un servidor que no existe, el punto queda rojo/amarillo y aparece un aviso de error.
- [ ] Se ve el aviso amarillo "Solo para práctica".

**Botón**
- [ ] Sin conexión, el botón está gris y no responde.
- [ ] Un toque corto **no** abre: dice "Mantén presionado un segundo completo".
- [ ] Mantener 1 segundo llena el anillo y envía la orden; el LED se enciende ~1 s.
- [ ] Después de abrir, el botón muestra "Espera 3 s" y no responde durante 3 segundos.
- [ ] El estado cambia a **Abierto** y luego a **Cerrado**.

**Historial**
- [ ] Cada apertura queda con fecha, hora y resultado ("Confirmado: el portón se abrió").
- [ ] Con el ESP32 apagado, el resultado dice "Enviado, pero el ESP32 no confirmó".
- [ ] El historial sigue ahí después de cerrar y abrir la app.
- [ ] "Borrar historial" lo vacía.

**Seguridad al reconectar (las más importantes)**
- [ ] Desconecta el ESP32 y vuelve a conectarlo: el LED **no** se enciende solo.
- [ ] Apaga el WiFi del celular, toca el botón (no debería dejarte), vuelve a encender el WiFi: el LED **no** se enciende solo.
- [ ] Reinicia el ESP32 (botón EN): arranca con el LED apagado y publica "cerrado".
- [ ] Desenchufa el ESP32: en menos de ~1 minuto la app muestra "ESP32 desconectado".
- [ ] Toca dos veces seguidas muy rápido (en dos celulares, por ejemplo): el ESP32 solo actúa una vez cada 3 s.

**PWA / sin internet**
- [ ] En Android aparece la opción "Instalar app" y se abre a pantalla completa, con su icono.
- [ ] Con el modo avión activado, la app igual abre (muestra el aviso "Sin internet") y el botón está desactivado.
- [ ] Al volver el internet, se reconecta sola (punto verde) sin tocar nada.

**Prueba extra sin ESP32 (opcional)**
En HiveMQ Cloud hay un **Web Client**: conéctate, suscríbete a `casa/porton/#` y toca el botón de la app.
Deberías ver llegar "abrir". También puedes publicar "abierto" en `casa/porton/estado` y ver que la app lo muestra.
