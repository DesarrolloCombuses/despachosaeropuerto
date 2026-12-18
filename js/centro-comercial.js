/* global L */
/* ============================================================================
   Pestaña "Centro comercial" (v1.37.0, PRUEBA del 14-dic-2026)
   ----------------------------------------------------------------------------
   La lista del centro comercial (CC San Diego) es la lista de Almacentro del programa (enturne_filas, punto
   "Almacentro"): el bus despachado del aeropuerto con el 4507 (o el 3385) entra apenas llega abajo (cruza la
   glorieta de San Diego), en orden de llegada, y sale cuando lo vuelven a despachar (4504 desde la bahía del CC,
   4505 desde la bahía de Almacentro, o cualquier otro) o si pasa 30 min lejos.

   Aquí se ve, en vivo:
     - quién sigue y dónde está cada bus de la lista (bahía del CC, bahía de Almacentro, dejando pasajeros, cerca,
       lejos), con el GPS de Sonar (sonar_posiciones, la misma que usa el mapa);
     - los que vienen bajando (despachados con 4507/3385 que todavía no llegan);
     - los que salieron en las últimas 3 horas, y si salieron en orden (cuando esta pantalla estaba abierta);
     - un mapa con cada bus en su punto exacto del GPS;
     - sacar o añadir un bus con el motivo (SQL v23: fila_sacar / fila_anadir con el punto Almacentro).

   v1.38.0 (15-dic-2026): arriba, al lado de "Sigue", el ÚLTIMO QUE SALIÓ; y "Lo que pasó" (salió, llegó, lo sacaron,
   lo añadieron), lo más nuevo primero. También cuenta como salida el bus que despachan con otro itinerario (p. ej. el
   4507) estando en la lista. El mismo bus dos veces en la lista (el 757 con su GPS viejo) cuenta una sola vez.
   v1.38.1: el renglón de un GPS que no es de ninguno de los buses y no tiene posición tampoco cuenta (el 757 viejo
   quedaba de 1.º cuando el bus de verdad ya había salido).
   v1.39.0 (17-dic-2026): la lista separada por bahía (bahía del centro comercial / bahía de Almacentro / todavía no
   están en una bahía), con un solo turno para las dos; los comentarios de la lista apagados (MOSTRAR_COMENTARIOS);
   y con qué itinerario sale cada uno, con la opción de escoger otro, solo de subida (hacia el aeropuerto).
   También: cuánto lleva cada bus EN la bahía (tabla bahia_desde, SQL v24), a qué hora salió el despachado y hace
   cuánto (frecuencia de 15 min), y el conductor del biométrico con su WhatsApp.
   Y (17-dic, tarde): el centro comercial y Almacentro en DOS PESTAÑAS (cada una con su bahía, su turno, su "Sigue",
   su frecuencia y sus salidas; la lista del programa sigue siendo una sola), los itinerarios por su NOMBRE (no el
   número), la BASE del conductor (la de la programación del día) y cuántas veces SALIÓ HOY cada bus por esa bahía
   (de 12 a 12 de la noche).
   v1.40.0 (17-dic-2026, noche): "Despacho manual de subida" en las dos pestañas: cualquier bus, con TODOS los
   itinerarios de subida (los de las bahías, Terminal Norte, Nutibara y los de Variante Palmas / Autopista), con el de
   la pestaña ya escogido. El bus que está en la lista de espera con conductor se manda a la lista (para respetar el
   turno; allí también se escoge otro itinerario de subida). Y la ventana del salto dice el puesto EN LA BAHÍA.
   v1.42.0 (17-dic-2026): la UBICACIÓN más clara. En "Dónde está": la calle que dice Sonar (fuera de las bahías), si
   viene hacia acá o se está alejando, y de hace cuánto es el GPS; a pocos metros por fuera de una bahía dice "Junto a
   la bahía…" (solo el texto: el orden sigue igual). El mapa arriba y más grande, encuadrado solo, con flecha de hacia
   dónde va cada bus, pálido si el GPS es viejo y los puntitos reales de por dónde pasó. Tocar "Dónde está" lleva al bus.
   v1.42.1: el que está junto a una bahía no cuenta minutos fuera: no se pregunta si se desenturna.

   No se escriben tablas nuevas: lee lo mismo que ya publica el programa. Solo pide datos cuando alguien abre esta
   pestaña. Archivo aparte: quitando las líneas que lo cargan (y el botón de la pestaña) queda todo como estaba.
   ========================================================================== */
(function () {
    "use strict";

    const PUNTO = "Almacentro";
    const GLORIETA = [6.237217, -75.569786];          // "Fin centro cc sandiego" (fin del 4507)
    const EXPOSICIONES = [6.23899, -75.57256];        // donde dejan pasajeros
    const BAHIA_CC = [[6.2358, -75.5696], [6.2368, -75.5696], [6.2368, -75.5683], [6.2358, -75.5683]];      // sale el 4504
    const BAHIA_ALM = [[6.2360, -75.5720], [6.2372, -75.5720], [6.2372, -75.5703], [6.2360, -75.5703]];     // sale el 4505
    const LEJOS_M = 750;
    const PASAJEROS_M = 180;
    const GPS_VIEJO_MIN = 15;
    // v1.42.0: la ubicación más clara
    const JUNTO_M = 60;                // por fuera de una bahía, a menos de esto: "Junto a la bahía…" (solo el texto)
    const GPS_TARDE_MIN = 3;           // GPS de hace 3 min o más: se avisa en amarillo y el punto del mapa va pálido
    const QUIETO_KMH = 5;
    const RASTRO_MIN = 10;             // el rastro del mapa: los puntos reales del GPS de los últimos 10 min
    const RASTRO_MAX = 15;
    const MAPA_CERCA_M = 1200;         // el mapa se encuadra solo con las bahías y los buses a menos de 1,2 km de la glorieta
    const MAPA_TODOS_M = 5000;         // botón "Ver todos": hasta 5 km
    const TOCADO_MS = 2 * 60000;       // si la persona movió el mapa, no se vuelve a encuadrar solo en 2 min
    const COLOR = { sigue: "#059669", bahia: "#4f46e5", fuera: "#d97706", viene: "#98a2b3" };
    const FANTASMA_H = 4;              // en la lista más de 4 h y sin GPS: fila vieja que se quedó pegada
    const JUNTOS_MS = 2 * 60000;       // 14-dic 22:49 (721 y 728 en el mismo segundo): despachados a la vez, no hubo salto
    const ANTES_MIN = 3;               // el de adelante tiene que haber llegado al menos 3 min antes para contar
    const VIENEN_MAX_MIN = 150;        // un despacho de bajada de hace más de esto ya no "viene"
    const SALIERON_H = 3;
    const PASO_MIN = 60;               // v1.38.0: "Lo que pasó" muestra la última hora (o las 3 horas con el botón)
    const CAMBIOS_CADA_MS = 60000;     // v1.38.0: sacados / añadidos (fila_cambios), como mucho una vez por minuto
    const ANTES_DESP_MS = 2 * 60000;   // v1.38.0: salió con otro itinerario: esta pantalla lo vio en la lista hasta 2 min antes
    const ACTIVO_CADA_MS = 20000;      // con la pestaña abierta: despachos cada 20 s (la lista llega en vivo)
    // 14-dic: el turno NO se pierde solo. Si un bus de la lista lleva este tiempo fuera de las dos bahías,
    // la pantalla le PREGUNTA al despachador si lo desenturna (él decide).
    const PREGUNTAR_MIN = 20;
    const OTRA_VEZ_MIN = 15;           // si dice que no (o cierra la ventana), vuelve a preguntar a los 15 min si sigue fuera
    const NOMBRE_A_ID = {
        aeropuertotunelccsandiego: "4507", aeropuertosandiegotunel: "3385", ccsandiegotunelaeropuerto: "4504",
        almacentrotunelaeropuerto: "4505", aeropuertotunelexposicionesnutibara: "4503", aeropuertoexposiciones: "4413",
        nutibaraexposicionestunelaeropuerto: "4502", aeropuertoautopistaterminalnorte: "4501",
        terminalnorteautopistaaeropuerto: "4500",
        // v1.40.0: los de subida por Variante Palmas / Autopista (están en la configuración; casi no se usan)
        nutibaraaeropuertoautopista: "3387", nutibaraaeropuertovariantepalmas: "3394", sandiegoaeropuertovariantepalmas: "3395",
    };
    const BAJAN = { "4507": true, "3385": true };
    const SALE_POR = { "4504": "la bahía del CC", "4505": "la bahía de Almacentro" };
    const DE_PASO = { "4503": true, "4413": true };
    // v1.37.0: desde esta pestaña se despacha hacia el aeropuerto (misma ventana de "Asignar", solo estos dos)
    const SUBIDAS_CC = [
        { id: "4504", grupo: "SANDIEGO", nombre: "ccsandiego-tunel-aeropuerto" },
        { id: "4505", grupo: "SANDIEGO", nombre: "Almacentro-Tunel-Aeropuerto" },
    ];
    const SALE_CON = { cc: "4504", alm: "4505" };       // la bahía donde está dice con qué sale
    // v1.39.0 (17-dic-2026): la lista va separada por bahía, para que se distinga cuál bus está en el centro comercial
    // y cuál en Almacentro. El turno es uno solo para las dos: el número es el puesto en la lista.
    const BAHIAS = [
        { k: "cc", titulo: "Bahía del centro comercial" },
        { k: "alm", titulo: "Bahía de Almacentro" },
    ];
    // v1.39.0: los comentarios de la lista (de paso hacia Nutibara, renglones viejos del programa, "antes en la lista,
    // pero fuera de las bahías") quedan apagados: ni se arman ni se ven. Con true vuelven como estaban.
    const MOSTRAR_COMENTARIOS = false;
    // v1.39.0: cuánto lleva cada bus en la bahía (bahia_desde: la base la llena cada 30 s con el GPS, SQL v24),
    // la frecuencia de salida y el conductor del biométrico con su WhatsApp
    const FRECUENCIA_MIN = 15;              // sale un bus cada 15 min
    const BAHIAS_CADA_MS = 20000;
    const BAHIA_VISTO_MS = 5 * 60000;       // si la base no lo ha visto en la bahía hace más de esto, no se dice el tiempo
    const CONDUCTORES_CADA_MS = 60000;
    // v1.39.0 (17-dic, tarde): dos pestañas con el mismo panel. "cc" = bahía del centro comercial (sale con 4504) y
    // "alm" = bahía de Almacentro (sale con 4505). La lista del programa es UNA (punto Almacentro): cada pestaña muestra
    // los de su bahía, con su propio turno, y aparte los que todavía no llegan a ninguna de las dos.
    const VISTAS = {
        cc: { tab: "Centro comercial", titulo: "Centro comercial San Diego", bahia: "Bahía del centro comercial", enLa: "bahía del centro comercial",
              de: "del centro comercial", por: "por el centro comercial", badge: "tabCcBadge" },
        alm: { tab: "Almacentro", titulo: "Almacentro", bahia: "Bahía de Almacentro", enLa: "bahía de Almacentro",
               de: "de Almacentro", por: "por Almacentro", badge: "tabAlmBadge" },
    };
    const BAHIA_DE_IT = { "4504": "cc", "4505": "alm" };
    // v1.39.0: los itinerarios se muestran por su nombre (el de Sonar), nunca por el número
    const NOMBRES_IT = {
        "4507": "Aeropuerto-Tunel-ccsandiego", "3385": "Aeropuerto-San Diego-Tunel", "4504": "ccsandiego-tunel-aeropuerto",
        "4505": "Almacentro-Tunel-Aeropuerto", "4503": "Aeropuerto-Tunel-Exposiciones-Nutibara", "4413": "Aeropuerto-Exposiciones",
        "4502": "Nutibara-exposiciones-tunel-aeropuerto", "4501": "Aeropuerto-autopista-terminalnorte",
        "4500": "Terminalnorte-autopista-aeropuerto",
        "3387": "Nutibara-Aeropuerto-Autopista", "3394": "Nutibara-Aeropuerto-Variante Palmas",
        "3395": "San Diego-Aeropuerto-Variante Palmas",
    };
    const CONTEO_CADA_MS = 60000;           // las salidas de hoy: una vez por minuto con la pestaña abierta
    const MOTIVOS_SALTO = [
        ["sin_conductor", "El de adelante no tiene conductor"],
        ["no_sale", "El de adelante no va a salir (fin de turno, descanso)"],
        ["danado", "El de adelante está varado o dañado"],
        ["prelacion", "Este bus tiene prelación"],
        ["otro", "Otro motivo"],
    ];
    const DESPACHADO_MIN = 10;         // un despacho 4504/4505 de hace menos de esto: el bus ya va saliendo
    const SITIO = {
        cc: { txt: "En la bahía del CC", cls: "cc" },
        alm: { txt: "En la bahía de Almacentro", cls: "alm" },
        pas: { txt: "Dejando pasajeros", cls: "pas" },
        cerca: { txt: "Cerca", cls: "cerca" },
        lejos: { txt: "Lejos", cls: "lejos" },
        sin: { txt: "Sin GPS", cls: "sin" },
    };
    const MOTIVOS_SACAR = [
        ["dano", "Daño mecánico"],
        ["fuera_de_servicio", "Sale de servicio / fin de turno"],
        ["cambio_conductor", "Cambio de conductor"],
        ["despachado_radio", "Ya salió (despachado por radio)"],
        ["no_esta", "No está en el punto"],
        ["otro", "Otro motivo"],
    ];
    const MOTIVOS_ANADIR = [
        ["prelacion", "Prelación"],
        ["gps_danado", "GPS dañado"],
        ["no_lo_metio", "El sistema no lo metió"],
        ["sacado_por_error", "Lo sacaron por error"],
        ["otro", "Otro motivo"],
    ];

    let activo = false;          // se abrió la pestaña al menos una vez: desde ahí se piden los datos
    let filas = [];              // enturne_filas del punto Almacentro
    let filasOk = false;
    let despachos = [];          // despachos_realizados de las últimas horas
    let despachosOk = false;
    let historial = [];          // fotos de la lista (para saber en qué puesto iba el que salió)
    let salidas = {};            // clave del despacho -> cómo salió (se guarda en este navegador, por día)
    let mapa = null;
    let capaBuses = null;
    let pidiendoLista = false;
    let pidiendoDesp = false;
    let otraVezLista = false;
    let timerLista = null;
    let timerDesp = null;
    let fuera = {};              // bus|llegada -> desde cuándo está fuera de las bahías (en este navegador, por día)
    let posponer = {};           // bus|llegada -> no volver a preguntar antes de esta hora
    let pasoTodo = false;        // v1.38.0: "Lo que pasó" con las 3 horas (si no, la última hora)
    let cambiosCc = [];          // v1.38.0: fila_cambios del punto Almacentro (sacados / añadidos)
    let cambiosCcOk = false;
    let cambiosCcNo = false;     // la base no tiene la función: no se vuelve a pedir
    let cambiosCcUltima = 0;
    let bahiaDesde = {};         // v1.39.0: mid -> { bahia, desde, visto } (tabla bahia_desde)
    let bahiasNo = false;        // la base no tiene la tabla (falta el SQL v24): no se vuelve a pedir
    let bahiasUltima = 0;
    let conductoresBus = {};     // v1.39.0: interno -> { nombre, drId, segun, desde, cel } (biométrico)
    let conductoresUltima = 0;
    let pidiendoCond = false;
    let vista = "cc";            // v1.39.0: la pestaña que se está viendo ("cc" o "alm")
    let conteoFilas = [];        // v1.39.0: salidas de hoy con 4504 / 4505 (despachos_realizados + enturne_viajes)
    let conteoOk = false;
    let conteoUltima = 0;
    let pidiendoConteo = false;
    let hoyMapa = null;          // v1.39.0: { cc: { bus: n }, alm: { bus: n } } (se arma en cada pintar)
    let polyCc = null;           // v1.39.0: las dos bahías del mapa (la de la pestaña se resalta)
    let polyAlm = null;
    let marcas = {};             // v1.42.0: clave -> marcador del mapa (se mueve en vez de borrarlo: no se cierra lo abierto)
    let capaRastros = null;      // v1.42.0: los puntitos de por dónde pasó cada bus
    const rastros = {};          // v1.42.0: mid -> [{ lat, lon, t }] el GPS que esta pantalla ha visto (máx. 10 min)
    let tocadoEn = 0;            // v1.42.0: cuándo movió o acercó el mapa la persona
    let encuadrando = false;
    let encuadreClave = "";
    let ultimosPuntos = [];

    function app() { return window.AeroApp || null; }

    // ---------------------------------------------------------------- utilidades
    function esc(s) {
        return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }

    function hora(t) {
        if (!t) return "—";
        return new Date(t).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Bogota" });
    }

    function ms(iso) {
        const t = iso ? Date.parse(iso) : NaN;
        return isNaN(t) ? null : t;
    }

    function minutos(desde) {
        return desde ? Math.max(0, Math.round((Date.now() - desde) / 60000)) : null;
    }

    function textoMin(m) {
        if (m == null) return "";
        if (m < 60) return m + " min";
        return Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min";
    }

    function metros(a, b) {
        const R = 6371000, r = Math.PI / 180;
        const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
        const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(x));
    }

    function distTxt(m) {
        return m < 1000 ? Math.round(m / 10) * 10 + " m" : (m / 1000).toFixed(1).replace(".", ",") + " km";
    }

    function dentro(lat, lon, rect) {
        const lats = rect.map(function (p) { return p[0]; }), lons = rect.map(function (p) { return p[1]; });
        return lat >= Math.min.apply(null, lats) && lat <= Math.max.apply(null, lats) &&
            lon >= Math.min.apply(null, lons) && lon <= Math.max.apply(null, lons);
    }

    // v1.42.0: metros desde el punto hasta el borde del rectángulo (0 si está dentro)
    function metrosARect(pos, rect) {
        const lats = rect.map(function (p) { return p[0]; }), lons = rect.map(function (p) { return p[1]; });
        const dLat = Math.max(Math.min.apply(null, lats) - pos.lat, 0, pos.lat - Math.max.apply(null, lats));
        const dLon = Math.max(Math.min.apply(null, lons) - pos.lon, 0, pos.lon - Math.max.apply(null, lons));
        const y = dLat * 111320, x = dLon * 111320 * Math.cos(pos.lat * Math.PI / 180);
        return Math.sqrt(x * x + y * y);
    }

    // v1.42.0: rumbo (0-360°, 0 = norte) de a hacia b
    function rumboHacia(a, b) {
        const r = Math.PI / 180;
        const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
        const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
        return (Math.atan2(y, x) / r + 360) % 360;
    }

    // v1.42.0: la dirección que manda Sonar ("Carrera 43 36,San Diego,…,Antioquia Cerca a: Citibank") en corto:
    // "Carrera 43 # 36 · cerca a Citibank"
    function calleDe(a) {
        const s = String(a || "").trim();
        if (!s) return "";
        const partes = s.split(/\s*Cerca a:\s*/i);
        const via = (partes[0] || "").split(",")[0].trim()
            .replace(/^((?:Calle|Carrera|Avenida|Diagonal|Transversal|Circular)\s+\d+[A-Za-z]*)\s+(\d+[A-Za-z]*)$/i, "$1 # $2");
        const cerca = (partes[1] || "").trim();
        const t = [via, cerca ? "cerca a " + cerca : ""].filter(Boolean).join(" · ");
        return t.length > 70 ? t.slice(0, 69) + "…" : t;
    }

    function itId(id, nombre) {
        const s = String(id == null ? "" : id).trim();
        if (/^\d+$/.test(s)) return s;
        const k = String(nombre || s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
        return NOMBRE_A_ID[k] || null;
    }

    function bus(v) {
        return String(v == null ? "" : v).trim().replace(/^0+/, "");
    }

    function diaOficial() {          // de 2:30 a 2:30, hora de Colombia
        const d = new Date(Date.now() - 5 * 3600000 - 150 * 60000);
        return d.toISOString().slice(0, 10);
    }

    // ---------------------------------------------------------------- dónde está cada bus (GPS de Sonar)
    function posicionDe(mid) {
        const a = app();
        if (!a || !mid) return null;
        const p = (a.posiciones() || []).find(function (x) { return String(x.mid) === String(mid); });
        if (!p || p.lat == null || p.lon == null) return null;
        const c = Number(p.course);
        return { lat: Number(p.lat), lon: Number(p.lon), speed: Number(p.speed || 0), t: ms(p.gps_gmt),
                 rumbo: p.course != null && p.course !== "" && isFinite(c) ? c : null,      // v1.42.0
                 calle: calleDe(p.address) };
    }

    // v1.42.0: el rastro de cada bus con lo que esta pantalla ha visto del GPS (main.js lo pide cada 15 s)
    function guardarRastros() {
        const a = app();
        if (!a || !a.posiciones) return;
        const ahora = Date.now();
        (a.posiciones() || []).forEach(function (p) {
            if (!p || !p.mid || p.lat == null || p.lon == null) return;
            const t = ms(p.gps_gmt);
            if (!t || ahora - t > RASTRO_MIN * 60000) return;
            const k = String(p.mid);
            const r = rastros[k] || (rastros[k] = []);
            const u = r[r.length - 1];
            if (u && u.t >= t) return;
            r.push({ lat: Number(p.lat), lon: Number(p.lon), t: t });
        });
        Object.keys(rastros).forEach(function (k) {
            const r = rastros[k].filter(function (x) { return ahora - x.t < RASTRO_MIN * 60000; }).slice(-RASTRO_MAX);
            if (r.length) rastros[k] = r; else delete rastros[k];
        });
    }

    // v1.42.0: "viene" (hacia la glorieta), "va" (se aleja), "andando" o "quieto". Primero con lo que se vio del GPS en los
    // últimos minutos (si se acercó o se alejó más de 60 m); si no hay, con el rumbo que manda Sonar.
    function haciaDonde(mid, pos) {
        if (!pos) return "";
        if (!(pos.speed > QUIETO_KMH)) return "quieto";
        const aqui = metros([pos.lat, pos.lon], GLORIETA);
        const r = rastros[String(mid)] || [];
        for (let i = r.length - 1; i >= 0; i--) {
            const dt = pos.t - r[i].t;
            if (dt < 20000) continue;
            if (dt > 6 * 60000) break;
            const antes = metros([r[i].lat, r[i].lon], GLORIETA);
            if (antes - aqui > 60) return "viene";
            if (aqui - antes > 60) return "va";
            break;
        }
        if (pos.rumbo != null && aqui > 120) {
            let d = Math.abs(rumboHacia([pos.lat, pos.lon], GLORIETA) - pos.rumbo) % 360;
            if (d > 180) d = 360 - d;
            if (d <= 45) return "viene";
            if (d >= 135) return "va";
        }
        return "andando";
    }

    function sitioDe(pos) {
        if (!pos) return { k: "sin", m: null };
        const m = metros([pos.lat, pos.lon], GLORIETA);
        if (dentro(pos.lat, pos.lon, BAHIA_CC)) return { k: "cc", m: m };
        if (dentro(pos.lat, pos.lon, BAHIA_ALM)) return { k: "alm", m: m };
        if (metros([pos.lat, pos.lon], EXPOSICIONES) < PASAJEROS_M) return { k: "pas", m: m };
        // v1.42.0: a pocos metros por fuera de una bahía (el 752 a 11 m de la del CC salía solo "Cerca"). Solo cambia lo
        // que se lee: para el orden y las cuentas sigue "fuera de las bahías", igual que en la base (bahia_desde).
        const aCc = metrosARect(pos, BAHIA_CC), aAlm = metrosARect(pos, BAHIA_ALM);
        const junto = Math.min(aCc, aAlm) <= JUNTO_M ? (aCc <= aAlm ? "cc" : "alm") : null;
        return { k: m <= LEJOS_M ? "cerca" : "lejos", m: m, junto: junto, jm: junto ? Math.min(aCc, aAlm) : null };
    }

    function chipSitio(s, pos) {
        const d = SITIO[s.k];
        let txt = d.txt, cls = d.cls;
        if (s.junto) { txt = "Junto a la " + textoBahia(s.junto) + " (a " + Math.max(1, Math.round(s.jm)) + " m)"; cls = "junto-" + s.junto; }
        else if (s.k === "cerca" || s.k === "lejos") txt += " (a " + distTxt(s.m) + ")";
        const viejo = pos && pos.t ? minutos(pos.t) : null;
        if (viejo != null && viejo >= GPS_VIEJO_MIN) txt += " · GPS de hace " + textoMin(viejo);
        return '<span class="cc-sitio cc-sitio-' + cls + '">' + esc(txt) + "</span>";
    }

    // v1.42.0: debajo de la etiqueta: la calle que dice Sonar (fuera de las bahías, o siempre si conCalle), hacia dónde
    // va y de hace cuánto es el GPS (Sonar lo manda cada ~40 s si el bus anda; parado, a veces cada varios minutos)
    function detalleSitio(b, conCalle) {
        const pos = b.pos;
        if (!pos) return "";
        const fuera = b.sitio.k !== "cc" && b.sitio.k !== "alm";
        const partes = [];
        if ((fuera || conCalle) && pos.calle) partes.push('<span class="cc-calle">' + esc(pos.calle) + "</span>");
        const h = fuera ? haciaDonde(b.mid, pos) : (pos.speed > QUIETO_KMH ? "andando" : "quieto");
        const vel = pos.speed > QUIETO_KMH ? " · " + Math.round(pos.speed) + " km/h" : "";
        if (h === "viene") partes.push('<span class="cc-mov cc-mov-viene">viene hacia acá' + vel + "</span>");
        else if (h === "va") partes.push('<span class="cc-mov cc-mov-va">se está alejando' + vel + "</span>");
        else if (h === "andando") partes.push('<span class="cc-mov">andando' + vel + "</span>");
        else if (fuera) partes.push('<span class="cc-mov">quieto</span>');
        const g = gpsHace(pos.t);
        if (g) partes.push(g);
        return partes.length ? '<span class="cc-donde-mas">' + partes.join("") + "</span>" : "";
    }

    function gpsHace(t) {
        if (!t) return "";
        const s = Math.max(0, Math.round((Date.now() - t) / 1000));
        if (s >= GPS_VIEJO_MIN * 60) return "";       // ya lo dice la etiqueta ("GPS de hace 20 min")
        const txt = s < 60 ? s + " s" : Math.floor(s / 60) + " min";
        return '<span class="cc-gps' + (s >= GPS_TARDE_MIN * 60 ? " cc-gps-tarde" : "") + '">GPS de hace ' + txt + "</span>";
    }

    // ---------------------------------------------------------------- la lista del CC
    function armarLista() {
        const ahora = Date.now();
        const lista = [], dePaso = [], viejos = [], repetidos = [];
        // v1.38.0: el mismo bus dos veces (15-dic: el 757 con el GPS viejo, que ya no está en Sonar, y con el nuevo).
        // Si una de sus filas tiene GPS y la otra no, la que no tiene GPS no cuenta.
        const conGps = {};
        filas.forEach(function (r) { if (posicionDe(r.mid)) conGps[bus(r.interno)] = true; });
        // v1.38.1: y si el GPS de la fila no es de ninguno de los buses (enturne_flota) y no tiene posición, es el equipo
        // viejo de un bus que cambió de GPS: tampoco cuenta, aunque el bus no esté dos veces (el 757 real ya había salido).
        const ap = app();
        const flota = (ap && ap.flota && ap.flota()) || {};
        const hayFlota = Object.keys(flota).length > 0;
        filas.slice().sort(function (a, b) {
            return (ms(a.llego_en) || 0) - (ms(b.llego_en) || 0) || (a.pos || 0) - (b.pos || 0);
        }).forEach(function (r) {
            const it = itId(r.itinerario_id, r.itinerario);
            const llego = ms(r.llego_en);
            const pos = posicionDe(r.mid);
            const gpsReciente = pos && pos.t && ahora - pos.t < 30 * 60000;
            const b = { interno: bus(r.interno), mid: r.mid, llego: llego, it: it, pos: pos, sitio: sitioDe(pos),
                        aMano: r.llegada_tipo === "a_mano", turnoPrograma: r.pos,
                        vehicleId: r.vehicle_id || r.mid, driver: r.driver_id || "" };
            b.despachado = yaDespachado(b);
            // v1.39.0: desde qué hora está en la bahía donde lo ve el GPS (si la base lo vio ahí hace poco)
            const bd = r.mid ? bahiaDesde[String(r.mid)] : null;
            b.bahiaDesde = bd && bd.bahia === b.sitio.k && bd.desde && bd.visto && ahora - bd.visto < BAHIA_VISTO_MS ? bd.desde : null;
            b.doble = !!conGps[b.interno] && !pos;
            b.gpsViejo = !pos && hayFlota && !!r.mid && !flota[r.mid];
            if (b.doble || b.gpsViejo) repetidos.push(b);
            else if (DE_PASO[it]) dePaso.push(b);
            else if (llego && ahora - llego > FANTASMA_H * 3600000 && !gpsReciente) viejos.push(b);
            else lista.push(b);
        });
        lista.forEach(function (b, i) { b.turno = i + 1; });
        return { lista: lista, dePaso: dePaso, viejos: viejos, repetidos: repetidos };
    }

    function guardarFoto(lista) {
        const ahora = Date.now();
        const foto = lista.map(function (b) {
            return { interno: b.interno, llego: b.llego, turno: b.turno, sitio: b.sitio.k };
        });
        const ult = historial[historial.length - 1];
        const igual = ult && JSON.stringify(ult.buses) === JSON.stringify(foto);
        if (!igual || ahora - ult.t > 15000) historial.push({ t: ahora, buses: foto });
        historial = historial.filter(function (h) { return ahora - h.t < 40 * 60000; });
    }

    // ---------------------------------------------------------------- salidas: ¿en orden?
    function cargarSalidas() {
        try {
            const s = JSON.parse(localStorage.getItem("cc_salidas") || "{}");
            salidas = s && s.dia === diaOficial() ? s.v || {} : {};
        } catch (_) { salidas = {}; }
    }

    function guardarSalidas() {
        try { localStorage.setItem("cc_salidas", JSON.stringify({ dia: diaOficial(), v: salidas })); } catch (_) { /* sin espacio */ }
    }

    function claveDesp(d) { return bus(d.interno) + "|" + d.created_at; }

    // ---------------------------------------------------------------- fuera de las bahías: preguntar si lo desenturna
    function claveBus(b) { return b.interno + "|" + Math.round((b.llego || 0) / 1000); }

    function cargarFuera() {
        try {
            const s = JSON.parse(localStorage.getItem("cc_fuera") || "{}");
            const hoy = s && s.dia === diaOficial();
            fuera = hoy ? s.fuera || {} : {};
            posponer = hoy ? s.posponer || {} : {};
        } catch (_) { fuera = {}; posponer = {}; }
    }

    function guardarFuera() {
        try { localStorage.setItem("cc_fuera", JSON.stringify({ dia: diaOficial(), fuera: fuera, posponer: posponer })); } catch (_) { /* sin espacio */ }
    }

    function revisarFuera(lista) {
        const ahora = Date.now(), vivos = {};
        lista.forEach(function (b) {
            const k = claveBus(b);
            vivos[k] = true;
            const fresco = b.pos && b.pos.t && ahora - b.pos.t < GPS_VIEJO_MIN * 60000;
            // v1.42.1: junto a una bahía (a menos de 60 m por fuera) cuenta como en la bahía para esta pregunta: el 752
            // esperaba a 11 m de la del CC y a los 20 min la pantalla preguntaba si lo desenturnaba (y otra vez cada 15 min)
            if (b.sitio.k === "cc" || b.sitio.k === "alm" || b.sitio.junto) { delete fuera[k]; delete posponer[k]; }
            else if (fresco && b.sitio.k !== "sin" && !fuera[k]) fuera[k] = ahora;
            b.fueraMin = fuera[k] ? Math.floor((ahora - fuera[k]) / 60000) : null;
        });
        Object.keys(fuera).forEach(function (k) { if (!vivos[k]) delete fuera[k]; });
        Object.keys(posponer).forEach(function (k) { if (!vivos[k]) delete posponer[k]; });
        guardarFuera();
    }

    function textoDonde(b) {
        if (b.sitio.k === "pas") return "dejando pasajeros en Exposiciones";
        if (b.sitio.k === "lejos") return "lejos, a " + distTxt(b.sitio.m) + " de la glorieta";
        if (b.sitio.k === "cerca" && b.sitio.junto) return "junto a la " + textoBahia(b.sitio.junto) + ", a " + Math.max(1, Math.round(b.sitio.jm)) + " m";   // v1.42.0
        if (b.sitio.k === "cerca") return "en la vía, a " + distTxt(b.sitio.m) + " de la glorieta";
        return "sin GPS reciente";
    }

    function preguntarSiToca(lista) {
        const a = app();
        if (!activo || !filasOk || !a || !esPestana(a.pestana()) || document.visibilityState !== "visible") return;
        const v = document.getElementById("ccVentana");
        if (v && !v.hidden) return;                     // ya hay una ventana abierta: no se le pone otra encima
        const abiertas = ["assignModal", "manualModal"].some(function (id) {
            const m = document.getElementById(id);
            return m && !m.hidden;                      // está despachando: no se le interrumpe
        });
        if (abiertas) return;
        const ahora = Date.now();
        const b = lista.find(function (x) {
            return x.fueraMin != null && x.fueraMin >= PREGUNTAR_MIN && !(posponer[claveBus(x)] > ahora);
        });
        if (b) abrirPregunta(b);
    }

    function abrirPregunta(b) {
        const k = claveBus(b), donde = textoDonde(b), lleva = textoMin(b.fueraMin);
        posponer[k] = Date.now() + OTRA_VEZ_MIN * 60000;    // pase lo que pase, no vuelve a salir enseguida
        guardarFuera();
        const v = ventana(
            '<h3 class="cc-pregunta-tit">¿Desea desenturnar el ' + esc(b.interno) + "?</h3>" +
            '<p class="cc-pregunta-txt">Está en la lista desde las <b>' + esc(hora(b.llego)) + "</b> y lleva <b>" + esc(lleva) +
            "</b> fuera de las bahías (" + esc(donde) + ").</p>" +
            '<p class="cc-ventana-ayuda">La pantalla no lo saca sola: usted decide. Si lo deja, vuelve a preguntar en ' + OTRA_VEZ_MIN +
            " min si sigue fuera.</p>" +
            '<div class="cc-ventana-botones"><button type="button" class="btn" data-no>No, dejarlo en la lista</button>' +
            '<button type="button" class="btn btn-primary" data-si>Sí, desenturnarlo</button></div>');
        v.querySelector("[data-no]").onclick = cerrarVentana;
        v.querySelector("[data-si]").onclick = function () {
            abrirSacar(b.interno, "no_esta", "Lleva " + lleva + " fuera de las bahías (" + donde + ").");
        };
    }

    function evaluar(d) {
        const k = claveDesp(d);
        if (salidas[k]) return salidas[k];
        const t = ms(d.created_at);
        const b = bus(d.interno);
        // la última foto de la lista (hasta 40 s después del despacho: el programa lo saca en la vuelta siguiente)
        let foto = null;
        for (let i = historial.length - 1; i >= 0; i--) {
            const h = historial[i];
            if (h.t <= t + 40000 && h.buses.some(function (x) { return x.interno === b; })) { foto = h; break; }
        }
        if (!foto) return null;      // la pantalla no estaba abierta cuando salió
        const yo = foto.buses.find(function (x) { return x.interno === b; });
        // v1.39.0: cada bahía tiene su turno: solo cuentan los de adelante en la MISMA bahía (la donde estaba; si no
        // estaba en ninguna, la de su itinerario; con otro itinerario y fuera de las dos, cualquiera de las dos)
        const it = itId(d.itinerario_id, d.itinerario);
        const miBahia = yo.sitio === "cc" || yo.sitio === "alm" ? yo.sitio : (BAHIA_DE_IT[it] || null);
        const deMiBahia = function (x) { return miBahia ? x.sitio === miBahia : (x.sitio === "cc" || x.sitio === "alm"); };
        const adelante = foto.buses.filter(function (x) { return x.turno < yo.turno && deMiBahia(x); });
        const reales = adelante.filter(function (x) { return x.llego && yo.llego && yo.llego - x.llego >= ANTES_MIN * 60000; });
        // el de adelante que también salió casi al mismo tiempo no se quedó esperando: salieron juntos
        const juntos = reales.filter(function (x) { return salioCerca(x.interno, t); });
        const enPunto = reales.filter(function (x) { return juntos.indexOf(x) < 0; });
        const r = {
            turno: adelante.length + 1, de: foto.buses.filter(deMiBahia).length + (deMiBahia(yo) ? 0 : 1), llego: yo.llego || null,
            bahia: miBahia,
            res: enPunto.length ? "salto" : "orden",
            saltados: enPunto.map(function (x) { return { bus: x.interno, sitio: x.sitio }; }),
            fuera: [],
            juntos: juntos.map(function (x) { return x.interno; }),
        };
        // un salto se deja fijo pasados 2 min: si el de adelante sale enseguida, se vuelve a mirar y queda "juntos"
        if (r.res !== "salto" || Date.now() - t > JUNTOS_MS) {
            salidas[k] = r;
            guardarSalidas();
        }
        return r;
    }

    // v1.38.0: lo despacharon con otro itinerario (p. ej. el 4507) estando en la lista: también salió de aquí.
    // Solo se sabe si esta pantalla lo vio en la lista hasta 2 min antes del despacho (o ya lo había anotado hoy).
    function salioDeLaLista(d) {
        if (salidas[claveDesp(d)]) return true;
        const t = ms(d.created_at), b = bus(d.interno);
        if (!t) return false;
        const lovio = historial.some(function (h) {
            return h.t >= t - ANTES_DESP_MS && h.t <= t + 40000 && h.buses.some(function (x) {
                return x.interno === b && (!x.llego || x.llego < t);
            });
        });
        return lovio && !!evaluar(d);
    }

    function salioCerca(interno, t) {
        return despachos.some(function (d) {
            const td = ms(d.created_at);
            return bus(d.interno) === interno && td && Math.abs(td - t) <= JUNTOS_MS;
        });
    }

    // ---------------------------------------------------------------- despachar hacia el aeropuerto (4504 / 4505)
    function enBahia(b) { return b.sitio.k === "cc" || b.sitio.k === "alm"; }

    // v1.39.0: la bahía de un bus: donde está; si no está en ninguna, la de la pestaña desde donde lo despachan
    function bahiaDeBus(b) { return enBahia(b) ? b.sitio.k : vista; }

    function esPestana(t) { return t === "cc" || t === "alm"; }

    // el despacho que ya le hicieron después de llegar (el programa lo saca de la lista en la vuelta siguiente).
    // v1.38.0: con cualquier itinerario (antes solo 4504/4505): al que despachan con el 4507 desde aquí también se va.
    function yaDespachado(b) {
        if (!despachosOk) return null;
        const ahora = Date.now();
        let hay = null;
        despachos.forEach(function (d) {
            const it = itId(d.itinerario_id, d.itinerario), t = ms(d.created_at);
            if (!DE_PASO[it] && bus(d.interno) === b.interno && t && (!b.llego || t > b.llego) &&
                ahora - t < DESPACHADO_MIN * 60000 && (!hay || t > hay.t)) hay = { t: t, it: it, nombre: nombreIt(it, d.itinerario) };
        });
        return hay;
    }

    // v1.39.0: los itinerarios de SUBIDA (hacia el aeropuerto) para escoger al despachar: primero los dos del centro
    // comercial (4504 / 4505) y después los demás de subida de la configuración (SUBIDA_ITINERARIOS_PERMITIDOS, los
    // mismos de la pestaña Subida). Nunca uno de bajada. Si mañana se agrega otro de subida en la configuración, sale aquí.
    function normNombre(x) {
        return String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    }

    // v1.40.0: de subida = va HACIA el aeropuerto: "Aeropuerto" en el nombre, pero no al principio (los de bajada
    // empiezan por "Aeropuerto-…")
    function esSubida(nombre) {
        return normNombre(nombre).indexOf("aeropuerto") > 0;
    }

    function subidasCc() {
        const a = app();
        const cfg = (a && a.cfg) || {};
        const deConfig = cfg.ITINERARIOS || [];
        const todos = SUBIDAS_CC.slice();
        function agregar(id, grupo, nombre) {
            if (!id || BAJAN[id] || DE_PASO[id] || todos.some(function (x) { return x.id === id; })) return;
            todos.push({ id: id, grupo: grupo || "SUBIDA", nombre: nombre });
        }
        (cfg.SUBIDA_ITINERARIOS_PERMITIDOS || []).forEach(function (nombre) {
            const c = deConfig.find(function (i) { return normNombre(i.nombre) === normNombre(nombre); });
            agregar((c && c.id) || itId(null, nombre), c && c.grupo, nombre);
        });
        // v1.40.0: y TODOS los demás de subida de la configuración (Variante Palmas / Autopista), en su orden
        deConfig.forEach(function (i) { if (i && i.id && esSubida(i.nombre)) agregar(String(i.id), i.grupo, i.nombre); });
        return todos.map(function (s) {
            const c = deConfig.find(function (i) { return i.id === s.id; });
            const nombre = (c && c.nombre) || s.nombre;
            return { id: s.id, grupo: s.grupo, nombre: nombre, etiqueta: nombre };      // v1.39.0: el nombre, sin el número
        });
    }

    // v1.39.0: el nombre del itinerario (el de la configuración o el de Sonar); el número solo si no hay nombre
    function nombreIt(id, nombre) {
        const a = app();
        const s = String(id == null ? "" : id).trim();
        const c = ((a && a.cfg && a.cfg.ITINERARIOS) || []).find(function (i) { return i.id === s; });
        return (c && c.nombre) || NOMBRES_IT[s] || String(nombre || "").trim() || s || "otro itinerario";
    }

    // los que esperan EN las bahías, adelante en la lista y llegaron 3 min antes o más: si sale este, a ellos se los salta
    // v1.39.0: solo los de SU bahía (cada bahía tiene su turno)
    function seSaltaA(b, lista) {
        const k = bahiaDeBus(b);
        return lista.filter(function (x) {
            return x.turno < b.turno && x.sitio.k === k && !x.despachado && x.llego && b.llego && b.llego - x.llego >= ANTES_MIN * 60000;
        });
    }

    function textoBahia(k) { return k === "cc" ? "bahía del CC" : k === "alm" ? "bahía de Almacentro" : "fuera de las bahías"; }

    // v1.40.0: el puesto del bus EN SU BAHÍA (el mismo número de la columna Turno de la pestaña), no el de la lista general
    function puestoEnBahia(x, lista) {
        return lista.filter(function (y) { return y.sitio.k === x.sitio.k; }).indexOf(x) + 1;
    }

    function puedeDespachar() {
        const a = app();
        return !!(a && a.despachar && !(a.gestor && a.gestor()));
    }

    function despachar(interno, itPedido) {
        if (!puedeDespachar()) return;
        const lista = armarLista().lista;
        const b = lista.find(function (x) { return x.interno === interno; });
        if (!b) { app().toast("error", "El " + interno + " ya no está en la lista."); return; }
        if (b.despachado) {
            app().toast("error", "El " + interno + " ya salió con " + (b.despachado.nombre || nombreIt(b.despachado.it)) + " a las " + hora(b.despachado.t) + ".");
            return;
        }
        const saltados = seSaltaA(b, lista);
        if (!saltados.length) { abrirDespacho(b, "", itPedido); return; }
        const primero = saltados[0];
        const v = ventana(
            '<h3 class="cc-pregunta-tit">Antes del ' + esc(b.interno) + " están esperando en la " + esc(textoBahia(bahiaDeBus(b))) + "</h3>" +
            '<ul class="cc-saltados">' + saltados.map(function (x) {
                return "<li><b>" + esc(x.interno) + "</b> · " + esc(puestoEnBahia(x, lista)) + ".º en la " + esc(textoBahia(x.sitio.k)) +
                    " · llegó " + esc(hora(x.llego)) + " (lleva " + esc(textoMin(minutos(x.llego))) + ")</li>";
            }).join("") + "</ul>" +
            '<p class="cc-ventana-ayuda">Si despacha el ' + esc(b.interno) + " primero, queda como salto de turno. " +
            "Escoja por qué: va en la observación del despacho.</p>" +
            '<label>Motivo<select id="ccMotivo">' + opciones(MOTIVOS_SALTO) + "</select></label>" +
            '<label>Nota (obligatoria si escoge "Otro motivo")<textarea id="ccNota" maxlength="150" rows="2"></textarea></label>' +
            '<div id="ccVentanaError" class="cc-ventana-error" hidden></div>' +
            '<div class="cc-ventana-botones"><button type="button" class="btn" data-cerrar>Cancelar</button>' +
            '<button type="button" class="btn" data-mejor>Despachar el ' + esc(primero.interno) + "</button>" +
            '<button type="button" class="btn btn-primary" id="ccConfirmar">Sí, despachar el ' + esc(b.interno) + "</button></div>");
        v.querySelector("[data-cerrar]").onclick = cerrarVentana;
        v.querySelector("[data-mejor]").onclick = function () { despachar(primero.interno, itPedido); };
        v.querySelector("#ccConfirmar").onclick = function () {
            const motivo = v.querySelector("#ccMotivo").value, nota = v.querySelector("#ccNota").value.trim();
            if (!motivo) return errorVentana("Escoja el motivo.");
            if (motivo === "otro" && nota.length < 3) return errorVentana("Escriba el motivo en la nota.");
            const txt = (MOTIVOS_SALTO.find(function (m) { return m[0] === motivo; }) || ["", ""])[1];
            const obs = "Pasó adelante del " + saltados.map(function (x) { return x.interno; }).join(", ") + " (" +
                textoBahia(primero.sitio.k) + "). Motivo: " + (motivo === "otro" ? nota : txt + (nota ? ". " + nota : "")) + ".";
            abrirDespacho(b, obs.slice(0, 240), itPedido);
        };
    }

    function abrirDespacho(b, obs, itPedido) {
        cerrarVentana();
        const k = bahiaDeBus(b);
        const itins = subidasCc();
        // v1.40.0: si lo escogieron en el despacho manual de subida, sale con ese (si es de subida)
        const pedido = itPedido && itins.some(function (i) { return i.id === String(itPedido); }) ? String(itPedido) : "";
        const sale = pedido || SALE_CON[k] || "";
        // v1.39.0: la ventana dice con cuál sale (el de su bahía; si no está en ninguna, el de la pestaña) y deja escoger
        // otro, solo de subida. También la base del conductor y cuántas veces salió hoy por esta bahía.
        const c = conductoresBus[b.interno];
        const n = vecesHoy(b.interno, k);
        const datos = [c && c.base ? "Conductor de la " + c.base : "",
                       n != null ? hoyFrase(n, k) : ""].filter(Boolean).join(" · ");
        app().despachar(
            { interno: b.interno, vehicle_id: String(b.vehicleId || ""), driver_id: String(b.driver || ""), itinerario: "" },
            { itins: itins, elegido: sale, obs: obs, datos: datos,
              porQue: pedido && pedido !== SALE_CON[k]
                  ? "Lo escogió en el despacho manual de subida (por " + (enBahia(b) ? "su bahía" : "la pestaña") +
                    " saldría con " + nombreIt(SALE_CON[k]) + ")."
                  : enBahia(b) ? "Está en la " + textoBahia(k) + ": sale con el itinerario de esa bahía."
                  : "Todavía no está en una bahía: se despacha desde la pestaña " + VISTAS[k].tab + "." });
    }

    // v1.40.0 (17-dic, noche): "Despacho manual de subida". Cualquier bus (esté o no en la lista), con TODOS los
    // itinerarios de subida; el de la pestaña va de primero y ya escogido. Usa la ventana del despacho manual de main.js.
    function abrirManualCc() {
        const a = app();
        if (!puedeDespachar() || !a.despachoManual) return;
        const propio = SALE_CON[vista];
        const todas = subidasCc();
        const itins = todas.filter(function (i) { return i.id === propio; })
            .concat(todas.filter(function (i) { return i.id !== propio; }));
        a.despachoManual({ itins: itins, elegido: propio, obs: "",
            nota: "Desde la pestaña " + VISTAS[vista].tab + ": escoja el bus, el conductor y el itinerario. Solo salen los " +
                  "de subida (hacia el aeropuerto); ya viene puesto " + nombreIt(propio) + ", cámbielo si sale por otro." });
    }

    // v1.40.0: ¿el bus está en la lista de espera del CC / Almacentro? (para que el despacho manual no se salte el turno)
    function enListaCc(interno) {
        if (!filasOk) return null;
        const n = bus(interno);
        const lista = armarLista().lista;
        const b = lista.find(function (x) { return x.interno === n; });
        if (!b || b.despachado) return null;
        const d = String(b.driver || "").trim();
        return {
            interno: b.interno,
            donde: (enBahia(b) ? puestoEnBahia(b, lista) + ".º en la " + VISTAS[b.sitio.k].enLa : "todavía no está en una bahía") +
                (b.llego ? ", llegó a las " + hora(b.llego) : ""),
            conductor: !!d && d !== "0",
        };
    }

    // main.js avisa cuando el despacho salió bien (de "Asignar" o del despacho manual)
    function despachado() {
        if (!activo) return;
        setTimeout(function () { cargarDespachos(); cargarLista(); }, 1200);
    }

    // ---------------------------------------------------------------- pedir datos
    async function cargarLista() {
        const a = app();
        if (!a || !activo) return;
        if (pidiendoLista) { otraVezLista = true; return; }
        pidiendoLista = true;
        try {
            const { data, error } = await a.client.from(a.cfg.TABLA)
                .select("mid,vehicle_id,driver_id,interno,punto,pos,llego_en,itinerario_id,itinerario,llegada_tipo,lat,lon")
                .eq("punto", PUNTO);
            if (error) throw error;
            filas = data || [];
            filasOk = true;
            pintar();
        } catch (e) {
            console.warn("[CC] lista:", e && e.message);
        } finally {
            pidiendoLista = false;
            if (otraVezLista) { otraVezLista = false; setTimeout(cargarLista, 500); }
        }
    }

    async function cargarDespachos() {
        const a = app();
        if (!a || !activo || pidiendoDesp) return;
        pidiendoDesp = true;
        try {
            const desde = new Date(Date.now() - Math.max(SALIERON_H * 60, VIENEN_MAX_MIN) * 60000).toISOString();
            const { data, error } = await a.client.from(a.cfg.TABLA_REALIZADOS || "despachos_realizados")
                .select("id,reg_id,vehicle_id,interno,itinerario_id,itinerario,estado,cancelled_at,created_at,observaciones")
                .gte("created_at", desde)
                .order("created_at", { ascending: false })
                .limit(400);
            if (error) throw error;
            despachos = (data || []).filter(function (d) {
                return !d.cancelled_at && String(d.estado || "").toUpperCase() !== "CANCELADO";
            });
            despachosOk = true;
            pintar();
        } catch (e) {
            console.warn("[CC] despachos:", e && e.message);
        } finally {
            pidiendoDesp = false;
        }
        cargarCambiosCc();
        cargarBahias();          // v1.39.0
        cargarConductoresCc();   // v1.39.0
        cargarConteoHoy();       // v1.39.0
    }

    // ---------------------------------------------------------------- v1.39.0: salidas de hoy y base del conductor
    function fechaCo(dias) {           // la fecha de Colombia (UTC-5, sin horario de verano), corrida tantos días
        return new Date(Date.now() - 5 * 3600000 + (dias || 0) * 86400000).toISOString().slice(0, 10);
    }

    function medianocheCo() {          // las 12 de la noche de hoy, hora de Colombia
        const d = new Date(Date.now() - 5 * 3600000);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5, 0, 0);
    }

    function claveSalida(d, t) {
        if (d.reg_id) return "r" + d.reg_id;
        if (d.id != null) return "d" + d.id;
        return "t" + bus(d.interno) + "|" + t;
    }

    // Cuántas veces salió hoy cada bus por cada bahía (4504 el centro comercial, 4505 Almacentro), de 12 a 12 de la
    // noche. Junta los despachos de esta aplicación (despachos_realizados, al momento) con los viajes que el programa
    // lee de Sonar (enturne_viajes: llegan con unos minutos de atraso y traen también los que se despacharon por fuera
    // de esta aplicación). El mismo despacho (reg_id de Sonar) cuenta una sola vez. Una vez por minuto, pestaña abierta.
    async function cargarConteoHoy() {
        const a = app();
        if (!a || !activo || pidiendoConteo || Date.now() - conteoUltima < CONTEO_CADA_MS) return;
        pidiendoConteo = true;
        conteoUltima = Date.now();
        try {
            const desde = new Date(medianocheCo()).toISOString();
            const its = Object.keys(BAHIA_DE_IT);
            const r = await Promise.all([
                a.client.from(a.cfg.TABLA_REALIZADOS || "despachos_realizados")
                    .select("id,reg_id,interno,itinerario_id,itinerario,estado,cancelled_at,created_at")
                    .gte("created_at", desde).in("itinerario_id", its).limit(2000),
                a.client.from("enturne_viajes").select("reg_id,interno,itinerario_id,despacho_en")
                    .in("dia", [fechaCo(-1), fechaCo(0)]).in("itinerario_id", its).gte("despacho_en", desde).limit(2000),
            ]);
            if (r[0].error) throw r[0].error;
            const filasHoy = [];
            (r[0].data || []).forEach(function (d) {
                if (d.cancelled_at || String(d.estado || "").toUpperCase() === "CANCELADO") return;
                const t = ms(d.created_at);
                filasHoy.push({ k: claveSalida(d, t), bus: bus(d.interno), v: BAHIA_DE_IT[itId(d.itinerario_id, d.itinerario)], t: t });
            });
            if (r[1].error) console.warn("[CC] viajes de hoy:", r[1].error.message);
            else (r[1].data || []).forEach(function (d) {
                const t = ms(d.despacho_en);
                filasHoy.push({ k: claveSalida(d, t), bus: bus(d.interno), v: BAHIA_DE_IT[itId(d.itinerario_id)], t: t });
            });
            conteoFilas = filasHoy;
            conteoOk = true;
            pintar();
        } catch (e) {
            console.warn("[CC] salidas de hoy:", e && e.message);
        } finally {
            pidiendoConteo = false;
        }
    }

    // { cc: { bus: veces }, alm: { bus: veces } } con lo leído y los despachos de las últimas horas (el que acaban de
    // despachar cuenta enseguida, sin esperar el minuto)
    function contarHoy() {
        const h0 = medianocheCo(), vistos = {}, m = { cc: {}, alm: {} };
        const recientes = despachos.map(function (d) {
            const t = ms(d.created_at);
            return { k: claveSalida(d, t), bus: bus(d.interno), v: BAHIA_DE_IT[itId(d.itinerario_id, d.itinerario)], t: t };
        });
        conteoFilas.concat(recientes).forEach(function (f) {
            if (!f.v || !f.bus || !f.t || f.t < h0 || vistos[f.k]) return;
            vistos[f.k] = true;
            m[f.v][f.bus] = (m[f.v][f.bus] || 0) + 1;
        });
        return m;
    }

    function vecesHoy(interno, k) {
        if (!hoyMapa || !hoyMapa[k]) return null;
        return hoyMapa[k][interno] || 0;
    }

    function vecesTxt(n) { return n === 0 ? "ninguna vez" : n === 1 ? "1 vez" : n + " veces"; }

    function hoyFrase(n, k) {
        return n ? "Hoy salió " + vecesTxt(n) + " " + VISTAS[k].por : "Hoy no ha salido " + VISTAS[k].por;
    }

    function claveCed(c) { return String(c == null ? "" : c).replace(/\D/g, "").replace(/^0+/, ""); }

    function textoBase(x) {
        const s = String(x || "").trim().toUpperCase().replace(/\s+/g, " ");
        if (/^\d+$/.test(s)) return "BASE " + s;          // "3" -> "BASE 3"
        return s.replace(/^BASE ?(\d+)$/, "BASE $1");     // "BASE3" -> "BASE 3"
    }

    // la base de cada conductor según la programación del día (CombuAsigna: programacion_turnos), por la cédula
    async function basesDe(a, ceds) {
        const claves = [], variantes = [];
        ceds.forEach(function (c) {
            const k = claveCed(c);
            if (!k || claves.indexOf(k) >= 0) return;
            claves.push(k);
            variantes.push(k, "0" + k, "00" + k);     // la cédula puede venir con ceros adelante
        });
        const out = {};
        if (!claves.length) return out;
        try {
            const { data, error } = await a.client.from("programacion_turnos").select("dni,base,fecha")
                .in("dni", variantes).gte("fecha", fechaCo(-1)).lte("fecha", fechaCo(0))
                .order("fecha", { ascending: false }).limit(1000);
            if (error) throw error;
            (data || []).forEach(function (r) {
                const k = claveCed(r.dni), b = textoBase(r.base);
                if (k && b && !out[k]) out[k] = b;      // la más nueva (hoy antes que ayer)
            });
        } catch (e) {
            console.warn("[CC] bases:", e && e.message);
        }
        return out;
    }

    // v1.39.0: desde qué hora está cada bus en su bahía (SQL v24: la base lo anota cada 30 s con el GPS)
    async function cargarBahias() {
        const a = app();
        if (!a || !activo || bahiasNo || Date.now() - bahiasUltima < BAHIAS_CADA_MS - 2000) return;
        bahiasUltima = Date.now();
        try {
            const { data, error } = await a.client.from("bahia_desde").select("mid,bahia,desde,visto");
            if (error) throw error;
            const m = {};
            (data || []).forEach(function (r) { m[String(r.mid)] = { bahia: r.bahia, desde: ms(r.desde), visto: ms(r.visto) }; });
            bahiaDesde = m;
            pintar();
        } catch (e) {
            const t = String((e && (e.code || "")) + " " + (e && e.message || ""));
            if (/PGRST205|42P01|does not exist|Could not find the table/i.test(t)) bahiasNo = true;
            console.warn("[CC] bahías:", e && e.message);
        }
    }

    // v1.39.0: el conductor de cada bus según el biométrico (conductor_del_bus, la misma consulta de la ventana Asignar)
    // y su WhatsApp (los celulares del comprobante del biométrico). Una vez por minuto con la pestaña abierta.
    async function cargarConductoresCc() {
        const a = app();
        if (!a || !activo || pidiendoCond || (a.gestor && a.gestor()) || !a.cedulaDeDrId) return;
        if (Date.now() - conductoresUltima < CONDUCTORES_CADA_MS) return;
        pidiendoCond = true;
        conductoresUltima = Date.now();
        try {
            await a.asegurarConductores();
            const { data, error } = await a.client.rpc("conductor_del_bus", {});
            if (error) throw error;
            const m = {}, ceds = [];
            (data || []).forEach(function (r) {
                const k = bus(r.interno);
                if (!k) return;
                const drId = String(r.dr_id || "").trim();
                const ced = drId ? a.cedulaDeDrId(drId) : "";
                m[k] = { nombre: String(r.nombre || "").trim(), drId: drId, segun: r.segun || "", desde: r.desde, ced: ced, cel: "" };
                if (ced) ceds.push(ced);
            });
            const cels = ceds.length ? await a.celularesDe(ceds) : {};
            const bases = ceds.length ? await basesDe(a, ceds) : {};      // v1.39.0
            Object.keys(m).forEach(function (k) {
                if (m[k].ced && cels[m[k].ced]) m[k].cel = cels[m[k].ced];
                // la base: la de la programación del día; si no está programado, la del correo en la hoja de Sonar
                m[k].base = (m[k].ced && bases[claveCed(m[k].ced)]) || textoBase(a.baseDeDrId ? a.baseDeDrId(m[k].drId) : "");
            });
            conductoresBus = m;
            pintar();
        } catch (e) {
            console.warn("[CC] conductores:", e && e.message);
        } finally {
            pidiendoCond = false;
        }
    }

    // v1.38.0: lo que sacaron y añadieron a mano en la lista del CC (SQL v23), para "Lo que pasó"
    async function cargarCambiosCc(ya) {
        const a = app();
        if (!a || !activo || cambiosCcNo || (a.gestor && a.gestor())) return;
        if (!ya && Date.now() - cambiosCcUltima < CAMBIOS_CADA_MS) return;
        cambiosCcUltima = Date.now();
        try {
            const { data, error } = await a.client.rpc("fila_cambios", { p_punto: PUNTO, p_horas: SALIERON_H });
            if (error) throw error;
            cambiosCc = data || [];
            cambiosCcOk = true;
            pintar();
        } catch (e) {
            const t = String((e && (e.code || "")) + " " + (e && e.message || ""));
            if (/PGRST202|42883|does not exist|Could not find the function/i.test(t)) cambiosCcNo = true;
            console.warn("[CC] cambios:", e && e.message);
        }
    }

    // ---------------------------------------------------------------- pintar
    function vienenBajando(enLista) {
        const ahora = Date.now();
        const ultimo = {};      // bus -> su despacho más nuevo
        despachos.forEach(function (d) {
            const b = bus(d.interno);
            if (!ultimo[b] || ms(d.created_at) > ms(ultimo[b].created_at)) ultimo[b] = d;
        });
        return Object.keys(ultimo).map(function (b) { return ultimo[b]; }).filter(function (d) {
            const it = itId(d.itinerario_id, d.itinerario);
            const t = ms(d.created_at);
            return BAJAN[it] && t && ahora - t < VIENEN_MAX_MIN * 60000 && !enLista[bus(d.interno)] && !salioDeLaLista(d);
        }).map(function (d) {
            const pos = posicionDe(d.vehicle_id);
            return { interno: bus(d.interno), it: itId(d.itinerario_id, d.itinerario), nombre: nombreIt(itId(d.itinerario_id, d.itinerario), d.itinerario),
                     salio: ms(d.created_at), pos: pos, mid: d.vehicle_id,
                     falta: pos ? metros([pos.lat, pos.lon], GLORIETA) : null };
        }).sort(function (x, y) { return x.salio - y.salio; });
    }

    function salieron() {
        const ahora = Date.now();
        return despachos.filter(function (d) {
            const it = itId(d.itinerario_id, d.itinerario);
            const t = ms(d.created_at);
            if (!t || ahora - t >= SALIERON_H * 3600000 || DE_PASO[it]) return false;
            if (!SALE_POR[it] && !salioDeLaLista(d)) return false;     // v1.38.0: también el que salió de aquí con otro (4507)
            const v = vistaDeSalida(d, it);                             // v1.39.0: cada pestaña con las suyas
            return !v || v === vista;
        }).map(function (d) {
            const it = itId(d.itinerario_id, d.itinerario);
            return { interno: bus(d.interno), it: it || String(d.itinerario || "otro"), nombre: nombreIt(it, d.itinerario),
                     t: ms(d.created_at), ev: evaluar(d),
                     obs: /^Pasó adelante/.test(String(d.observaciones || "")) ? String(d.observaciones) : "" };
        });
    }

    // v1.39.0: por cuál bahía salió: por el itinerario (4504 el centro comercial, 4505 Almacentro); con otro itinerario,
    // la bahía donde esta pantalla lo vio por última vez antes del despacho (null: en ninguna, sale en las dos pestañas)
    function vistaDeSalida(d, it) {
        if (BAHIA_DE_IT[it]) return BAHIA_DE_IT[it];
        const e = salidas[claveDesp(d)];
        if (e && e.bahia) return e.bahia;
        const t = ms(d.created_at), b = bus(d.interno);
        for (let i = historial.length - 1; i >= 0; i--) {
            const h = historial[i];
            if (t && h.t > t + 40000) continue;
            const x = h.buses.find(function (y) { return y.interno === b; });
            if (x) return x.sitio === "cc" || x.sitio === "alm" ? x.sitio : null;
        }
        return null;
    }

    // ---------------------------------------------------------------- v1.39.0: tiempo en la bahía, frecuencia, conductor
    function horaCorta(ts) {
        const m = String(ts || "").match(/(\d{2}:\d{2})/);
        return m ? m[1] : "";
    }

    function enBahiaTxt(b) {
        if (!b.bahiaDesde) return "";
        const m = minutos(b.bahiaDesde);
        return (m < 1 ? "acaba de llegar a la bahía" : "lleva " + textoMin(m) + " en la bahía") + " (desde " + hora(b.bahiaDesde) + ")";
    }

    function frecuenciaHtml(sal) {
        if (!despachosOk || !sal.length) return "";
        const m = minutos(sal[0].t);
        const falta = FRECUENCIA_MIN - m;
        return '<span class="cc-frec ' + (falta > 0 ? "cc-frec-espera" : "cc-frec-ya") + '">' +
            "Frecuencia " + FRECUENCIA_MIN + " min: el último (" + esc(sal[0].interno) + ") salió " + esc(haceTxt(sal[0].t)) +
            (falta > 0 ? " · faltan " + falta + " min" : " · ya se cumplieron los " + FRECUENCIA_MIN + " min") + "</span>";
    }

    function conductorHtml(interno, grande) {
        const c = conductoresBus[interno];
        if (!c || !c.nombre) return "";
        const a = app();
        const url = c.cel && a && a.enlaceWhatsapp ? a.enlaceWhatsapp(c.cel) : "";
        const marca = c.segun === "marca" ? (horaCorta(c.desde) ? "marcó " + horaCorta(c.desde) : "marcó entrada")
            : c.segun === "programacion" ? "programado, sin marcar" : "";
        return '<span class="cc-cond' + (grande ? " cc-cond-grande" : "") + '">' +
            '<span class="cc-cond-nombre">' + esc(c.nombre) + "</span>" +
            (c.base ? '<span class="cc-cond-base" title="Base del conductor">' + esc(c.base) + "</span>" : "") +
            (marca ? '<span class="cc-cond-marca">' + esc(marca) + "</span>" : "") +
            (url ? '<a class="cc-wa" href="' + esc(url) + '" target="_blank" rel="noopener" title="WhatsApp de ' + esc(c.nombre) +
                ': escribirle o llamarlo" aria-label="WhatsApp de ' + esc(c.nombre) + '">' + (a.iconoWhatsapp ? a.iconoWhatsapp() : "") +
                (grande ? "<span>WhatsApp</span>" : "") + "</a>" : "") +
            "</span>";
    }

    // v1.39.0: los de la bahía de esta pestaña (con su turno: 1, 2, 3… en orden de llegada) y los que no están en
    // ninguna de las dos bahías (salen en las dos pestañas)
    function deLaVista(lista) {
        const bahia = lista.filter(function (b) { return b.sitio.k === vista; });
        bahia.forEach(function (b, i) { b.tv = i + 1; });
        return { bahia: bahia, fuera: lista.filter(function (b) { return !enBahia(b); }) };
    }

    function hoyHtml(interno, grande) {
        const n = vecesHoy(interno, vista);
        if (n == null) return "";
        const V = VISTAS[vista];
        if (grande) return '<span class="cc-sigue-hoy">' + esc(hoyFrase(n, vista)) + " (desde las 12 de la noche)</span>";
        return '<span class="cc-hoy' + (n ? "" : " cc-hoy-0") + '" title="Veces que salió hoy ' + esc(V.por) + ' (desde las 12 de la noche)">' +
            n + (n === 1 ? " salida" : " salidas") + " hoy</span>";
    }

    function pintarTitulos() {
        const V = VISTAS[vista];
        const pane = document.getElementById("paneCc");
        if (pane) pane.setAttribute("data-vista", vista);
        const t = pane && pane.querySelector(".cc-titulo");
        if (t) t.textContent = V.titulo;
        const l = document.getElementById("ccListaTit");
        if (l) l.textContent = "Lista de la " + V.enLa;
        const m = document.getElementById("ccManual");      // v1.40.0
        if (m) m.hidden = !(puedeDespachar() && app().despachoManual);
        estiloBahias();
    }

    function pintar() {
        const pane = document.getElementById("paneCc");
        const r = armarLista();
        if (filasOk) guardarFoto(r.lista);
        if (filasOk) revisarFuera(r.lista);
        if (filasOk) {
            Object.keys(VISTAS).forEach(function (k) {     // v1.39.0: cada pestaña cuenta los de su bahía
                const badge = document.getElementById(VISTAS[k].badge);
                if (badge) badge.textContent = String(r.lista.filter(function (b) { return b.sitio.k === k; }).length);
            });
        }
        if (!pane || !activo) return;
        hoyMapa = conteoOk ? contarHoy() : null;
        pintarTitulos();
        const enLista = {};
        r.lista.concat(r.dePaso, r.viejos, r.repetidos).forEach(function (b) { enLista[b.interno] = true; });
        const vienen = despachosOk ? vienenBajando(enLista) : [];
        const sal = despachosOk ? salieron() : [];
        const v = deLaVista(r.lista);
        const sigue = v.bahia.find(function (b) { return !b.despachado; }) || null;
        pintarSigue(v, sigue, sal);
        pintarLista(r, v, sigue);
        pintarVienen(vienen);
        pintarUltimo(sal);
        pintarPaso(r, sal);
        pintarCuentas(v, vienen.length, sal);
        pintarMapa(v, vienen, sigue);
        const act = document.getElementById("ccActualizado");
        if (act) act.textContent = "Actualizado " + hora(Date.now());
        preguntarSiToca(r.lista);
    }

    function pintarSigue(v, p, sal) {
        const frec = frecuenciaHtml(sal || []);   // v1.39.0
        const el = document.getElementById("ccSigue");
        if (!el) return;
        if (!filasOk) { el.innerHTML = '<div class="cc-sigue-vacio">Cargando la lista…</div>'; return; }
        const V = VISTAS[vista];
        // los que van antes en la lista pero no están en una bahía (no cuentan para el orden mientras no estén)
        // v1.39.0: comentario apagado (MOSTRAR_COMENTARIOS): ya no se arma
        const antes = !MOSTRAR_COMENTARIOS ? [] : v.fuera.filter(function (b) { return (!p || b.turno < p.turno) && !b.despachado; });
        const ojo = antes.length ? '<div class="cc-sigue-ojo">Antes en la lista, pero fuera de las bahías: ' + antes.map(function (b) {
            return "<b>" + esc(b.interno) + "</b> (" + esc(b.turno) + ".º, " + esc(textoDonde(b)) +
                (b.fueraMin != null && b.fueraMin >= 1 ? ", lleva " + esc(textoMin(b.fueraMin)) + " fuera" : "") + ")";
        }).join(" · ") + ". Si llega a una bahía, sale primero.</div>" : "";
        if (!p) {
            el.innerHTML = '<div class="cc-sigue cc-sigue-aviso"><span class="cc-sigue-lbl">Sigue</span>' +
                '<span class="cc-sigue-nadie">Nadie está esperando en la ' + esc(V.enLa) + " ahora.</span>" +
                (frec ? '<span class="cc-sigue-frec">' + frec + "</span>" : "") + "</div>" + ojo;
            return;
        }
        const despues = v.bahia.filter(function (b) { return b.tv > p.tv && !b.despachado; }).slice(0, 3)
            .map(function (b) { return "<b>" + esc(b.interno) + "</b>"; }).join(" · ");
        const sale = SALE_CON[vista];
        const boton = puedeDespachar()
            ? '<button type="button" class="btn btn-primary cc-btn-despachar-grande" data-despachar="' + esc(p.interno) + '">' +
              "Despachar el " + esc(p.interno) + '<small>sale con ' + esc(nombreIt(sale)) + "</small></button>"
            : "";
        el.innerHTML =
            '<div class="cc-sigue">' +
            '<span class="cc-sigue-lbl">Sigue</span>' +
            '<span class="cc-sigue-bus">' + esc(p.interno) + "</span>" +
            '<span class="cc-sigue-info">' + chipSitio(p.sitio, p.pos) + detalleSitio(p) +
            '<span class="cc-sigue-espera">' + esc(p.tv) + ".º en la bahía · llegó " + esc(hora(p.llego)) +
            " · lleva " + esc(textoMin(minutos(p.llego))) + "</span>" +
            (p.bahiaDesde ? '<span class="cc-sigue-bahia">' + esc(enBahiaTxt(p)) + "</span>" : "") +
            conductorHtml(p.interno, true) +
            hoyHtml(p.interno, true) +
            (despues ? '<span class="cc-sigue-despues">Después: ' + despues + "</span>" : "") +
            (frec ? '<span class="cc-sigue-frec">' + frec + "</span>" : "") +
            "</span>" + boton +
            "</div>" + ojo;
    }

    function pintarLista(r, v, sigue) {
        const el = document.getElementById("ccLista");
        if (!el) return;
        if (!filasOk) { el.innerHTML = '<div class="loading">Cargando…</div>'; return; }
        let h = "";
        {
            const puede = puedeDespachar();
            // v1.39.0 (tarde): cada pestaña con SU bahía (se ve siempre, aunque esté vacía), con su turno, y aparte los que
            // todavía no llegan a ninguna de las dos (esos salen en las dos pestañas, sin turno)
            const grupos = [{ k: vista, titulo: VISTAS[vista].bahia, it: SALE_CON[vista], buses: v.bahia }];
            if (v.fuera.length) grupos.push({ k: "fuera", titulo: "Todavía no están en una bahía", it: "", buses: v.fuera });
            h += '<table class="cc-tabla"><thead><tr><th>Turno</th><th>Bus</th><th>Llegó</th><th>Espera</th><th>Dónde está</th><th></th></tr></thead>';
            grupos.forEach(function (g) {
                const n = g.buses.length;
                h += '<tbody class="cc-grupo-' + g.k + '"><tr class="cc-grupo"><td colspan="6">' +
                    '<span class="cc-grupo-tit">' + esc(g.titulo) + "</span>" +
                    '<span class="cc-grupo-n">' + n + (n === 1 ? " bus" : " buses") + "</span>" +
                    (g.it ? '<span class="cc-grupo-it">salen con <b>' + esc(nombreIt(g.it)) + "</b></span>" : "") +
                    "</td></tr>";
                if (!n) h += '<tr class="cc-grupo-vacio"><td colspan="6">Nadie en esta bahía.</td></tr>';
                g.buses.forEach(function (b) { h += filaBus(b, sigue, puede); });
                h += "</tbody>";
            });
            h += "</table>";
        }
        // v1.39.0 (17-dic): los comentarios de la lista quedan apagados: ni se arman ni se ven
        if (!MOSTRAR_COMENTARIOS) { el.innerHTML = h; return; }
        notasLista(r, h, el);
    }

    function filaBus(b, sigue, puede) {
                const clase = b.despachado ? "cc-fila-salio" : (enBahia(b) ? "" : "cc-fila-fuera") + (b === sigue ? " cc-fila-sigue" : "");
                let acc = "";
                if (b.despachado) {
                    acc = '<span class="cc-ya-salio">Despachado ' + esc(hora(b.despachado.t)) + " con " + esc(b.despachado.nombre || nombreIt(b.despachado.it)) +
                        " · " + esc(haceTxt(b.despachado.t)) + "</span>";
                } else {
                    if (puede) {
                        acc += '<button type="button" class="' + (enBahia(b) ? "cc-btn-despachar" : "cc-btn-despachar cc-btn-despachar-2") +
                            '" data-despachar="' + esc(b.interno) + '" title="Despachar hacia el aeropuerto">Despachar</button>';
                    }
                    acc += '<button type="button" class="cc-btn-sacar" data-sacar="' + esc(b.interno) +
                        '" title="Sacar de la lista">Sacar</button>';
                }
                return '<tr data-bus="' + esc(b.interno) + '"' + (clase.trim() ? ' class="' + clase.trim() + '"' : "") + ">" +
                    '<td class="cc-turno">' + (b.sitio.k === vista ? esc(b.tv) : "—") + "</td>" +
                    '<td class="cc-bus"><span class="cc-bus-num">' + esc(b.interno) + "</span>" + (b.aMano ? ' <span class="cc-amano">a mano</span>' : "") +
                    hoyHtml(b.interno, false) + conductorHtml(b.interno, false) + "</td>" +
                    "<td>" + esc(hora(b.llego)) + "</td>" +
                    '<td class="cc-espera">' + esc(textoMin(minutos(b.llego))) + "</td>" +
                    '<td class="cc-donde-td"><div class="cc-donde"' + (b.pos ? ' data-ver-mapa="' + esc(b.interno) + '" role="button" tabindex="0" title="Ver el ' +
                        esc(b.interno) + ' en el mapa"' : "") + ">" + chipSitio(b.sitio, b.pos) + detalleSitio(b) + "</div>" +
                    (b.bahiaDesde && !b.despachado ? '<span class="cc-en-bahia">' + esc(enBahiaTxt(b)) + "</span>" : "") +
                    (SALE_CON[b.sitio.k] && !b.despachado ? '<span class="cc-sale-con">sale con ' + esc(nombreIt(SALE_CON[b.sitio.k])) + "</span>" : "") +
                    (b.fueraMin >= PREGUNTAR_MIN ? '<span class="cc-fuera-min">' + esc(textoMin(b.fueraMin)) + " fuera de las bahías</span>" : "") +
                    "</td>" +
                    '<td class="cc-acc">' + acc + "</td></tr>";
    }

    // las notas de debajo de la tabla (apagadas desde la v1.39.0: solo corren con MOSTRAR_COMENTARIOS)
    function notasLista(r, h, el) {
        const notas = [];
        if (r.dePaso.length) {
            notas.push("De paso hacia Nutibara (no cuentan en esta lista): " +
                r.dePaso.map(function (b) { return "<b>" + esc(b.interno) + "</b>"; }).join(", ") + ".");
        }
        if (r.viejos.length) {
            notas.push("No se muestra" + (r.viejos.length > 1 ? "n " : " ") +
                r.viejos.map(function (b) { return "<b>" + esc(b.interno) + "</b> (en la lista desde las " + esc(hora(b.llego)) + ")"; }).join(", ") +
                ": lleva más de " + FANTASMA_H + " horas en la lista sin GPS (fila vieja del programa).");
        }
        const dobles = r.repetidos.filter(function (b) { return b.doble; });
        const solos = r.repetidos.filter(function (b) { return !b.doble; });
        if (dobles.length) {
            notas.push("Sale" + (dobles.length > 1 ? "n" : "") + " dos veces en la lista del programa: " +
                dobles.map(function (b) { return "<b>" + esc(b.interno) + "</b> (la de las " + esc(hora(b.llego)) + ")"; }).join(", ") +
                ". Esa es de un GPS que ya no está en Sonar: aquí cuenta una sola vez, con el GPS que sí funciona.");
        }
        if (solos.length) {
            notas.push("No se muestra" + (solos.length > 1 ? "n " : " ") +
                solos.map(function (b) { return "<b>" + esc(b.interno) + "</b> (en la lista desde las " + esc(hora(b.llego)) + ")"; }).join(", ") +
                ": está sin GPS porque ese equipo ya no es de ninguno de los buses (el bus cambió de GPS en Sonar). Es un renglón viejo del programa.");
        }
        if (notas.length) h += '<div class="cc-notas">' + notas.map(function (n) { return "<p>" + n + "</p>"; }).join("") + "</div>";
        el.innerHTML = h;
    }

    function pintarVienen(v) {
        const el = document.getElementById("ccVienen");
        if (!el) return;
        if (!despachosOk) { el.innerHTML = '<div class="loading">Cargando…</div>'; return; }
        if (!v.length) { el.innerHTML = '<div class="cc-vacio">Nadie viene bajando ahora.</div>'; return; }
        el.innerHTML = '<ul class="cc-items">' + v.map(function (x) {
            const donde = x.pos ? (x.falta < LEJOS_M ? "ya está llegando" : "le faltan " + distTxt(x.falta)) : "sin GPS";
            return '<li><span class="cc-item-bus">' + esc(x.interno) + '</span><span class="cc-item-txt">salió del aeropuerto ' +
                esc(hora(x.salio)) + " con " + esc(x.nombre || nombreIt(x.it)) + " · hace " + esc(textoMin(minutos(x.salio))) +
                '</span><span class="cc-item-extra">' + esc(donde) + "</span></li>";
        }).join("") + "</ul>";
    }

    // ---------------------------------------------------------------- v1.38.0: el último que salió y "Lo que pasó"
    function motivoTxt(lista, codigo) {
        const m = lista.find(function (x) { return x[0] === codigo; });
        return m ? m[1] : String(codigo || "");
    }

    function haceTxt(t) {
        const m = minutos(t);
        return m == null ? "" : m < 1 ? "hace un momento" : "hace " + textoMin(m);
    }

    function esperoTxt(x) {
        return x.ev && x.ev.llego && x.t > x.ev.llego ? textoMin(Math.round((x.t - x.ev.llego) / 60000)) : "";
    }

    function salioTxt(x) {
        return "con <b>" + esc(x.nombre || nombreIt(x.it)) + "</b>" + (SALE_POR[x.it] ? " por " + esc(SALE_POR[x.it]) : "");
    }

    // ¿salió en orden? (solo se sabe si esta pantalla estaba abierta cuando salió)
    function chipResultado(ev) {
        if (!ev) return '<span class="cc-res cc-res-nd" title="Esta pantalla no estaba abierta cuando salió">puesto sin dato</span>';
        const con = ev.juntos && ev.juntos.length ? " · salió junto con el " + ev.juntos.join(", ") : "";
        if (ev.res === "orden") return '<span class="cc-res cc-res-ok">✓ En orden · iba ' + esc(ev.turno) + ".º" + esc(con) + "</span>";
        if (ev.res === "salto") {
            return '<span class="cc-res cc-res-mal">✗ Se saltó ' + (ev.saltados.length > 1 ? "a los " : "al ") +
                ev.saltados.map(function (y) { return esc(y.bus) + " (" + esc(textoBahia(y.sitio)) + ")"; }).join(", ") +
                " · iba " + esc(ev.turno) + ".º</span>";
        }
        return '<span class="cc-res cc-res-med">≈ Iba ' + esc(ev.turno) + ".º · el de adelante no estaba en una bahía (" +
            ev.fuera.map(function (y) { return esc(y.bus); }).join(", ") + ")</span>";
    }

    function pintarUltimo(sal) {
        const el = document.getElementById("ccUltimo");
        if (!el) return;
        if (!despachosOk) { el.innerHTML = '<div class="cc-ultimo cc-ultimo-vacio">Cargando los despachos…</div>'; return; }
        if (!sal.length) {
            el.innerHTML = '<div class="cc-ultimo cc-ultimo-vacio"><span class="cc-ultimo-lbl">Último que salió</span>' +
                "Nadie ha salido " + esc(VISTAS[vista].de) + " en las últimas " + SALIERON_H + " horas.</div>";
            return;
        }
        const x = sal[0], esp = esperoTxt(x);
        const antes = sal.slice(1, 4).map(function (y) { return "<b>" + esc(y.interno) + "</b> " + esc(hora(y.t)); }).join(" · ");
        el.innerHTML =
            '<div class="cc-ultimo">' +
            '<span class="cc-ultimo-lbl">Último que salió</span>' +
            '<div class="cc-ultimo-fila">' +
            '<span class="cc-ultimo-bus">' + esc(x.interno) + "</span>" +
            '<div class="cc-ultimo-info">' +
            '<span class="cc-ultimo-que"><b>' + esc(hora(x.t)) + "</b> · " + esc(haceTxt(x.t)) + " · salió " + salioTxt(x) +
            (esp ? " · esperó " + esc(esp) : "") + "</span>" +
            chipResultado(x.ev) +
            "</div></div>" +
            (antes ? '<div class="cc-ultimo-antes">Antes salieron: ' + antes + "</div>" : "") +
            '<div class="cc-ultimo-frec">' + frecuenciaHtml(sal) + "</div>" +
            "</div>";
    }

    function eventosPaso(r, sal) {
        const desde = Date.now() - (pasoTodo ? SALIERON_H * 60 : PASO_MIN) * 60000;
        const ev = [], vistos = {};
        sal.forEach(function (x) { if (x.t >= desde) ev.push({ t: x.t, k: "sale", x: x }); });
        // llegadas: los que están en la lista (el añadido a mano sale como "añadido" si se pudieron leer los cambios)
        r.lista.forEach(function (b) {
            vistos[claveBus(b)] = true;
            if (enBahia(b) && b.sitio.k !== vista) return;      // v1.39.0: el de la otra bahía sale en la otra pestaña
            if (b.aMano && cambiosCcOk) return;
            if (b.llego && b.llego >= desde) ev.push({ t: b.llego, k: "llega", b: b });
        });
        // y los que ya se fueron, si esta pantalla los vio en la lista (con la bahía de la última vez que los vio)
        for (let i = historial.length - 1; i >= 0; i--) {
            historial[i].buses.forEach(function (x) {
                const k = claveBus(x);
                if (vistos[k] || !x.llego || x.llego < desde) return;
                vistos[k] = true;
                if ((x.sitio === "cc" || x.sitio === "alm") && x.sitio !== vista) return;
                ev.push({ t: x.llego, k: "llega", b: { interno: x.interno, llego: x.llego }, ido: true });
            });
        }
        cambiosCc.forEach(function (c) {
            const t = ms(c.hora);
            if (!t || t < desde || (c.tipo === "sacado" && c.movido)) return;      // el cambio de puesto sale en su "añadido"
            ev.push({ t: t, k: c.tipo === "sacado" ? "saca" : (c.movido ? "mueve" : "anade"), c: c });
        });
        return ev.sort(function (a, b) { return b.t - a.t; });
    }

    const ETIQUETA = { sale: "Salió", llega: "Llegó", saca: "Sacado", anade: "Añadido", mueve: "Movido" };

    function filaPaso(e) {
        let num = "", txt = "", res = "";
        if (e.k === "sale") {
            const esp = esperoTxt(e.x);
            num = e.x.interno;
            txt = salioTxt(e.x) + (esp ? " · esperó " + esc(esp) : "");
            res = chipResultado(e.x.ev) + (e.x.obs ? '<span class="cc-paso-nota">' + esc(e.x.obs) + "</span>" : "");
        } else if (e.k === "llega") {
            const b = e.b;
            num = b.interno;
            if (e.ido) txt = "a la lista";
            else if (b.despachado) txt = "a la lista · ya lo despacharon";
            else if (b.sitio && b.sitio.k === vista) txt = "a la lista · va <b>" + esc(b.tv) + ".º</b> en la bahía" + (b.aMano ? " (a mano)" : "");
            else txt = "a la lista · todavía no está en una bahía" + (b.aMano ? " (a mano)" : "");
        } else {
            const c = e.c, saca = e.k === "saca";
            num = bus(c.interno);
            txt = esc(motivoTxt(saca ? MOTIVOS_SACAR : MOTIVOS_ANADIR, c.motivo)) + (c.nota ? " — " + esc(c.nota) : "");
            if (c.estado === "deshecho") res = '<span class="cc-res cc-res-nd">deshecho</span>';
        }
        return '<li class="cc-paso-fila cc-paso-' + e.k + '">' +
            '<span class="cc-paso-hora">' + esc(hora(e.t)) + "</span>" +
            '<span class="cc-paso-etq">' + esc(ETIQUETA[e.k]) + "</span>" +
            '<span class="cc-paso-bus">' + esc(num) + "</span>" +
            '<span class="cc-paso-txt">' + txt + "</span>" +
            (res ? '<span class="cc-paso-res">' + res + "</span>" : "") + "</li>";
    }

    function pintarPaso(r, sal) {
        const el = document.getElementById("ccPaso");
        if (!el) return;
        const cuando = document.getElementById("ccPasoCuando");
        if (cuando) cuando.textContent = pasoTodo ? "(últimas " + SALIERON_H + " horas)" : "(última hora)";
        const mas = document.getElementById("ccPasoMas");
        if (mas) mas.textContent = pasoTodo ? "Ver solo la última hora" : "Ver las " + SALIERON_H + " horas";
        if (!filasOk || !despachosOk) { el.innerHTML = '<div class="loading">Cargando…</div>'; return; }
        const ev = eventosPaso(r, sal);
        if (!ev.length) {
            el.innerHTML = '<div class="cc-vacio">No ha pasado nada ' + (pasoTodo ? "en las últimas " + SALIERON_H + " horas." : "en la última hora.") + "</div>";
            return;
        }
        el.innerHTML = '<ol class="cc-paso">' + ev.map(filaPaso).join("") + "</ol>";
    }

    function pintarCuentas(v, vienen, sal) {
        const el = document.getElementById("ccCuentas");
        if (!el) return;
        const ok = sal.filter(function (x) { return x.ev && x.ev.res === "orden"; }).length;
        const mal = sal.filter(function (x) { return x.ev && x.ev.res === "salto"; }).length;
        let hoy = null;
        if (hoyMapa && hoyMapa[vista]) hoy = Object.keys(hoyMapa[vista]).reduce(function (s, k) { return s + hoyMapa[vista][k]; }, 0);
        el.innerHTML =
            '<span class="cc-cuenta"><b>' + v.bahia.length + "</b> en la bahía</span>" +
            (v.fuera.length ? '<span class="cc-cuenta"><b>' + v.fuera.length + "</b> todavía sin bahía</span>" : "") +
            (hoy != null ? '<span class="cc-cuenta" title="Desde las 12 de la noche"><b>' + hoy + "</b> salidas hoy</span>" : "") +
            '<span class="cc-cuenta"><b>' + (despachosOk ? vienen : "…") + "</b> vienen bajando</span>" +
            '<span class="cc-cuenta"><b>' + (despachosOk ? sal.length : "…") + "</b> salieron (" + SALIERON_H + " h)</span>" +
            (ok || mal ? '<span class="cc-cuenta"><span class="cc-ok">✓ ' + ok + '</span> · <span class="cc-mal">✗ ' + mal + "</span></span>" : "");
    }

    // ---------------------------------------------------------------- mapa: cada bus en su punto exacto del GPS
    function crearMapa() {
        const el = document.getElementById("ccMapa");
        if (!el || typeof L === "undefined" || mapa) return;
        mapa = L.map(el, { zoomControl: true, attributionControl: false }).setView([6.2368, -75.5702], 16);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(mapa);
        polyCc = L.polygon(BAHIA_CC, { color: "#059669", weight: 2, fillOpacity: 0.12 }).addTo(mapa)
            .bindTooltip("Bahía del centro comercial (sale con " + nombreIt("4504") + ")", { direction: "top" });
        polyAlm = L.polygon(BAHIA_ALM, { color: "#4f46e5", weight: 2, fillOpacity: 0.12 }).addTo(mapa)
            .bindTooltip("Bahía de Almacentro (sale con " + nombreIt("4505") + ")", { direction: "top" });
        L.circleMarker(GLORIETA, { radius: 5, color: "#475467", weight: 2, fillOpacity: 0.6 }).addTo(mapa)
            .bindTooltip("Glorieta de San Diego (aquí llegan)", { direction: "top" });
        L.circleMarker(EXPOSICIONES, { radius: 5, color: "#d97706", weight: 2, fillOpacity: 0.6 }).addTo(mapa)
            .bindTooltip("Dejan pasajeros", { direction: "top" });
        capaRastros = L.layerGroup().addTo(mapa);      // v1.42.0: debajo de los buses
        capaBuses = L.layerGroup().addTo(mapa);
        // v1.42.0: si la persona mueve o acerca el mapa, se respeta 2 min; "Ver todos" lo vuelve a encuadrar
        mapa.on("movestart zoomstart", function () { if (!encuadrando) tocadoEn = Date.now(); });
        const Todos = L.Control.extend({
            options: { position: "topright" },
            onAdd: function () {
                const caja = L.DomUtil.create("div", "cc-mapa-botones");
                [["cc-mapa-bahias", "Bahías", "Las dos bahías y los buses a menos de 1,2 km", false],
                 ["cc-mapa-ver-todos", "Ver todos", "Todos los buses de la lista y los que vienen bajando (hasta 5 km)", true]].forEach(function (x) {
                    const b = L.DomUtil.create("button", "cc-mapa-btn " + x[0], caja);
                    b.type = "button";
                    b.textContent = x[1];
                    b.title = x[2];
                    L.DomEvent.on(b, "click", function () {
                        encuadrar(true, x[3]);
                        tocadoEn = x[3] ? Date.now() : 0;      // "Ver todos" se respeta 2 min; "Bahías" vuelve a lo normal
                        encuadreClave = "";
                    });
                });
                L.DomEvent.disableClickPropagation(caja);
                return caja;
            },
        });
        mapa.addControl(new Todos());
    }

    // v1.39.0: la bahía de la pestaña va resaltada; la otra, con raya punteada
    function estiloBahias() {
        if (!polyCc || !polyAlm) return;
        const activa = { weight: 3, fillOpacity: 0.2, dashArray: null };
        const otra = { weight: 1.5, fillOpacity: 0.04, dashArray: "5 5" };
        polyCc.setStyle(vista === "cc" ? activa : otra);
        polyAlm.setStyle(vista === "alm" ? activa : otra);
    }

    // v1.42.0: cada bus en su punto exacto del GPS, con una flecha de hacia dónde va (si anda), pálido si el GPS es de hace
    // 3 min o más, y los puntitos reales de por dónde pasó (solo los de fuera de las bahías y los que vienen bajando).
    // Los marcadores se mueven en vez de borrarse, así la información abierta no se cierra a cada rato.
    function iconoBus(color, grande, flecha, viejo) {
        const tam = grande ? 20 : 16;
        return L.divIcon({
            className: "cc-marca" + (viejo ? " cc-marca-vieja" : ""),
            iconSize: [tam, tam], iconAnchor: [tam / 2, tam / 2],
            html: '<span class="cc-marca-punto" style="background:' + color + '"></span>' +
                (flecha == null ? "" : '<span class="cc-flecha" style="transform:rotate(' + Math.round(flecha) + 'deg)"></span>'),
        });
    }

    function dibujarRastro(mid, color) {
        const r = rastros[String(mid)] || [];
        if (r.length < 2) return;
        const pts = r.map(function (x) { return [x.lat, x.lon]; });
        const u = pts[pts.length - 1];
        if (!pts.some(function (p) { return metros(p, u) > 25; })) return;       // quieto: no hay rastro que mostrar
        L.polyline(pts, { color: color, weight: 3, opacity: 0.7, dashArray: "2 6", interactive: false }).addTo(capaRastros);
        pts.slice(0, -1).forEach(function (p) {
            L.circleMarker(p, { radius: 3.5, color: "#fff", weight: 1, fillColor: color, fillOpacity: 0.9, interactive: false }).addTo(capaRastros);
        });
    }

    function popupBus(b, titulo) {
        return '<div class="cc-pop-in"><b>' + esc(b.interno) + "</b> · " + esc(titulo) + detalleSitio(b, true) + "</div>";
    }

    function pintarMapa(v, vienen, sigue) {
        if (!mapa || !capaBuses) return;
        capaRastros.clearLayers();
        const vivos = {}, puntos = [];
        function poner(clave, b, color, grande, etiqueta, titulo, conRastro) {
            const pos = b.pos;
            vivos[clave] = true;
            const viejo = !!pos.t && Date.now() - pos.t >= GPS_TARDE_MIN * 60000;
            const flecha = pos.speed > QUIETO_KMH && pos.rumbo != null ? pos.rumbo : null;
            const llave = [color, grande, flecha == null ? "" : Math.round(flecha / 5), viejo].join("|");
            const pop = popupBus(b, titulo);
            let mk = marcas[clave];
            if (mk) {
                mk.setLatLng([pos.lat, pos.lon]);
                if (mk._ccLlave !== llave) { mk.setIcon(iconoBus(color, grande, flecha, viejo)); mk.setZIndexOffset(grande ? 500 : 0); }
                mk.setTooltipContent(esc(etiqueta));
                mk.setPopupContent(pop);
            } else {
                mk = L.marker([pos.lat, pos.lon], { icon: iconoBus(color, grande, flecha, viejo), zIndexOffset: grande ? 500 : 0 })
                    .bindTooltip(esc(etiqueta), { permanent: true, direction: "right", offset: [9, 0],
                                                  className: "cc-tip" + (color === COLOR.viene ? " cc-tip-viene" : "") })
                    .bindPopup(pop, { className: "cc-pop", maxWidth: 260 });
                mk.addTo(capaBuses);
                marcas[clave] = mk;
            }
            mk._ccLlave = llave;
            const tip = mk.getTooltip(), tipEl = tip && tip.getElement ? tip.getElement() : null;
            if (tipEl) tipEl.classList.toggle("cc-tip-sigue", color === COLOR.sigue);      // el que sigue: letrero encima, en verde
            if (conRastro) dibujarRastro(b.mid, color);
            puntos.push({ k: clave, p: [pos.lat, pos.lon], m: metros([pos.lat, pos.lon], GLORIETA) });
        }
        v.bahia.concat(v.fuera).forEach(function (b) {
            if (!b.pos) return;
            const enEsta = b.sitio.k === vista;
            const color = b === sigue ? COLOR.sigue : enEsta ? COLOR.bahia : COLOR.fuera;
            const viejoMin = b.pos.t ? minutos(b.pos.t) : null;
            const etiqueta = (enEsta ? b.tv + ".º " : "") + b.interno + (viejoMin != null && viejoMin >= GPS_TARDE_MIN ? " · " + textoMin(viejoMin) : "");
            const titulo = enEsta ? b.tv + ".º en la " + textoBahia(vista) + (b === sigue ? " (sigue)" : "")
                : chipTexto(b.sitio) + " · " + b.turno + ".º en la lista";
            poner("b:" + b.interno, b, color, b === sigue, etiqueta, titulo, !enEsta);
        });
        vienen.forEach(function (x) {
            if (!x.pos || x.falta > 2500) return;
            const b = { interno: x.interno, mid: x.mid, pos: x.pos, sitio: { k: "lejos" } };
            poner("v:" + x.interno, b, COLOR.viene, false, x.interno + " (viene)",
                  "viene bajando (salió del aeropuerto " + hora(x.salio) + ")", true);
        });
        Object.keys(marcas).forEach(function (k) {
            if (!vivos[k]) { capaBuses.removeLayer(marcas[k]); delete marcas[k]; }
        });
        ultimosPuntos = puntos;
        // se encuadra solo cuando cambian los buses cercanos o uno se sale de lo que se ve (y la persona no movió el mapa)
        const cerca = puntos.filter(function (x) { return x.m <= MAPA_CERCA_M; });
        const clave = cerca.map(function (x) { return x.k; }).sort().join(",");
        const el = document.getElementById("ccMapa");
        if (!el || !el.offsetWidth) return;
        const vista0 = mapa.getBounds();
        const fuera = cerca.some(function (x) { return !vista0.contains(x.p); });
        if (clave !== encuadreClave || fuera) {
            if (encuadrar(false)) encuadreClave = clave;
        }
    }

    function chipTexto(s) {
        const d = SITIO[s.k];
        if (s.junto) return "junto a la " + textoBahia(s.junto);
        if (s.k === "cerca" || s.k === "lejos") return d.txt.toLowerCase() + " (a " + distTxt(s.m) + ")";
        return d.txt.toLowerCase();
    }

    // las dos bahías, la glorieta, Exposiciones y los buses a menos de 1,2 km (con "Ver todos", hasta 5 km)
    function encuadrar(forzar, todos) {
        const el = document.getElementById("ccMapa");
        if (!mapa || !el || !el.offsetWidth) return false;
        if (!forzar && Date.now() - tocadoEn < TOCADO_MS) return false;
        const caja = L.latLngBounds(BAHIA_CC.concat(BAHIA_ALM, [GLORIETA, EXPOSICIONES]));
        const hasta = todos ? MAPA_TODOS_M : MAPA_CERCA_M;
        ultimosPuntos.forEach(function (x) { if (x.m <= hasta) caja.extend(x.p); });
        encuadrando = true;
        try { mapa.fitBounds(caja, { padding: [30, 30], maxZoom: 17, animate: false }); } finally { encuadrando = false; }
        return true;
    }

    // tocar "Dónde está" en la lista: el mapa va a ese bus y abre su información
    function verEnMapa(interno) {
        const mk = marcas["b:" + interno] || marcas["v:" + interno];
        if (!mapa || !mk) return;
        const el = document.getElementById("ccMapa");
        if (el) {
            const r = el.getBoundingClientRect();
            if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        tocadoEn = Date.now();
        encuadrando = true;
        try { mapa.setView(mk.getLatLng(), Math.max(mapa.getZoom(), 18), { animate: false }); } finally { encuadrando = false; }
        mk.openPopup();
    }

    // ---------------------------------------------------------------- sacar y añadir (SQL v23, punto Almacentro)
    function opciones(lista) {
        return '<option value="">Escoja…</option>' + lista.map(function (m) { return '<option value="' + m[0] + '">' + esc(m[1]) + "</option>"; }).join("");
    }

    function ventana(html) {
        let v = document.getElementById("ccVentana");
        if (!v) {
            v = document.createElement("div");
            v.id = "ccVentana";
            v.className = "cc-ventana";
            v.setAttribute("role", "dialog");
            v.setAttribute("aria-modal", "true");
            document.body.appendChild(v);
            v.addEventListener("click", function (ev) { if (ev.target === v) cerrarVentana(); });
        }
        v.innerHTML = '<div class="cc-ventana-caja">' + html + "</div>";
        v.hidden = false;
        const f = v.querySelector("select, input, textarea");
        const tactil = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
        if (f && !tactil) setTimeout(function () { f.focus(); }, 30);
        return v;
    }

    function cerrarVentana() {
        const v = document.getElementById("ccVentana");
        if (v) { v.hidden = true; v.innerHTML = ""; }
    }

    function errorVentana(msg) {
        const e = document.getElementById("ccVentanaError");
        if (e) { e.textContent = msg; e.hidden = !msg; }
    }

    function abrirSacar(interno, motivoSugerido, notaSugerida) {
        const v = ventana(
            "<h3>Sacar el " + esc(interno) + " de la lista</h3>" +
            '<p class="cc-ventana-ayuda">La lista es una sola para el centro comercial y Almacentro. Sale de la lista para todos ' +
            "(también en el portal del conductor). Si vuelve a llegar, entra de último.</p>" +
            '<label>Motivo<select id="ccMotivo">' + opciones(MOTIVOS_SACAR) + "</select></label>" +
            '<label>Escriba por qué (el conductor lo va a ver)<textarea id="ccNota" maxlength="300" rows="2"></textarea></label>' +
            '<div id="ccVentanaError" class="cc-ventana-error" hidden></div>' +
            '<div class="cc-ventana-botones"><button type="button" class="btn" data-cerrar>Cancelar</button>' +
            '<button type="button" class="btn btn-primary" id="ccConfirmar">Sacar el ' + esc(interno) + "</button></div>");
        if (motivoSugerido) v.querySelector("#ccMotivo").value = motivoSugerido;
        if (notaSugerida) v.querySelector("#ccNota").value = notaSugerida;
        v.querySelector("[data-cerrar]").onclick = cerrarVentana;
        v.querySelector("#ccConfirmar").onclick = async function () {
            const motivo = v.querySelector("#ccMotivo").value, nota = v.querySelector("#ccNota").value.trim();
            if (!motivo) return errorVentana("Escoja el motivo.");
            if (nota.length < 3) return errorVentana("Escriba por qué lo saca (el conductor lo va a ver).");
            this.disabled = true;
            const { error } = await app().client.rpc("fila_sacar", { p_interno: interno, p_punto: PUNTO, p_motivo: motivo, p_nota: nota });
            if (error) { this.disabled = false; return errorVentana(error.message || "No se pudo sacar."); }
            cerrarVentana();
            app().toast("success", "El " + interno + " salió de la lista.");
            cargarLista();
            cargarCambiosCc(true);
        };
    }

    // v1.37.0: los 51 buses de la flota para escoger, cada uno con dónde está ahora
    function busesParaEscoger() {
        const a = app();
        const flota = (a && a.flota && a.flota()) || {};
        const r = armarLista();
        const enLista = {}, dePaso = {};
        r.lista.forEach(function (b) { enLista[b.interno] = b; });
        r.dePaso.forEach(function (b) { dePaso[b.interno] = true; });
        const vistos = {}, out = [];
        Object.keys(flota).forEach(function (mid) {
            const interno = bus(flota[mid]);
            if (!interno || vistos[interno]) return;
            vistos[interno] = true;
            const pos = posicionDe(mid);
            const fresco = pos && pos.t && Date.now() - pos.t < 30 * 60000;
            out.push({ interno: interno, enLista: enLista[interno] || null, dePaso: !!dePaso[interno],
                       sitio: fresco ? sitioDe(pos) : { k: "sin", m: null } });
        });
        return out.sort(function (x, y) { return (Number(x.interno) || 0) - (Number(y.interno) || 0) || x.interno.localeCompare(y.interno); });
    }

    function textoChip(x) {
        if (x.enLista && x.enLista.despachado) return "ya despachado";
        if (x.enLista) return "en la lista" + (x.enLista.sitio.k === "cc" ? " · bahía CC" : x.enLista.sitio.k === "alm" ? " · bahía Almac." : "");
        if (x.dePaso) return "de paso";
        if (x.sitio.k === "cc") return "bahía CC";
        if (x.sitio.k === "alm") return "bahía Almac.";
        if (x.sitio.k === "pas") return "pasajeros";
        if (x.sitio.k === "cerca" || x.sitio.k === "lejos") return "a " + distTxt(x.sitio.m);
        return "sin GPS";
    }

    function pintarBusesTodos(v, buses) {
        const caja = v.querySelector("#ccBusesTodos");
        const q = bus(v.querySelector("#ccBus").value);
        if (!buses.length) { caja.innerHTML = '<div class="cc-vacio">Cargando los buses…</div>'; return; }
        const vis = buses.filter(function (x) { return !q || x.interno.indexOf(q) >= 0; });
        caja.innerHTML = vis.length ? vis.map(function (x) {
            const cerca = !x.enLista && (x.sitio.k === "cc" || x.sitio.k === "alm" || x.sitio.k === "pas" || x.sitio.k === "cerca");
            const cls = "cc-chip-bus" + (x.interno === q ? " cc-chip-elegido" : "") + (x.enLista ? " cc-chip-en-lista" : "") +
                (cerca ? " cc-chip-cerca" : "");
            return '<button type="button" class="' + cls + '" data-elegir="' + esc(x.interno) + '" title="' + esc(x.interno + " · " + textoChip(x)) + '">' +
                "<b>" + esc(x.interno) + "</b><small>" + esc(textoChip(x)) + "</small></button>";
        }).join("") : '<div class="cc-vacio">Ningún bus con ese número.</div>';
        const info = v.querySelector("#ccBusInfo");
        const x = buses.find(function (y) { return y.interno === q; });
        let t = "";
        if (x && x.enLista) t = "El " + x.interno + " ya está en la lista: se cambia al puesto que escoja.";
        else if (x) t = "El " + x.interno + ": " + (x.sitio.k === "cc" || x.sitio.k === "alm" ? "en la " + VISTAS[x.sitio.k].enLa
            : x.sitio.k === "sin" ? "sin GPS reciente" : textoDonde({ sitio: x.sitio })) + ".";
        info.textContent = t;
        info.hidden = !t;
    }

    function abrirAnadir() {
        const buses = busesParaEscoger();
        const v = ventana(
            "<h3>Añadir un bus a la lista</h3>" +
            '<p class="cc-ventana-ayuda">La lista es una sola para el centro comercial y Almacentro: el bus sale en la pestaña de la ' +
            "bahía donde esté. Toque el bus (están los " + (buses.length || 51) + ") o escriba el número. " +
            "Si el bus ya está en la lista, se cambia de puesto. Entra en menos de un minuto.</p>" +
            '<label>Número del bus<input id="ccBus" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="Escriba para buscar"></label>' +
            '<div id="ccBusesTodos" class="cc-buses-todos" aria-label="Todos los buses"></div>' +
            '<div id="ccBusInfo" class="cc-bus-info" hidden></div>' +
            '<label>Dónde lo pone<select id="ccDonde"><option value="primero">De primero (prelación)</option>' +
            '<option value="ultimo">De último (llega ahora)</option></select></label>' +
            '<label>Motivo<select id="ccMotivo">' + opciones(MOTIVOS_ANADIR) + "</select></label>" +
            '<label>Escriba por qué (el conductor lo va a ver)<textarea id="ccNota" maxlength="300" rows="2"></textarea></label>' +
            '<div id="ccVentanaError" class="cc-ventana-error" hidden></div>' +
            '<div class="cc-ventana-botones"><button type="button" class="btn" data-cerrar>Cancelar</button>' +
            '<button type="button" class="btn btn-primary" id="ccConfirmar">Añadir</button></div>');
        v.querySelector("[data-cerrar]").onclick = cerrarVentana;
        const entrada = v.querySelector("#ccBus");
        entrada.addEventListener("input", function () { pintarBusesTodos(v, buses); });
        v.querySelector("#ccBusesTodos").addEventListener("click", function (ev) {
            const b = ev.target.closest && ev.target.closest("[data-elegir]");
            if (!b) return;
            entrada.value = b.getAttribute("data-elegir");
            errorVentana("");
            pintarBusesTodos(v, buses);
        });
        pintarBusesTodos(v, buses);
        v.querySelector("#ccConfirmar").onclick = async function () {
            const interno = bus(v.querySelector("#ccBus").value);
            const motivo = v.querySelector("#ccMotivo").value, nota = v.querySelector("#ccNota").value.trim();
            if (!/^[0-9A-Za-z]{1,6}$/.test(interno)) return errorVentana("Toque el bus o escriba su número.");
            if (buses.length && !buses.some(function (x) { return x.interno === interno; })) {
                return errorVentana("El " + interno + " no está entre los " + buses.length + " buses. Toque uno de la lista.");
            }
            if (!motivo) return errorVentana("Escoja el motivo.");
            if (nota.length < 3) return errorVentana("Escriba por qué lo añade (el conductor lo va a ver).");
            let llego = Date.now();
            if (v.querySelector("#ccDonde").value === "primero") {
                const l = armarLista().lista.filter(function (b) { return b.interno !== interno && b.llego; });
                if (l.length) llego = Math.min(llego, l[0].llego - 1000);
            }
            this.disabled = true;
            const { error } = await app().client.rpc("fila_anadir", {
                p_interno: interno, p_punto: PUNTO, p_itinerario_id: null, p_llego_en: new Date(llego).toISOString(),
                p_motivo: motivo, p_nota: nota,
            });
            if (error) { this.disabled = false; return errorVentana(error.message || "No se pudo añadir."); }
            cerrarVentana();
            app().toast("success", "Listo: el " + interno + " entra a la lista en menos de un minuto.");
            cargarLista();
            cargarCambiosCc(true);
        };
    }

    // ---------------------------------------------------------------- lo que llama main.js
    function mostrar(pestana) {
        if (pestana === "cc" || pestana === "alm") {      // v1.39.0: Centro comercial o Almacentro (el mismo panel)
            if (pestana !== vista) cerrarVentana();
            vista = pestana;
        }
        const primera = !activo;
        activo = true;
        crearMapa();
        if (mapa) setTimeout(function () {
            encuadrando = true;
            try { mapa.invalidateSize(); } finally { encuadrando = false; }
            if (primera || Date.now() - tocadoEn >= TOCADO_MS) { encuadreClave = ""; encuadrar(false); }      // v1.42.0
        }, 60);
        if (primera) { cargarSalidas(); cargarFuera(); guardarRastros(); }
        pintar();
        cargarLista();
        cargarDespachos();
        if (!timerDesp) {
            timerDesp = setInterval(function () {
                const a = app();
                if (!activo || !navigator.onLine || document.visibilityState !== "visible") return;
                if (a && esPestana(a.pestana())) cargarDespachos();
                pintar();
            }, ACTIVO_CADA_MS);
        }
    }

    function filasCambiaron() {
        if (!activo) return;
        clearTimeout(timerLista);
        timerLista = setTimeout(cargarLista, 400);
    }

    function posicionesCambiaron() {
        guardarRastros();          // v1.42.0: aunque la pestaña no esté a la vista (para el rastro y hacia dónde va)
        if (activo) pintar();
    }

    document.addEventListener("click", function (ev) {
        const vm = ev.target.closest && ev.target.closest("[data-ver-mapa]");          // v1.42.0
        if (vm) { verEnMapa(vm.getAttribute("data-ver-mapa")); return; }
        const s = ev.target.closest && ev.target.closest("[data-sacar]");
        if (s) { abrirSacar(s.getAttribute("data-sacar")); return; }
        const d = ev.target.closest && ev.target.closest("[data-despachar]");
        if (d) { despachar(d.getAttribute("data-despachar")); return; }
        if (ev.target.closest && ev.target.closest("#ccPasoMas")) { pasoTodo = !pasoTodo; pintar(); return; }
        if (ev.target.closest && ev.target.closest("#ccAnadir")) { abrirAnadir(); return; }
        if (ev.target.closest && ev.target.closest("#ccManual")) abrirManualCc();      // v1.40.0
    });
    document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") cerrarVentana();
        if ((ev.key === "Enter" || ev.key === " ") && ev.target && ev.target.matches && ev.target.matches("[data-ver-mapa]")) {
            ev.preventDefault();
            verEnMapa(ev.target.getAttribute("data-ver-mapa"));
        }
    });

    window.CentroComercial = { mostrar: mostrar, filasCambiaron: filasCambiaron, posicionesCambiaron: posicionesCambiaron,
                               despachado: despachado,
                               // v1.40.0: para el despacho manual de subida (main.js)
                               enLista: enListaCc,
                               despacharBus: function (interno, itPedido) { despachar(bus(interno), itPedido); } };
})();
