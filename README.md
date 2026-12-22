# Transport · La Cápsula Digital

Aplicación web para una furgoneta y un local. Una URL, dos contraseñas y una sola ruta activa. El servidor guarda las paradas, los lugares y el historial en SQLite. El móvil y el local consultan los cambios cada dos segundos.

## Arranque local

Requiere Node.js 24. No hay dependencias externas de npm.

1. Copia `.env.example` a `.env`. Genera dos contraseñas largas, aleatorias y distintas para `LOCAL_PASSWORD` y `DRIVER_PASSWORD`. El servidor exige al menos 12 caracteres. Nunca subas el archivo con valores al repositorio público.
2. Configura los mapas según el apartado siguiente. Puedes probar la gestión de rutas sin claves.
3. Ejecuta `npm start` y entra en http://localhost:3000. Usa dos perfiles de navegador para probar los dos roles a la vez. Ejecuta `npm test` para comprobar el servidor y el planificador con datos simulados.

## Google y Waze

Activa facturación, cuotas y alertas en [Google Cloud](https://console.cloud.google.com/). Utiliza dos claves distintas.

| Variable | Uso |
| --- | --- |
| MAPS_KEY | Maps JavaScript API. Se entrega al navegador autenticado. Restringir por API y dominios web autorizados. |
| ROUTES_KEY | Routes API. Solo servidor. Restringir por API e IP de salida fija cuando esté disponible. |
| BASE_ADDRESS | Dirección completa del local con municipio y país para planificar antes de salir. Opcional. En marcha se usa el GPS. |

La capa de tráfico y el trazado se muestran sobre Google Maps. [Compute Routes](https://developers.google.com/maps/documentation/routes/opt-way) usa TRAFFIC_AWARE y optimiza las paradas intermedias. Con hasta seis pendientes se comparan todos los destinos finales y se elige el menor tiempo estimado, con la distancia como desempate. Desde siete hasta 26 se fija como destino la última pendiente añadida para limitar costes. No se garantiza el óptimo global. No incluye vuelta al local, tiempos de descarga ni restricciones específicas de altura o peso.

Se recalcula al modificar paradas, iniciar, recibir la primera posición y cada dos minutos durante el viaje con GPS reciente. Cada cálculo puede generar hasta seis peticiones facturables. Al cambiar el orden, la navegación externa ya iniciada no se actualiza sola. [Waze Deep Links](https://developers.google.com/waze/deeplinks) abre cada destino en Waze. No se reciben rutas ni tiempos de Waze para mezclarlos con los de Google.

## Uso

- En el local, crea lugares en **Frecuentados** o añade paradas directamente. Las observaciones de un lugar se copian al viaje y pueden editarse sin alterar su ficha. Se pueden añadir destinos durante el recorrido.
- En la furgoneta, inicia la ruta y pulsa **Compartir GPS**. El contador suma distancias entre posiciones aceptadas, descarta saltos y reduce el ruido. Es una aproximación. Si faltan muestras durante más de 90 segundos se reinicia la referencia sin sumar ese intervalo.
- En parado, marca **He llegado** y después **Completar**. El local puede reabrir una parada antes del cierre. Cierra la ruta al terminar y crea la siguiente desde el local. Historial muestra las últimas 50 rutas cerradas.
- El conductor puede pulsar **Compartir cámara** y detenerla cuando quiera. En el local pulsa **Ver en directo**. Se transmite una secuencia JPEG de hasta cuatro imágenes por segundo, sin audio. El servidor mantiene solo la última en memoria durante unos cuatro segundos. La emisión consume datos incluso sin espectadores. Evita registrar imágenes en proxies o herramientas de diagnóstico.
- El navegador del teléfono debe permanecer abierto, con pantalla activa y conexión. Al bloquear el móvil o cambiar a Waze o Maps, el sistema puede suspender el GPS y la cámara. No hay sincronización sin conexión. Comprueba el estado antes de continuar.

## Instalación en servidor

Usa un único proceso Node persistente detrás de HTTPS y un disco privado para DATA_DIR. Configura NODE_ENV=production para cookies Secure. Las sesiones duran 12 horas y se pierden al reiniciar. Configura el proxy para permitir peticiones POST de hasta 300 KB sin almacenamiento en caché. No publiques directamente el puerto HTTP. GitHub Pages por sí solo no ejecuta el servidor.

Con Docker, completa las claves y contraseñas en .env y deja PORT y DATA_DIR en sus valores de ejemplo.

```sh
docker build -t transport .
docker run -d --name transport --restart unless-stopped --env-file .env -p 127.0.0.1:3000:3000 -v transport-data:/app/data transport
```

Antes de usar datos reales, limita el acceso a personal autorizado, informa al conductor sobre GPS y cámara y define plazos de conservación, copias de seguridad y borrado. Las rutas cerradas conservan los datos de las paradas, kilometraje y horarios, sin la última coordenada GPS. La base no purga automáticamente las rutas antiguas.
