# Rodando SV

Juego web 2D de conducción multijugador sobre un mapa autónomo de El Salvador. La versión v1.5 reúne
a los jugadores en paseos públicos de hasta 32 personas, permite compartir invitaciones y ofrece
mangas opcionales de 12 entre Centro, Escalón y Monumento sin abandonar el mismo mundo. Su manejo
sube a 38 m/s, responde antes al joystick y conserva una física idéntica para todos los carros. El
paseo libre puede habilitar `Racha SV`, una recolección ambiental sin ataques ni ventajas físicas.

El proyecto es una aplicación nueva y ligera inspirada en
[`iAmRivard/mvp-elsalvador-game`](https://github.com/iAmRivard/mvp-elsalvador-game). Reutiliza su
cartografía PMTiles, estilo, glyphs Noto Sans, audio sintetizado y geometrías viales extraídas. No
incluye Three.js, historia, misiones, combustible, daños, navegación A*, música, PWA ni el grafo vial
completo en ejecución.

## Qué incluye

- Mapa MapLibre plano y navegable de todo El Salvador, servido desde el mismo origen.
- Movimiento arcade a 38 m/s como máximo, igual para todas las carrocerías y colores.
- Presencia Socket.IO con snapshots a 10 Hz, interpolación visual y reanudación corta por token.
- Paseos públicos efímeros de hasta 32 personas con asignación automática e invitación por enlace.
- Tres carrocerías cosméticas, seis colores y apodo local de 2 a 18 caracteres.
- Carreras opcionales de seis puertas por Centro (1,010 m), Escalón (999.61 m) y Monumento
  (1,092.63 m), con mangas de 12, cola justa y rotación automática mientras el jugador compite.
- Bocina y cuatro mensajes rápidos de proximidad, sin chat libre ni historial.
- Fantasma local v2 del mejor recorrido, sonido por checkpoint, derrape visual y cámara con anticipación.
- Controles WASD/flechas en escritorio; joystick relativo a la pantalla, freno y centrado en móvil.
- Racha SV opcional: chispas compartidas, combo de ocho segundos, aura cosmética y ranking efímero.
- Hasta tres guías ambientales opcionales en paseos con 1–3 personas, con distintivo `GUÍA`, saludo
  inicial y movimiento por rutas locales; no cuentan como personas ni participan en carreras.
- Backend efímero de una sola réplica, sin cuentas, chat, base de datos, Redis ni volúmenes.
- Imagen web Nginx y proceso realtime Node listos para Docker Compose y Dokploy.

La atribución `© OpenStreetMap contributors` permanece visible dentro del juego. Consulta
[`NOTICE.md`](./NOTICE.md) para procedencia y licencias de datos y recursos.

## Requisitos

- Node.js 22.12 o posterior y npm.
- Git LFS para materializar `public/maps/el-salvador.pmtiles` después de clonar.
- Docker con el plugin Compose para validar las imágenes de producción.
- Chromium de Playwright únicamente cuando se ejecuta el smoke de navegador.

## Desarrollo local

```powershell
npm install
npm run dev
```

La web queda en `http://localhost:5173`; Vite redirige `/socket.io/` y `/api/` al proceso realtime en
`http://localhost:3000`. El servidor no solicita geolocalización del dispositivo.

Las variables admitidas están documentadas en `.env.example`:

| Variable | Valor base | Función |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `http://localhost:5173` | Origen permitido para navegador y Socket.IO. En producción debe ser el origen HTTPS exacto. |
| `WORLD_ID` | `san-salvador` | Identificador del único mundo en memoria. |
| `MAX_PLAYERS` | `32` | Límite simultáneo de conexiones. |
| `LOBBY_CAPACITY` | `32` | Capacidad de cada paseo público. No aumenta el límite global. |
| `SNAPSHOT_HZ` | `10` | Frecuencia de snapshots del mundo. |
| `RESUME_TTL_MS` | `20000` | Ventana para recuperar identidad y posición tras desconexión. |
| `GUIDES_ENABLED` | `false` | Habilita el piloto de guías ambientales. Usa `true` solo en el despliegue donde se evaluará. |
| `FREE_ROAM_COLLECTIBLES_ENABLED` | `false` | Habilita Racha SV para todos los paseos del proceso. |
| `LOG_LEVEL` | `info` | Nivel de registro del backend. |

`PORT=3000` se usa solamente para escuchar dentro del contenedor o durante desarrollo.

No se necesita ninguna clave de OpenAI o ElevenLabs. `api-keys.txt` está excluido de Git y del
contexto Docker; no debe copiarse, importarse ni convertirse en variable de Vite.

## Observabilidad y privacidad

El backend emite cada minuto un agregado JSON de salas, ocupación, memoria, retraso máximo del tick,
entradas, reanudaciones, desconexiones, señales sociales, carreras, guías y actividad agregada de
Racha SV.
El cliente solo puede reportar
métricas cerradas de carga, primer movimiento, invitación y profundidad de sesión a 2, 5 y 10
minutos; no existe un evento arbitrario. `map-ready` y la profundidad se separan por la ocupación
humana que había al entrar (`1`, `2-3`, `4-8` o `9+`). Al terminar una sesión, el servidor agrega su
velocidad máxima en `<50%`, `50-80%` o `>80%`, separada por móvil/escritorio. Estos agregados no incluyen apodos, coordenadas, códigos de
sala, tokens ni un identificador persistente de analítica. Los logs salen por stdout para que
Dokploy aplique la retención operativa elegida por quien administra el servidor. Nginx no genera
logs de acceso, evitando registrar IP, User-Agent, códigos de sala o identificadores de transporte.
Las métricas de guías son únicamente contadores agregados (`guideAdded`, `guideRemoved` y
`guideGreetings`): no incluyen identidades, ubicaciones ni datos adicionales del navegador.
Racha SV registra únicamente exposición, primera recolección, cantidad por tipo, hitos y el mejor
resultado dentro de rangos cerrados. Nunca registra la ubicación de una chispa o del jugador.

Los récords y fantasmas del manejo anterior permanecen en `localStorage`, pero v1.3 utiliza claves
v2 nuevas para que los tiempos no mezclen físicas distintas. El juego avisa este reinicio una sola
vez y no borra los datos anteriores.

## Piloto v1.4a de guías

La bandera `GUIDES_ENABLED` permanece apagada por defecto. Al habilitarla, el servidor añade de forma
gradual 3, 2 o 1 guías cuando hay respectivamente 1, 2 o 3 personas activas, y ninguna desde 4. Las
guías usan los tres GeoJSON estáticos incluidos en la imagen de `realtime`; no abren sockets, no
consumen `MAX_PLAYERS`, no aparecen en el contador humano y no entran a parrillas ni rankings.

El piloto debe compararse durante 24–48 horas con el periodo anterior usando profundidad de sesión e
interacciones humanas, además de los contadores agregados de guías. La etiqueta visible `GUÍA` evita
presentarlas como personas reales. No se añadió ninguna dependencia externa ni persistencia.

## Racha SV v1.5

`FREE_ROAM_COLLECTIBLES_ENABLED` permanece apagada por defecto. Cuando vale `true`, cada paseo genera
chispas comunes y raras alrededor de quienes exploran libremente. Pasar sobre ellas aumenta una
racha de ocho segundos y desbloquea tres niveles de aura puramente cosméticos. Las chispas son
compartidas y el servidor determina quién recoge cada una usando el movimiento ya validado.

El HUD muestra la racha, el mejor resultado y una clasificación plegable de la sesión. Al entrar a
la playlist competitiva se ocultan las chispas y se desactiva la recolección para ese jugador; las
carreras, el manejo y sus récords no cambian. El único dato persistente es el mejor personal guardado
en el navegador. Para evaluar esta versión sin mezclar señales, mantén `GUIDES_ENABLED=false`.

## Verificación rápida

```powershell
npm run check:fast
```

Ese comando ejecuta typecheck, unitarias, integración, validación del PMTiles y build de cliente y
servidor. El build también compara `RACE_ROUTES` con los tres GeoJSON, comprueba longitudes, puertas,
límites y procedencia por aristas, y verifica los WAV deterministas de bocina y checkpoint. La
validación de PMTiles falla si el archivo sigue siendo un puntero Git LFS, es demasiado pequeño o no
tiene la cabecera binaria correcta.

Los dos WAV nuevos pueden reproducirse de forma determinista, sin red ni dependencias adicionales:

```powershell
npm run generate:audio
npm run build:server
npm run check:assets
```

Las pruebas de release son deliberadamente cortas:

```powershell
npx playwright install chromium
npm run test:browser
node scripts/check-bundle-secrets.mjs dist
node scripts/check-bundle-budget.mjs dist
```

Playwright ejecuta el mismo flujo en escritorio y Pixel 7: personalización, carga de mapa, dos
participantes visibles, control principal y entrada a la carrera. No se porta la suite extensa del
proyecto fuente.

## Docker local

Define `PUBLIC_ORIGIN` con el origen que usará el navegador y levanta ambos servicios:

```powershell
$env:PUBLIC_ORIGIN = "http://localhost:8080"
docker compose -f docker-compose.yml -f docker-compose.local.yml up --build -d
$env:BASE_URL = "http://localhost:8080"
node tests/docker/smoke.mjs
docker compose -f docker-compose.yml -f docker-compose.local.yml down
```

El smoke comprueba:

- `GET /healthz` del contenedor web;
- `GET /api/healthz` a través del proxy hacia realtime;
- respuesta `206` y cabecera `Content-Range` para PMTiles;
- los tres recorridos GeoJSON y los WAV nuevos servidos con caché inmutable;
- conexión Socket.IO forzada por WebSocket, dos jugadores invitados, un mensaje rápido y salida de carrera;
- ausencia de patrones de claves, nombres de variables sensibles y claves privadas en los bundles.
- rechazo explícito de `api-keys.txt` y presencia de la CSP de mismo origen.

El archivo base solo expone `web:80` y `realtime:3000` dentro de la red privada de Compose. El
override local publica `web` en el puerto 8080 del host para el smoke; no se usa en Dokploy.

El load smoke opcional abre 32 WebSockets, confirma que comparten un paseo de 32, envía movimiento
a 10 Hz y comprueba que ningún snapshot cruza paseos:

```powershell
$env:LOAD_URL = "http://localhost:8080"
npm run test:load
```

La duración y cantidad se ajustan con `LOAD_DURATION_MS` (1–30 segundos) y `LOAD_CLIENTS` (1–32).
Por seguridad, un host que no sea local requiere además `LOAD_ALLOW_REMOTE=1`.
El override local reduce `RESUME_TTL_MS` a un segundo y el load smoke espera a que se liberen las
reservas del smoke anterior; se puede restaurar la ventana normal con `LOCAL_RESUME_TTL_MS=20000`.

## Despliegue en Dokploy

La configuración sigue la guía oficial de
[Docker Compose en Dokploy](https://docs.dokploy.com/docs/core/docker-compose). El proxy conserva
las cabeceras descritas por la guía de
[WebSocket en Traefik](https://doc.traefik.io/traefik/master/user-guides/websocket/).

1. Crea un proyecto de tipo Docker Compose apuntando a este repositorio y a
   `docker-compose.yml`.
2. Configura `PUBLIC_ORIGIN` con el origen HTTPS definitivo, sin una ruta final. Conserva
   `WORLD_ID=san-salvador`, `MAX_PLAYERS=32`, `LOBBY_CAPACITY=32`, `SNAPSHOT_HZ=10`,
   `RESUME_TTL_MS=20000`, `GUIDES_ENABLED=false` y `LOG_LEVEL=info` mientras el juego use una sola
   réplica. Para activar Racha SV añade `FREE_ROAM_COLLECTIBLES_ENABLED=true`.
3. En Domains, asocia el dominio únicamente al servicio `web`, puerto de contenedor `80`, y activa
   HTTPS. No asocies un dominio ni un puerto público al servicio `realtime`.
4. Despliega. Nginx conserva `Upgrade`, `Connection` y `X-Forwarded-Proto`, por lo que Socket.IO usa
   WSS a través del mismo dominio sin una ruta o certificado adicional. El nombre privado
   `realtime` se resuelve por el DNS de Docker al recibir cada solicitud, de modo que Nginx puede
   iniciar mientras Dokploy termina de registrar el segundo contenedor.
5. Comprueba `/healthz` y `/api/healthz` desde el dominio. Luego ejecuta el smoke seguro desde una
   terminal con la variable `DEPLOY_URL` apuntando al origen HTTPS:

```powershell
node tests/docker/wss.mjs
```

El valor de `DEPLOY_URL` puede establecerse como variable de proceso o entorno del job de release.
El test rechaza HTTP para garantizar que realmente valida WSS. Su modo normal no entra al mundo ni
genera presencia; para un canary explícito que también ingrese a una sala, compruebe la ruta activa y
envíe un mensaje rápido, define `SMOKE_FEATURES=1`.

Nginx sirve el PMTiles y los assets con caché inmutable, mantiene `index.html` sin caché, admite una
sola petición Range por respuesta y aplica una CSP de mismo origen. La política también declara el
host actual para WS/WSS, bloquea geolocalización, cámara y micrófono y evita que la aplicación sea
embebida en un frame.

Dokploy debe ejecutar una sola réplica de `realtime`: paseos, invitaciones, carreras, Racha SV y
tokens de reanudación, así como las guías, viven únicamente en memoria. Un paseo se elimina cuando
queda sin jugadores ni reservas de reanudación; cualquier reinicio o despliegue invalida todos los códigos. Escalar
horizontalmente requiere primero un adaptador Socket.IO compartido y almacenamiento distribuido.

El rollback operativo no requiere revertir código: cambia `FREE_ROAM_COLLECTIBLES_ENABLED=false` o
`GUIDES_ENABLED=false`, según el piloto que quieras detener, y vuelve a desplegar. Los jugadores,
carreras y controles continúan funcionando con ambas banderas apagadas.

El Compose de producción usa `expose`, no `ports`, como recomienda la documentación de Domains de
Dokploy. Al asociar el dominio, Dokploy añade su red de Traefik al servicio `web`; la red privada
`backend` permanece compartida entre Nginx y realtime.

## Presupuestos y revisión manual

El motor de mapa se separa en un chunk diferido. Antes de release conviene inspeccionar el build y
mantener el shell inicial por debajo de 200 KiB gzip, LCP por debajo de 2.5 s y juego utilizable en
menos de tres segundos después de `Salir a rodar` con perfil Fast 4G.

La última validación se hace con dos teléfonos reales:

1. Abrir el dominio HTTPS en ambos, elegir perfiles diferentes y entrar.
2. Compartir el enlace del paseo y confirmar que ambos ven los mismos coches y apodos.
3. Con `FREE_ROAM_COLLECTIBLES_ENABLED=true`, confirmar que ambos ven las mismas chispas, recoger
   una, formar una racha y comprobar que el HUD y las chispas se ocultan al competir.
4. Apagar la red de un teléfono durante menos de 20 segundos, reactivarla y confirmar la reanudación.
5. Suscribirse desde ambos y verificar rondas automáticas, la misma cuenta regresiva, rotación de
   ruta, checkpoints, fantasma local y resultados.
6. Probar bocina y mensajes rápidos cerca y lejos; confirmar que no aparecen fuera del paseo.
7. Girar pantalla y comprobar que el joystick siempre mueve hacia el lado indicado, sin salir del área segura.
8. Confirmar que la atribución OSM sigue visible y que no hay solicitudes a OpenAI, ElevenLabs ni
   servicios cartográficos externos.

## Licencia

El código se distribuye bajo MIT. Los datos cartográficos y los recorridos derivados conservan ODbL;
Noto Sans conserva SIL Open Font License 1.1. Consulta [`LICENSE`](./LICENSE) y
[`NOTICE.md`](./NOTICE.md).
