# Transport · La Cápsula Digital

Aplicación de gestión de una furgoneta. Arquitectura actual: **GitHub Pages + Supabase**. No requiere Render, servidor Node, servicio de vídeo externo ni disco persistente de pago. Google Maps Platform se utiliza para mapas y rutas.

## Activación

### 1. GitHub Pages

En [Settings → Pages](https://github.com/lacapsuladigital/transport/settings/pages), elige **Deploy from a branch**, rama **main**, carpeta **/docs** y guarda. La carpeta raíz también funciona mediante un enlace de apertura a /docs/. La dirección de entrada es https://lacapsuladigital.github.io/transport/. Comprueba que HTTPS esté activado.

### 2. Supabase

El proyecto compartido con Llegenda conserva su ID. Transport utiliza un esquema privado `transport_private`, cinco RPC públicas con permisos específicos y la función Edge `transport-route`. La tabla `public.material` y la función `llegenda` mantienen sus nombres y no se migran. El frontend contiene exclusivamente la URL y una clave publicable, nunca una clave de servicio.

En un proyecto nuevo se instala `supabase/setup.sql` y se despliega `supabase/functions/transport-route` con verificación JWT. En el proyecto compartido, el esquema y la función ya se desplegaron.

Crea **un usuario de equipo** en Authentication → Users → Add user → Create user (correo y contraseña, confirmar correo desde el panel). Añade su correo en esta consulta en SQL Editor:

```sql
insert into transport_private.members(user_id, role)
select id, 'team' from auth.users where email = 'CORREO_EQUIPO'
on conflict(user_id) do update set role=excluded.role;
select role,count(*) from transport_private.members group by role;
```

Debe aparecer el rol team. El mismo acceso se puede usar en varios dispositivos y cada pantalla tiene un selector Local / Conductor. También se permiten cuentas de equipo adicionales y, por compatibilidad, cuentas de rol fijo local o driver. Solo los usuarios incluidos en esta tabla pueden acceder a Transport. No hace falta cambiar la configuración de autenticación de Llegenda. En instalaciones anteriores, aplica la actualización `supabase/team-access.sql` una sola vez (ya instalada en el proyecto compartido).

### 3. Google Maps

En el proyecto de Google Cloud habilita Maps JavaScript API y Routes API con facturación y límites. Crea dos claves, una restringida a la API de mapas y a la URL de GitHub Pages, y otra restringida a Routes API. Nunca publiques la clave de Routes.

En Supabase → Edge Functions → Secrets añade:

| Secret | Valor |
| --- | --- |
| TRANSPORT_MAPS_KEY | Clave de Maps JavaScript API, destinada al navegador |
| TRANSPORT_ROUTES_KEY | Clave privada de Routes API |
| TRANSPORT_BASE_ADDRESS | Dirección completa del local (origen previsto y destino final de vuelta) |

La función obtiene las claves desde Supabase y entrega la clave de navegador únicamente después de verificar la pertenencia a Transport. La dirección del local se utiliza antes de iniciar el viaje. No se requiere clave Waze.

## Funcionamiento

- Para paradas y frecuentados, la dirección se introduce en cinco campos (vía, nombre de la vía, número, código postal de cinco dígitos y población). El servidor forma la dirección completa de España para Maps y Routes. Las fichas anteriores conservan sus direcciones; al editarlas se muestra el texto original y se pide revisar los campos. En instalaciones previas se aplica `supabase/structured-addresses.sql`.
- La interfaz está en catalán, con naranja como color principal. En modo conductor, el GPS sigue la furgoneta en el mapa de Google y muestra las paradas ordenadas, distancias y tiempos. La vista independiente «Indicacions» ofrece maniobras, distancia al giro y voz opcional, sin mapa visible, para respetar las condiciones EEE de Routes API (https://developers.google.com/maps/comms/eea/routes). Permite mantener la pantalla activa si el navegador es compatible. Durante la marcha se simplifica la interfaz, se ocultan los controles de gestión y se suspenden las indicaciones precisas si se pierde el GPS. No sustituye una prueba de navegación real.
- Ambos perfiles reciben los cambios mediante consultas a Supabase cada tres segundos. Los datos se guardan en Postgres. El perfil del local gestiona las paradas, los frecuentados y el historial; el conductor puede empezar el recorrido, compartir el GPS y marcar las entregas.
- El GPS se envía hasta una vez cada cinco segundos y el servidor descarta saltos. Solo un dispositivo puede compartir GPS por ruta a la vez; tras detenerlo o pasar 30 segundos sin señal puede tomar el relevo otro móvil. Los kilómetros recorridos son estimaciones, no odómetro.
- Google recalcula el itinerario al cambiar las paradas y cada dos minutos durante el viaje, cuando al menos un perfil está conectado. Solo se concede un cálculo simultáneo. Sin horarios compara hasta seis destinos finales con la optimización geográfica de Google. Con horarios prueba todos los órdenes de hasta tres paradas y, para más paradas, usa una búsqueda acotada para proponer itinerarios según las franjas; compara las duraciones de tráfico reales devueltas por Google para cada orden (máximo seis solicitudes Compute Routes en total). Prioriza minimizar incumplimientos, retrasos y tiempo total (conducción, espera y servicio). No garantiza un óptimo global en rutas largas; avisa de conflictos en vez de ocultarlos. Si el GPS se desvía sostenidamente de la ruta, se solicita un recálculo anticipado (limitado a uno cada 45 segundos, además del control de concurrencia normal). El conductor no tiene que salir de Transport. Waze queda como enlace opcional del perfil local; no ofrece un feed público de rutas y tiempos para combinarlo con Google. Las indicaciones se solicitan a Google en catalán. Para una instalación previa aplica también supabase/navigation.sql y despliega transport-route.
- Las paradas tienen tipo (entrega, recogida o compra/gestión), disponibilidad flexible, cita de 30 minutos con fecha, o hasta dos intervalos de apertura del mismo día (p. ej. mañana y tarde). Se pueden guardar en lugares habituales: al reutilizar una cita, la fecha se toma del día de la salida prevista o del día actual. El tiempo de servicio es configurable (5 min predeterminados en fichas nuevas; los registros históricos sin duración siguen siendo 0). La planificación usa Europe/Madrid, distingue llegada física, espera, servicio y hora final; una parada debe caber incluyendo el tiempo de servicio. Los horarios de apertura se aplican al día de salida, no se consultan automáticamente los horarios comerciales ni se distinguen los días de la semana.
- El local puede indicar una salida prevista antes de iniciar la ruta, incluso para el día siguiente. Se usa la previsión de tráfico de Google para la hora indicada cuando es futura; al iniciar, el GPS y la hora real prevalecen. Una demora o espera posterior puede alterar el tráfico real, por lo que las horas se recalculan durante el trayecto. La vista previa se conserva hasta que se modifica o se pulsa «Desa i recalcula» (el mismo cálculo está limitado a 45 segundos). Para instalaciones previas aplica `supabase/schedules.sql` y `supabase/planned-departure.sql`, y despliega la función con `schedule.js`.
- La cámara se activa desde el móvil, sin audio. El local solicita una vista de cinco minutos. Se envían imágenes JPEG de baja resolución, hasta una por segundo y solo cuando el local solicita verlas, mediante dos canales privados de Supabase Realtime. No se almacenan ni se reproducen imágenes antiguas. La señal puede pausarse cuando no hay conexión. El modo ahorra datos, pero depende de las cuotas y cobertura. No es vídeo de 30 fps.
- Mantén la web abierta y la pantalla activa en el teléfono: iOS/Android pueden detener GPS y cámara cuando se bloquea el móvil o se cambia de aplicación. Usa los controles en parado.
- Las sesiones Auth y el modo de uso se guardan en la pestaña del navegador. Cerrar sesión en un dispositivo no desconecta el resto. Con una cuenta compartida, no se puede atribuir cada acción a una persona concreta. Antes de trabajar con datos reales, informa al conductor, revisa acceso, retención, backups y borrado. El historial conserva hasta 50 rutas en la vista, aunque se guardan todas en base de datos. No hay purga automática.

## Verificaciones

`supabase/test.sql` comprueba permisos, ruta, GPS, historial y autorizaciones de la cámara usando una transacción con rollback (ejecutar solo en una base Transport nueva o de pruebas). `npm test` comprueba el planificador y la gestión de horarios; el frontend está en `docs/`. El servidor Node de la primera versión se conserva en el historial Git, sin ser necesario para la aplicación.


### Tornada al local, pantalla completa i mapa de llocs habituals

- La tornada a `TRANSPORT_BASE_ADDRESS` és el destí fix final de totes les rutes. Els quilòmetres i l’hora de fi prevista inclouen el retorn. La ruta activa no es tanca fins que el conductor confirma que ha tornat; el GPS segueix compartint la distància fins al tancament. Màxim de 25 parades pendents més la tornada, límit d'intermedis de Routes API.
- En navegació, el botó de pantalla completa amplia el mapa i els controls, incloent-hi la pròxima parada i l'ETA. Hi ha un mode d'indicacions a la mateixa pantalla que amaga el mapa mentre mostra els girs, d'acord amb les condicions EEA de Google.
- A Llocs habituals, activa **Geocoding API** al mateix projecte de Google Cloud i afegeix-la a les restriccions de la clau del navegador (`TRANSPORT_MAPS_KEY`), al costat de Maps JavaScript API. Les cerques d'adreces es fan en carregar la llista filtrada, sense repetir-les a cada sincronització. Comprova les ubicacions; es poden situar manualment al mapa sense Geocoding API. El pin manual és només de visualització, el càlcul de rutes continua emprant l'adreça.
- Actualització d'instal·lacions existents: aplica `supabase/return-and-places.sql` i torna a desplegar `transport-route` amb els tres fitxers de la funció. No es canvien els llocs, parades ni historial existents.

### Navegació GPS · mapa vectorial

- Color principal `#FF9200`; llocs habituals amb marcadors numerats de gran contrast (mateix número al mapa i a la llista filtrada).
- A la pantalla completa del conductor, el mapa vectorial es posa en el sentit de la marxa, amb inclinació, zoom adaptatiu a la velocitat i alternativa amb el nord a dalt. Si el dispositiu no admet el mapa vectorial, es conserva el mapa 2D.
- La funció `transport-route` inclou la polilínia d'alta qualitat de cada tram, separada dels passos. La navegació ajusta la posició a la ruta només quan el GPS, el rumb i la continuïtat són coherents; si no, mostra la posició GPS i el seu marge d'error. Interpola entre fixacions, sense extrapolar cap posició no mesurada. El tram actual i la part pendent es destaquen; les estimacions de distància i ETA es calculen proporcionalment al tram de Google i s'actualitzen amb el trànsit en els recàlculs existents.
- Es descarten fixacions antigues i salts de GPS impossibles. Una desviació persistent (tres fixacions durant almenys 4,5 s) sol·licita el recàlcul, respectant el límit de 45 s del servidor. Els horaris i la tornada continuen formant part de l'optimització.
- No s'afegeixen claus, APIs o serveis. Cal tornar a desplegar la funció amb `plan.js` actualitzat. Una ruta prèviament calculada obtindrà les geometries per tram en el següent recàlcul.
- L'ETA en directe, la posició ajustada i la velocitat GPS són estimacions. Funciona amb el navegador en primer pla, però no substitueix les capacitats d'un SDK de navegació natiu. Els passos gir a gir es mostren únicament quan el mapa està ocult per respectar les condicions EEA de Routes API.

### Conductor i estadístiques

- **Mapa** és la vista general 2D; **Indicacions** és la vista de conducció en perspectiva amb el vehicle, el traçat, l'ETA i el seguiment; **Girs i veu** presenta els passos sense mapa (condicions EEA de Routes API). Si no hi ha senyal GPS, Indicacions mostra clarament una previsualització, no una posició en directe. El botó Navega amb GPS inicia el seguiment i obre la navegació ampliada; ← Ruta o la sortida de pantalla completa tornen a la ruta sense aturar la compartició del GPS. Centra GPS torna a centrar i reactivar el seguiment; Vista general és una acció independent. Atura GPS permet deixar de compartir-lo expressament.
- La perspectiva s'aconsegueix amb Maps JavaScript API vectorial, sense noves claus. Si el dispositiu no admet el mapa vectorial es manté el 2D. La navegació nativa de Google Maps amb instruccions incrustades requeriria Navigation SDK per iOS/Android; aquesta web no l'inclou.
- **Estadístiques** (mode local/equip): període de dates opcional, rutes tancades, distància GPS registrada, temps real total i mitjana per ruta, visites per client i adreça, tipus de servei i mesos. La nova RPC paginada llegeix tot l'historial autoritzat independentment del límit de 50 del panell Historial. Les rutes encara obertes no compten als totals.
- Exportació `.xlsx` al navegador, amb fulls Resum, Trajectes, Clients, Parades i Mesos, valors numèrics i filtres, sense biblioteques o serveis externs. La descàrrega consulta l'historial actualitzat i respecta el període seleccionat. Cal aplicar `supabase/statistics.sql` a les instal·lacions anteriors; no altera les rutes ni dades ja desades.
