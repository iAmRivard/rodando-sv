# Rodando SV

MVP web 2D de conducción multijugador sobre un mapa autónomo de El Salvador. Cada jugador aparece
en una calle de San Salvador, puede recorrer libremente el país, ver a las demás personas conectadas
y competir en el sprint corto `sprint-centro-v1`.

El proyecto es una aplicación nueva y ligera inspirada en
[`iAmRivard/mvp-elsalvador-game`](https://github.com/iAmRivard/mvp-elsalvador-game). Reutiliza su
cartografía PMTiles, estilo, glyphs Noto Sans, audio sintetizado y una geometría vial extraída. No
incluye Three.js, historia, misiones, combustible, daños, navegación A*, música, PWA ni el grafo vial
completo en ejecución.

## Qué incluye

- Mapa MapLibre plano y navegable de todo El Salvador, servido desde el mismo origen.
- Movimiento arcade a 26 m/s como máximo, igual para todas las carrocerías y colores.
- Presencia Socket.IO con snapshots a 10 Hz, interpolación visual y reanudación corta por token.
- Tres carrocerías cosméticas, seis colores y apodo local de 2 a 18 caracteres.
- Sprint de 1,010 m con seis puertas, cuenta regresiva compartida y hasta ocho participantes.
- Controles WASD/flechas en escritorio; joystick, freno y centrado en móvil.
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
| `SNAPSHOT_HZ` | `10` | Frecuencia de snapshots del mundo. |
| `RESUME_TTL_MS` | `20000` | Ventana para recuperar identidad y posición tras desconexión. |
| `LOG_LEVEL` | `info` | Nivel de registro del backend. |

`PORT=3000` se usa solamente para escuchar dentro del contenedor o durante desarrollo.

No se necesita ninguna clave de OpenAI o ElevenLabs. `api-keys.txt` está excluido de Git y del
contexto Docker; no debe copiarse, importarse ni convertirse en variable de Vite.

## Verificación rápida

```powershell
npm run check:fast
```

Ese comando ejecuta typecheck, unitarias, integración, validación del PMTiles y build de cliente y
servidor. La validación de PMTiles falla si el archivo sigue siendo un puntero Git LFS, es demasiado
pequeño o no tiene la cabecera binaria correcta.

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
- conexión Socket.IO forzada por WebSocket;
- ausencia de patrones de claves, nombres de variables sensibles y claves privadas en los bundles.
- rechazo explícito de `api-keys.txt` y presencia de la CSP de mismo origen.

El archivo base solo expone `web:80` y `realtime:3000` dentro de la red privada de Compose. El
override local publica `web` en el puerto 8080 del host para el smoke; no se usa en Dokploy.

## Despliegue en Dokploy

La configuración sigue la guía oficial de
[Docker Compose en Dokploy](https://docs.dokploy.com/docs/core/docker-compose). El proxy conserva
las cabeceras descritas por la guía de
[WebSocket en Traefik](https://doc.traefik.io/traefik/master/user-guides/websocket/).

1. Crea un proyecto de tipo Docker Compose apuntando a este repositorio y a
   `docker-compose.yml`.
2. Configura `PUBLIC_ORIGIN` con el origen HTTPS definitivo, sin una ruta final. Conserva
   `WORLD_ID=san-salvador`, `MAX_PLAYERS=32`, `SNAPSHOT_HZ=10`, `RESUME_TTL_MS=20000` y
   `LOG_LEVEL=info` mientras el MVP use una sola réplica.
3. En Domains, asocia el dominio únicamente al servicio `web`, puerto de contenedor `80`, y activa
   HTTPS. No asocies un dominio ni un puerto público al servicio `realtime`.
4. Despliega. Nginx conserva `Upgrade`, `Connection` y `X-Forwarded-Proto`, por lo que Socket.IO usa
   WSS a través del mismo dominio sin una ruta o certificado adicional.
5. Comprueba `/healthz` y `/api/healthz` desde el dominio. Luego ejecuta el smoke seguro desde una
   terminal con la variable `DEPLOY_URL` apuntando al origen HTTPS:

```powershell
node tests/docker/wss.mjs
```

El valor de `DEPLOY_URL` puede establecerse como variable de proceso o entorno del job de release.
El test rechaza HTTP para garantizar que realmente valida WSS.

Nginx sirve el PMTiles y los assets con caché inmutable, mantiene `index.html` sin caché, admite una
sola petición Range por respuesta y aplica una CSP de mismo origen. La política también declara el
host actual para WS/WSS, bloquea geolocalización, cámara y micrófono y evita que la aplicación sea
embebida en un frame.

Dokploy debe ejecutar una sola réplica de `realtime`: el mundo, los tokens de reanudación y el
ranking son memoria local del proceso. Escalar horizontalmente requiere primero un adaptador
Socket.IO compartido y almacenamiento distribuido, ambos fuera de este MVP.

El Compose de producción usa `expose`, no `ports`, como recomienda la documentación de Domains de
Dokploy. Al asociar el dominio, Dokploy añade su red de Traefik al servicio `web`; la red privada
`backend` permanece compartida entre Nginx y realtime.

## Presupuestos y revisión manual

El motor de mapa se separa en un chunk diferido. Antes de release conviene inspeccionar el build y
mantener el shell inicial por debajo de 200 KiB gzip, LCP por debajo de 2.5 s y juego utilizable en
menos de tres segundos después de `Jugar` con perfil Fast 4G.

La última validación se hace con dos teléfonos reales:

1. Abrir el dominio HTTPS en ambos, elegir perfiles diferentes y entrar.
2. Confirmar que los dos coches y apodos aparecen y siguen el movimiento sin saltos grandes.
3. Apagar la red de un teléfono durante menos de 20 segundos, reactivarla y confirmar la reanudación.
4. Unirse al sprint desde ambos, verificar la misma cuenta regresiva, el orden de puertas y el resultado.
5. Girar pantalla, usar joystick, freno y centrado sin que los controles salgan del área segura.
6. Confirmar que la atribución OSM sigue visible y que no hay solicitudes a OpenAI, ElevenLabs ni
   servicios cartográficos externos.

## Licencia

El código se distribuye bajo MIT. Los datos cartográficos y el recorrido derivado conservan ODbL;
Noto Sans conserva SIL Open Font License 1.1. Consulta [`LICENSE`](./LICENSE) y
[`NOTICE.md`](./NOTICE.md).
