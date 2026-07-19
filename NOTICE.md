# Procedencia, licencias y atribución

## Proyecto fuente

Esta aplicación nueva reutiliza recursos y conceptos de
[`iAmRivard/mvp-elsalvador-game`](https://github.com/iAmRivard/mvp-elsalvador-game), publicado bajo
licencia MIT como **El Salvador: Rutas Perdidas**. Se conserva su aviso de copyright en `LICENSE`.

Recursos reutilizados:

- `public/maps/el-salvador.pmtiles`;
- `public/map-assets/styles/el-salvador.json`;
- glyphs locales de Noto Sans;
- cuatro señales WAV sintetizadas de motor, freno, cuenta regresiva y meta;
- geometrías de carrera extraídas de su grafo vial occidental.

No se incluyen Three.js, modelos 3D, historia, misiones, música ni el grafo vial completo.

## Cartografía

El PMTiles es una extracción de **Protomaps Basemap v4**, build diario `20260710`, para el área
`-90.20,13.00,-87.65,14.55` y zooms 0 a 15. El artefacto fue generado con `pmtiles extract` desde
`https://build.protomaps.com/20260710.pmtiles`.

Contiene datos de:

- **OpenStreetMap contributors**, disponibles bajo
  [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/);
- **Natural Earth**, datos de dominio público;
- Protomaps Basemap, cuyo generador y estilos de referencia se publican bajo BSD-3-Clause.

El PMTiles distribuido es un *Produced Work* bajo ODbL. La aplicación muestra permanentemente
`© OpenStreetMap contributors` con enlace a
[openstreetmap.org/copyright](https://www.openstreetmap.org/copyright). Esa atribución no debe
ocultarse ni eliminarse.

## Recorridos de carrera

Los GeoJSON `sprint-centro-v1`, `sprint-escalon-v1` y `sprint-monumento-v1` se extrajeron una sola
vez del grafo vial occidental del proyecto fuente. Dicho grafo deriva de OpenStreetMap mediante el
snapshot nacional de Geofabrik publicado el 12 de julio de 2026 a las 23:45:51 UTC
(`el-salvador-260712.osm.pbf`, MD5 `f3949ed1a850cd4f672fb3ad40033544`). Las geometrías derivadas
conservan ODbL y la atribución OSM.

- Centro: 1,010 m; aristas fuente `2971, 2822, 2770, 2647, 2628, 2610, 2604, 2477, 2321, 2207,
  2128, 2045, 1931, 1890, 1854`.
- Escalón: 999.61 m; aristas fuente `9078, 9217, 9311, 9433, 9524, 9731, 9814`.
- Monumento: 1,092.63 m; aristas fuente `6544, 6595, 6603, 6674, 6748, 6923, 7018, 7032, 7134,
  7197, 7252, 7336, 7347, 7361, 7393, 7432, 7452, 7482, 7493, 7508, 7470`.

## Tipografía y audio

- **Noto Sans** se distribuye bajo SIL Open Font License 1.1.
- Los WAV de motor, freno, cuenta regresiva y meta son señales PCM sintetizadas de forma
  determinista en el proyecto fuente.
- `horn.wav` y `checkpoint.wav` son señales PCM originales de Rodando SV 1.1, sintetizadas offline
  por `scripts/generate-v11-audio.mjs` a 22,050 Hz, mono y 16 bits.

Ninguno de los WAV incorpora grabaciones, muestras descargadas ni contenido generado en runtime.

## Código

El código propio de este repositorio se distribuye bajo MIT, salvo los recursos con licencia
indicada arriba. MapLibre GL JS, PMTiles, React, Socket.IO y las demás dependencias conservan sus
licencias respectivas declaradas por cada paquete.
