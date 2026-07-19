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
- geometría de carrera extraída de su grafo vial occidental.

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

## Recorrido `sprint-centro-v1`

`public/data/sprint-centro-v1.geojson` se extrajo una sola vez del grafo vial occidental del proyecto
fuente. Dicho grafo deriva de OpenStreetMap mediante el snapshot nacional de Geofabrik publicado el
12 de julio de 2026 a las 23:45:51 UTC (`el-salvador-260712.osm.pbf`, MD5
`f3949ed1a850cd4f672fb3ad40033544`). La geometría derivada conserva ODbL y la atribución OSM.

## Tipografía y audio

- **Noto Sans** se distribuye bajo SIL Open Font License 1.1.
- Los cuatro WAV son señales PCM originales sintetizadas de forma determinista en el proyecto
  fuente. No incorporan grabaciones, muestras descargadas ni contenido generado en runtime.

## Código

El código propio de este repositorio se distribuye bajo MIT, salvo los recursos con licencia
indicada arriba. MapLibre GL JS, PMTiles, React, Socket.IO y las demás dependencias conservan sus
licencias respectivas declaradas por cada paquete.

