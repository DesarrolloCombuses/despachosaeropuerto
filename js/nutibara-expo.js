/* global L */
/* ============================================================================
   Pestaña "Nutibara" (v1.41.0, 17-dic-2026): de Nutibara a Exposiciones
   ----------------------------------------------------------------------------
   Para el despachador de Exposiciones: cuántos buses hay en Nutibara, cuáles ya salieron hacia Exposiciones (subiendo
   al aeropuerto) y por dónde van, cuál está por llegar, cada cuánto pasan por Exposiciones y cuáles vienen bajando del
   aeropuerto. Todo con el GPS de Sonar (sonar_posiciones, el mismo del mapa) y los despachos (despachos_realizados).

   Lo que se sabe de 223 viajes reales con el GPS de Sonar (13 al 17-dic):
     - el despacho automático les pone el Nutibara-exposiciones-tunel-aeropuerto apenas entran a Nutibara (~1 min), y
       allá esperan ~20 min: la hora del despacho NO es la hora en que salen;
     - de Nutibara a Exposiciones se demoran ~11 min (la mitad entre 7 y 14 min);
     - pasan por Exposiciones uno cada ~17 min (la mitad entre 9 y 28 min).

   Las horas de LLEGADA a Nutibara, SALIDA de Nutibara y PASO por Exposiciones las anota la base cada 30 s (SQL v25:
   tabla nutibara_pasos). Si esa tabla no existe todavía, esta pantalla las anota ella misma mientras está abierta (y lo
   dice). Mismas reglas en los dos lados:
     - en Nutibara = a 300 m o menos del centro de la geocerca; salió = ya está a más de 400 m;
     - pasó por Exposiciones = con un despacho de subida, estuvo a 150 m o menos del punto de Exposiciones y ya está a
       más de 300 m (o cruzó la calle de Exposiciones hacia el sur). Una vez por despacho.

   No escribe nada en la base ni en Sonar. Solo pide datos cuando alguien abre esta pestaña. Archivo aparte: quitando las
   líneas que lo cargan (y el botón de la pestaña) queda todo como estaba.
   ========================================================================== */
(function () {
    "use strict";

    // ---------------------------------------------------------------- los sitios
    const NUTI = [6.252899, -75.5668395];                    // centro de la geocerca de Nutibara
    const GEOCERCA_NUTI = [[6.253755, -75.567023], [6.253179, -75.565982], [6.252048, -75.566754], [6.252614, -75.567599]];
    const EXPO = [6.238996, -75.572563];                     // "Exposiciones (fin aero)" de Sonar
    const EN_NUTI_M = 300;
    const SALIO_NUTI_M = 400;
    const EN_EXPO_M = 150;
    const SE_FUE_EXPO_M = 300;
    const CRUCE_M = 800;
    const NUTI_EXPO_M = 1672;                                // de Nutibara a Exposiciones en línea recta
    const AL_SUR = 0.0005;                                   // ~55 m al sur de Exposiciones: ya pasó
    const CORREDOR_M = 2500;                                 // más lejos que esto de los dos: no va por aquí
    const MAPA_VIENEN_M = 3500;                              // en el mapa, los que vienen bajando ya cerca
    const GPS_VIEJO_MIN = 15;
    const SUBIDA_VIGENTE_MIN = 120;
    const VIENEN_MAX_MIN = 150;
    const AUTO_SEG = 80;                                     // el despacho automático sale ~80 s después de entrar
    const ACTIVO_CADA_MS = 20000;
    const HOY_CADA_MS = 60000;
    const PASOS_CADA_MS = 30000;
    const PASO_MIN = 60;                                     // "Lo que pasó": la última hora (o 3 h con el botón)
    const PASARON_H = 3;
    const NORMAL_CADA_MIN = 17;                              // lo medido del 13 al 17-dic
    // Cuánto le falta para pasar por Exposiciones según a cuántos metros está (mediana de los 223 viajes)
    const FALTA_POR_DIST = [[250, 0.9], [500, 2.4], [750, 2.6], [1000, 3.0], [1250, 4.3], [1500, 5.8], [1750, 9.5]];
    const FALTA_LEJOS_MIN = 11;
    const SUBEN = { "4502": true, "3387": true, "3394": true };
    const BAJAN = { "4503": "nuti", "4413": "expo" };
    const NOMBRES_IT = {
        "4502": "Nutibara-exposiciones-tunel-aeropuerto", "3387": "Nutibara-Aeropuerto-Autopista",
        "3394": "Nutibara-Aeropuerto-Variante Palmas", "4503": "Aeropuerto-Tunel-Exposiciones-Nutibara",
        "4413": "Aeropuerto-Exposiciones",
    };
    const NOMBRE_A_ID = {
        nutibaraexposicionestunelaeropuerto: "4502", nutibaraaeropuertoautopista: "3387",
        nutibaraaeropuertovariantepalmas: "3394", aeropuertotunelexposicionesnutibara: "4503", aeropuertoexposiciones: "4413",
    };
    const EVENTOS = {
        llego_nutibara: { txt: "Llegó a Nutibara", cls: "llego" },
        salio_nutibara: { txt: "Salió de Nutibara", cls: "salio" },
        paso_exposiciones: { txt: "Pasó por Exposiciones", cls: "paso" },
    };
    const GUARDA = "nutibaraExpo.v1";

    // ---------------------------------------------------------------- estado
    let activo = false;
    let despachos = [], despachosOk = false, pidiendoDesp = false;
    let hoyFilas = [], hoyOk = false, hoyUltima = 0, pidiendoHoy = false;
    let pasos = [], pasosMaxId = 0, pasosOk = false, pasosNo = false, pasosUltima = 0, pidiendoPasos = false;
    let T = null, tiemposPidiendo = false, tiemposNo = false;
    let mapa = null, capaBuses = null, timer = null, pasoTodo = false;
    let mem = { dia: "", est: {}, ev: [], desde: 0, tick: 0 };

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

    function itId(id, nombre) {
        const s = String(id == null ? "" : id).trim();
        if (/^\d+$/.test(s)) return s;
        const k = String(nombre || s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
        return NOMBRE_A_ID[k] || null;
    }

    function nombreIt(id, nombre) {
        return NOMBRES_IT[id] || String(nombre || "otro itinerario");
    }

    function bus(v) {
        return String(v == null ? "" : v).trim().replace(/^0+/, "");
    }

    function fechaCo(dias) {           // la fecha de Colombia (UTC-5, sin horario de verano)
        return new Date(Date.now() - 5 * 3600000 + (dias || 0) * 86400000).toISOString().slice(0, 10);
    }

    function medianocheCo() {          // las 12 de la noche de hoy, hora de Colombia
        const d = new Date(Date.now() - 5 * 3600000);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5, 0, 0);
    }

    function cancelado(d) {
        return !!d.cancelled_at || String(d.estado || "").toUpperCase() === "CANCELADO";
    }

    function faltaExpoMin(dx) {        // minutos que le faltan para pasar por Exposiciones (lo medido)
        for (let i = 0; i < FALTA_POR_DIST.length; i++) if (dx <= FALTA_POR_DIST[i][0]) return FALTA_POR_DIST[i][1];
        return FALTA_LEJOS_MIN;
    }

    function minTxt(m) {               // "≈ 3 min" / "ya casi"
        if (m == null) return "—";
        if (m < 1) return "ya casi";
        return "≈ " + Math.round(m) + " min";
    }

    // ---------------------------------------------------------------- lo que esta pantalla anota (si no está la tabla)
    function cargarMem() {
        try {
            const m = JSON.parse(localStorage.getItem(GUARDA) || "null");
            if (m && m.dia === fechaCo(0) && m.est && Array.isArray(m.ev)) mem = m;
        } catch (e) { /* sin memoria: se empieza de cero */ }
        if (mem.dia !== fechaCo(0)) mem = { dia: fechaCo(0), est: {}, ev: [], desde: Date.now(), tick: 0 };
    }

    function guardarMem() {
        try { localStorage.setItem(GUARDA, JSON.stringify(mem)); } catch (e) { /* sin espacio: no importa */ }
    }

    function anotar(b, evento, t, desp) {
        mem.ev.push({ mid: b.mid, interno: b.interno, evento: evento, t: t, desp: desp || null });
    }

    // Las mismas reglas de la base (SQL v25), con el GPS que trae el mapa cada 15 s.
    function rastrear(buses) {
        const ahora = Date.now();
        if (mem.dia !== fechaCo(0)) mem = { dia: fechaCo(0), est: {}, ev: [], desde: ahora, tick: 0 };
        // si la pantalla estuvo cerrada o dormida, se empieza de nuevo (no se inventa lo que no se vio)
        if (!mem.tick || ahora - mem.tick > 2 * 60000) { mem.desde = ahora; mem.est = {}; }
        mem.tick = ahora;
        buses.forEach(function (b) {
            if (b.viejo || !b.pos.t) return;
            const st = mem.est[b.mid] || (mem.est[b.mid] = {});
            if (st.t && b.pos.t <= st.t) return;                       // el mismo GPS de antes
            if (b.dn <= EN_NUTI_M) {
                if (!st.nuti) {
                    st.nuti = true;
                    st.nutiDesde = st.t ? b.pos.t : null;              // la primera vez que se ve ya adentro: no se sabe
                    if (st.t) anotar(b, "llego_nutibara", b.pos.t);
                }
                st.nutiVisto = b.pos.t;
            } else if (st.nuti && b.dn > SALIO_NUTI_M) {
                st.nuti = false;
                const h = Math.min(b.pos.t, (st.nutiVisto || b.pos.t) + 30000);
                st.salio = h;
                anotar(b, "salio_nutibara", h);
            }
            if (b.sube && b.dT) {
                if (st.expoDesp !== b.dT) { st.expoDesp = b.dT; st.expoVisto = null; st.expoListo = false; }
                if (!st.expoListo && b.pos.t >= b.dT) {
                    if (b.dx <= EN_EXPO_M) {
                        st.expoVisto = b.pos.t;
                    } else if (st.expoVisto && b.dx > SE_FUE_EXPO_M) {
                        st.expoListo = true;
                        anotar(b, "paso_exposiciones", st.expoVisto, b.dT);
                    } else if (!st.expoVisto && st.lat != null && st.lat > EXPO[0] + 0.0002 && b.pos.lat <= EXPO[0] &&
                               b.pos.lon > -75.580 && b.pos.lon < -75.560 && b.dx < CRUCE_M) {
                        const f = (st.lat - EXPO[0]) / ((st.lat - b.pos.lat) || 1e-9);
                        st.expoListo = true;
                        anotar(b, "paso_exposiciones", Math.round(st.t + f * (b.pos.t - st.t)), b.dT);
                    }
                }
            }
            st.t = b.pos.t; st.lat = b.pos.lat; st.lon = b.pos.lon;
        });
        if (mem.ev.length > 800) mem.ev = mem.ev.slice(-800);
        guardarMem();
    }

    // ---------------------------------------------------------------- datos (solo con la pestaña abierta)
    async function cargarDespachos() {
        const a = app();
        if (!a || !activo || pidiendoDesp) return;
        pidiendoDesp = true;
        try {
            const desde = new Date(Date.now() - VIENEN_MAX_MIN * 60000).toISOString();
            const { data, error } = await a.client.from(a.cfg.TABLA_REALIZADOS || "despachos_realizados")
                .select("id,reg_id,vehicle_id,interno,itinerario_id,itinerario,estado,cancelled_at,created_at,observaciones")
                .gte("created_at", desde)
                .order("created_at", { ascending: false })
                .limit(400);
            if (error) throw error;
            despachos = (data || []).filter(function (d) { return !cancelado(d); });
            despachosOk = true;
            pintar();
        } catch (e) {
            console.warn("[Nutibara] despachos:", e && e.message);
        } finally {
            pidiendoDesp = false;
        }
        cargarHoy();
        cargarPasos();
    }

    // Los despachos de subida de hoy (de 12 a 12 de la noche): cuántos llegaron a Nutibara (el despacho automático se
    // los pone apenas entran). Una vez por minuto.
    async function cargarHoy() {
        const a = app();
        if (!a || !activo || pidiendoHoy || Date.now() - hoyUltima < HOY_CADA_MS - 2000) return;
        pidiendoHoy = true;
        hoyUltima = Date.now();
        try {
            const { data, error } = await a.client.from(a.cfg.TABLA_REALIZADOS || "despachos_realizados")
                .select("id,itinerario_id,estado,cancelled_at,created_at,observaciones")
                .gte("created_at", new Date(medianocheCo()).toISOString())
                .in("itinerario_id", Object.keys(SUBEN))
                .limit(2000);
            if (error) throw error;
            hoyFilas = (data || []).filter(function (d) { return !cancelado(d); });
            hoyOk = true;
            pintar();
        } catch (e) {
            console.warn("[Nutibara] hoy:", e && e.message);
        } finally {
            pidiendoHoy = false;
        }
    }

    // Lo que anota la base (SQL v25). La primera vez, desde las 12 de la noche (o 3 h antes, si es temprano); después,
    // solo lo nuevo. Si la tabla no existe, no se vuelve a pedir: la pantalla anota lo suyo.
    async function cargarPasos() {
        const a = app();
        if (!a || !activo || pasosNo || pidiendoPasos || Date.now() - pasosUltima < PASOS_CADA_MS - 2000) return;
        pidiendoPasos = true;
        pasosUltima = Date.now();
        try {
            let q = a.client.from("nutibara_pasos").select("id,mid,interno,evento,hora,despacho_en");
            if (pasosMaxId) q = q.gt("id", pasosMaxId);
            else q = q.gte("hora", new Date(Math.min(medianocheCo(), Date.now() - PASARON_H * 3600000)).toISOString());
            const { data, error } = await q.order("id", { ascending: true }).limit(3000);
            if (error) throw error;
            (data || []).forEach(function (r) {
                const id = Number(r.id) || 0;
                if (id && id <= pasosMaxId) return;
                pasosMaxId = Math.max(pasosMaxId, id);
                const t = ms(r.hora);
                if (!t || !EVENTOS[r.evento]) return;
                const interno = bus(r.interno) || bus((a.flota() || {})[String(r.mid)]);
                pasos.push({ mid: String(r.mid), interno: interno || "?", evento: r.evento, t: t, desp: ms(r.despacho_en) });
            });
            const corte = Math.min(medianocheCo(), Date.now() - PASARON_H * 3600000);
            pasos = pasos.filter(function (e) { return e.t >= corte; });
            pasosOk = true;
            pintar();
        } catch (e) {
            const t = String((e && (e.code || "")) + " " + (e && e.message || ""));
            if (/PGRST205|42P01|does not exist|Could not find the table/i.test(t)) { pasosNo = true; pintar(); }
            console.warn("[Nutibara] pasos:", e && e.message);
        } finally {
            pidiendoPasos = false;
        }
    }

    // Los tiempos de los que bajan del aeropuerto: la misma cuenta de la pantalla verde de Nutibara (nutibara/tiempos.js)
    function cargarTiempos() {
        if (T || tiemposPidiendo || tiemposNo) return;
        tiemposPidiendo = true;
        const listo = function () {
            fetch("nutibara/tiempos_nutibara.json", { cache: "no-cache" })
                .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
                .then(function (m) { T = new window.TiemposNutibara.Tiempos(m); pintar(); })
                .catch(function (e) { tiemposNo = true; console.warn("[Nutibara] tiempos:", e && e.message); })
                .finally(function () { tiemposPidiendo = false; });
        };
        if (window.TiemposNutibara) { listo(); return; }
        const s = document.createElement("script");
        s.src = "nutibara/tiempos.js";
        s.onload = listo;
        s.onerror = function () { tiemposNo = true; tiemposPidiendo = false; };
        document.head.appendChild(s);
    }

    // ---------------------------------------------------------------- cada bus: dónde está y con qué va
    function ultimoDespacho() {        // mid -> su despacho más nuevo (de cualquier itinerario)
        const u = {};
        despachos.forEach(function (d) {
            const k = String(d.vehicle_id || "");
            if (!k) return;
            if (!u[k] || ms(d.created_at) > ms(u[k].created_at)) u[k] = d;
        });
        return u;
    }

    function losBuses() {
        const a = app();
        if (!a) return [];
        const ahora = Date.now();
        const flota = a.flota() || {};
        const ult = ultimoDespacho();
        const porBus = {};
        (a.posiciones() || []).forEach(function (p) {
            const mid = String(p.mid || "");
            const lat = Number(p.lat), lon = Number(p.lon);
            if (!mid || p.lat == null || p.lon == null || isNaN(lat) || isNaN(lon)) return;
            const d = ult[mid] || null;
            const interno = bus((d && d.interno) || flota[mid]);
            if (!interno) return;                              // solo los buses de la flota
            const t = ms(p.gps_gmt);
            // el mismo bus con dos GPS (el 757 viejo): vale el más nuevo
            if (porBus[interno] && (porBus[interno].pos.t || 0) >= (t || 0)) return;
            const it = d ? itId(d.itinerario_id, d.itinerario) : null;
            const dT = d ? ms(d.created_at) : null;
            porBus[interno] = {
                mid: mid, interno: interno, pos: { lat: lat, lon: lon, t: t, speed: Number(p.speed || 0) },
                viejo: !t || ahora - t > GPS_VIEJO_MIN * 60000,
                d: d, it: it, dT: dT, nombre: d ? nombreIt(it, d.itinerario) : "",
                auto: !!d && /geocerca\s*=\s*nutibara/i.test(String(d.observaciones || "")),
                sube: !!d && !!SUBEN[it] && !!dT && ahora - dT < SUBIDA_VIGENTE_MIN * 60000,
                baja: !!d && !!BAJAN[it] && !!dT && ahora - dT < VIENEN_MAX_MIN * 60000,
                dn: metros([lat, lon], NUTI), dx: metros([lat, lon], EXPO),
            };
        });
        return Object.keys(porBus).map(function (k) { return porBus[k]; });
    }

    function enNutibara(b) { return b.dn <= EN_NUTI_M; }

    function cuantosEnNutibara() {
        return losBuses().filter(function (b) { return !b.viejo && enNutibara(b); }).length;
    }

    // ---------------------------------------------------------------- los eventos (de la base o de esta pantalla)
    function eventos() {
        return pasosOk ? pasos : mem.ev;
    }

    function ultimoEv(lista, mid, evento, despues) {
        let r = null;
        lista.forEach(function (e) {
            if (e.mid !== mid || e.evento !== evento || (despues && e.t < despues)) return;
            if (!r || e.t > r.t) r = e;
        });
        return r;
    }

    function tiemposBajada(b) {        // con el modelo de la pantalla verde: por dónde va y cuánto le falta
        if (!T) return null;
        const ahora = Date.now();
        const e = T.estimar({ lat: b.pos.lat, lon: b.pos.lon, gpsMs: b.pos.t, ahoraMs: ahora, despachoMs: b.dT });
        if (!e || e.estado === "fuera_ruta" || e.estado === "en_nutibara" || e.minutos == null) return { e: e };
        const s = T.proyectar(b.pos.lat, b.pos.lon)[0];
        const km = s / 1000;
        const hito = (T.hitos || []).filter(function (h) { return h.nombre === "Exposiciones"; })[0];
        let aExpo = null, pasoExpo = false;
        if (hito) {
            if (km >= hito.km - 0.05) pasoExpo = true;
            else {
                const fr = T.franja(b.pos.t || ahora);
                const n = T.minutos(fr, Math.max(0, (T.largoM - s) / 1000))[1];
                const nExpo = T.minutos(fr, Math.max(0, T.largoM / 1000 - hito.km))[1];
                aExpo = Math.max(0, ((b.pos.t || ahora) + Math.max(0, n - nExpo) * 60000 - ahora) / 60000);
            }
        }
        return { e: e, aExpo: aExpo, aNuti: e.minutos, pasoExpo: pasoExpo };
    }

    function armar() {
        const ahora = Date.now();
        const buses = losBuses();
        if (despachosOk) rastrear(buses);
        const ev = eventos();
        const r = { nuti: [], nutiViejos: [], van: [], expoOtros: [], vienen: [] };
        buses.forEach(function (b) {
            if (b.viejo) {
                if (enNutibara(b)) r.nutiViejos.push(b);
                return;
            }
            if (enNutibara(b)) {
                const ll = ultimoEv(ev, b.mid, "llego_nutibara");
                const sal = ultimoEv(ev, b.mid, "salio_nutibara");
                let llego = null, aprox = false;
                if (ll && (!sal || sal.t < ll.t)) llego = ll.t;
                if (llego == null && b.sube && b.dT) { llego = b.dT - (b.auto ? AUTO_SEG * 1000 : 0); aprox = true; }
                if (llego == null && !pasosOk && mem.est[b.mid] && mem.est[b.mid].nutiDesde) llego = mem.est[b.mid].nutiDesde;
                b.llego = llego; b.aprox = aprox;
                r.nuti.push(b);
                return;
            }
            if (b.sube) {
                const paso = ultimoEv(ev, b.mid, "paso_exposiciones", b.dT - 60000);
                const yaPaso = !!paso || (b.pos.lat < EXPO[0] - AL_SUR && b.dx > SE_FUE_EXPO_M);
                if (b.dx <= EN_EXPO_M || (!yaPaso && b.dx <= CORREDOR_M)) {
                    const sal = ultimoEv(ev, b.mid, "salio_nutibara", b.dT - 5 * 60000);
                    b.salio = sal ? sal.t : null;
                    b.enExpo = b.dx <= EN_EXPO_M;
                    b.falta = b.enExpo ? 0 : faltaExpoMin(b.dx);
                    b.progreso = Math.max(0, Math.min(1, 1 - b.dx / NUTI_EXPO_M));
                    if (!yaPaso || b.enExpo) { r.van.push(b); return; }
                }
            }
            if (b.dx <= EN_EXPO_M) { r.expoOtros.push(b); return; }
            if (b.baja) {
                b.va = BAJAN[b.it];
                b.tb = tiemposBajada(b);
                r.vienen.push(b);
            }
        });
        r.nuti.sort(function (x, y) {
            if (x.llego == null && y.llego == null) return Number(x.interno) - Number(y.interno);
            if (x.llego == null) return 1;
            if (y.llego == null) return -1;
            return x.llego - y.llego;
        });
        r.nuti.forEach(function (b, i) { b.orden = i + 1; });
        r.van.sort(function (x, y) { return x.dx - y.dx; });
        r.vienen.sort(function (x, y) { return llegaVienen(x) - llegaVienen(y); });
        // pasaron por Exposiciones (lo más viejo primero) y lo de hoy
        const hoy0 = medianocheCo();
        r.pasaron = ev.filter(function (e) { return e.evento === "paso_exposiciones"; })
            .sort(function (x, y) { return x.t - y.t; });
        r.pasaronHoy = r.pasaron.filter(function (e) { return e.t >= hoy0; }).length;
        const autos = hoyFilas.filter(function (d) { return /geocerca\s*=\s*nutibara/i.test(String(d.observaciones || "")); }).length;
        const llegaronEv = ev.filter(function (e) { return e.evento === "llego_nutibara" && e.t >= hoy0; }).length;
        r.llegaronHoy = hoyOk ? Math.max(autos, pasosOk ? llegaronEv : 0) : null;
        r.ahora = ahora;
        return r;
    }

    function llegaVienen(b) {
        const tb = b.tb;
        if (tb && tb.aExpo != null) return tb.aExpo;
        if (tb && tb.aNuti != null) return tb.aNuti + 100;
        return 1000 + b.dn / 100;
    }

    // ---------------------------------------------------------------- pintar
    function pintar() {
        const badge = document.getElementById("tabNutiBadge");
        if (badge) badge.textContent = String(cuantosEnNutibara());
        if (!activo || !document.getElementById("paneNuti")) return;
        const r = armar();
        pintarProximo(r);
        pintarUltimo(r);
        pintarCuentas(r);
        pintarNota();
        pintarVan(r);
        pintarNuti(r);
        pintarVienen(r);
        pintarPasaron(r);
        pintarPaso(r);
        pintarMapa(r);
        const act = document.getElementById("nxActualizado");
        if (act) act.textContent = "Actualizado " + hora(Date.now());
    }

    function cargando(el) {
        if (el) el.innerHTML = '<div class="nx-vacio">Cargando…</div>';
    }

    function pintarProximo(r) {
        const el = document.getElementById("nxProximo");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        const p = r.van.filter(function (b) { return !b.enExpo; })[0] || null;
        const enExpo = r.van.filter(function (b) { return b.enExpo; });
        if (!p) {
            const primero = r.nuti[0];
            el.innerHTML = '<div class="nx-proximo nx-proximo-nadie"><span class="nx-lbl">Próximo en llegar a Exposiciones</span>' +
                '<span class="nx-nadie">' + (enExpo.length
                    ? "Está en Exposiciones: <b>" + enExpo.map(function (b) { return esc(b.interno); }).join(", ") + "</b>. Nadie más va en camino."
                    : "Nadie va en camino desde Nutibara ahora.") + "</span>" +
                (primero ? '<span class="nx-proximo-sub">En Nutibara ' + (r.nuti.length === 1 ? "espera 1" : "esperan " + r.nuti.length) +
                    ": el que más lleva es el <b>" + esc(primero.interno) + "</b>" +
                    (primero.llego ? " (" + esc(textoMin(minutos(primero.llego))) + ")" : "") + ".</span>"
                    : '<span class="nx-proximo-sub">En Nutibara no hay nadie.</span>') +
                "</div>";
            return;
        }
        const despues = r.van.filter(function (b) { return b !== p && !b.enExpo; }).slice(0, 3)
            .map(function (b) { return "<b>" + esc(b.interno) + "</b> (" + esc(distTxt(b.dx)) + ")"; }).join(" · ");
        el.innerHTML =
            '<div class="nx-proximo">' +
            '<span class="nx-lbl">Próximo en llegar a Exposiciones</span>' +
            '<div class="nx-proximo-fila">' +
            '<span class="nx-bus-grande">' + esc(p.interno) + "</span>" +
            '<span class="nx-proximo-info">' +
            '<span class="nx-proximo-cuando">Llega ' + esc(minTxt(p.falta)) +
            (p.falta >= 1 ? " <small>(" + esc(hora(Date.now() + p.falta * 60000)) + ")</small>" : "") + "</span>" +
            '<span class="nx-proximo-sub">Va a ' + esc(distTxt(p.dx)) + " de Exposiciones" +
            (p.salio ? " · salió de Nutibara a las " + esc(hora(p.salio)) : "") + "</span>" +
            barra(p.progreso) +
            (despues ? '<span class="nx-proximo-sub">Después: ' + despues + "</span>" : "") +
            "</span></div></div>";
    }

    function barra(p) {
        const v = Math.round(Math.max(0, Math.min(1, p || 0)) * 100);
        return '<span class="nx-barra" title="De Nutibara a Exposiciones"><span class="nx-barra-ext">Nutibara</span>' +
            '<span class="nx-barra-riel"><span class="nx-barra-llena" style="width:' + v + '%"></span></span>' +
            '<span class="nx-barra-ext">Exposiciones</span></span>';
    }

    function frecuencia(r) {
        const ahora = r.ahora;
        const desde = pasosOk ? ahora - 60 * 60000 : Math.max(ahora - 60 * 60000, mem.desde || ahora);
        const enHora = r.pasaron.filter(function (e) { return e.t >= desde; });
        const cada = enHora.length >= 2 ? Math.round((enHora[enHora.length - 1].t - enHora[0].t) / (enHora.length - 1) / 60000) : null;
        return { n: enHora.length, cada: cada, desde: desde, completa: pasosOk || desde <= ahora - 60 * 60000 + 1000 };
    }

    function pintarUltimo(r) {
        const el = document.getElementById("nxUltimo");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        const u = r.pasaron.length ? r.pasaron[r.pasaron.length - 1] : null;
        const f = frecuencia(r);
        const cuando = f.completa ? "En la última hora" : "Desde las " + hora(f.desde) + " (cuando se abrió esta pantalla)";
        const frase = cuando + " " + (f.n === 0 ? "no ha pasado ninguno" : f.n === 1 ? "pasó 1" : "pasaron " + f.n) +
            (f.cada != null ? ": <b>uno cada " + f.cada + " min</b>" : "") + ".";
        const normal = '<span class="nx-ultimo-normal">Lo normal: uno cada ~' + NORMAL_CADA_MIN + " min.</span>";
        if (!u) {
            el.innerHTML = '<div class="nx-ultimo nx-ultimo-vacio"><span class="nx-lbl">Último que pasó por Exposiciones</span>' +
                "<span>" + (pasosOk ? "Hoy no ha pasado ninguno todavía." : "Esta pantalla no ha visto pasar ninguno desde las " +
                    esc(hora(mem.desde)) + ".") + "</span>" +
                '<span class="nx-ultimo-frec">' + frase + "</span>" + normal + "</div>";
            return;
        }
        const ant = r.pasaron.length > 1 ? r.pasaron[r.pasaron.length - 2] : null;
        el.innerHTML =
            '<div class="nx-ultimo">' +
            '<span class="nx-lbl">Último que pasó por Exposiciones</span>' +
            '<div class="nx-ultimo-fila"><span class="nx-bus-grande">' + esc(u.interno) + "</span>" +
            '<span class="nx-ultimo-info"><span class="nx-ultimo-que">A las <b>' + esc(hora(u.t)) + "</b> · hace " +
            esc(textoMin(minutos(u.t))) + "</span>" +
            (ant ? '<span class="nx-ultimo-antes">El anterior, el <b>' + esc(ant.interno) + "</b>, " +
                esc(textoMin(Math.round((u.t - ant.t) / 60000))) + " antes</span>" : "") +
            "</span></div>" +
            '<span class="nx-ultimo-frec">' + frase + "</span>" + normal +
            "</div>";
    }

    function pintarCuentas(r) {
        const el = document.getElementById("nxCuentas");
        if (!el) return;
        const ok = despachosOk;
        const enExpo = r.van.filter(function (b) { return b.enExpo; }).length + r.expoOtros.length;
        const van = r.van.filter(function (b) { return !b.enExpo; }).length;
        el.innerHTML =
            '<span class="nx-cuenta"><b>' + r.nuti.length + "</b> en Nutibara</span>" +
            '<span class="nx-cuenta"><b>' + (ok ? van : "…") + "</b> van hacia Exposiciones</span>" +
            '<span class="nx-cuenta"><b>' + enExpo + "</b> en Exposiciones</span>" +
            '<span class="nx-cuenta"><b>' + (ok ? r.vienen.length : "…") + "</b> vienen bajando</span>" +
            '<span class="nx-cuenta" title="Desde las 12 de la noche"><b>' + (r.llegaronHoy == null ? "…" : r.llegaronHoy) +
            "</b> llegaron hoy a Nutibara</span>" +
            (pasosOk ? '<span class="nx-cuenta" title="Desde las 12 de la noche"><b>' + r.pasaronHoy + "</b> pasaron hoy por Exposiciones</span>" : "");
    }

    function pintarNota() {
        const el = document.getElementById("nxNota");
        if (!el) return;
        if (pasosNo) {
            el.hidden = false;
            el.textContent = "Las horas de salida de Nutibara y de paso por Exposiciones se cuentan desde que se abrió esta pantalla (" +
                hora(mem.desde) + "). Si se cierra, se empieza de nuevo.";
        } else {
            el.hidden = true;
        }
    }

    function pintarVan(r) {
        const el = document.getElementById("nxVan");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        let h = "";
        if (!r.van.length) {
            h = '<div class="nx-vacio">Nadie va de Nutibara hacia Exposiciones ahora.</div>';
        } else {
            h = '<div class="nx-tabla-box"><table class="nx-tabla"><thead><tr><th>Bus</th><th>Salió de Nutibara</th>' +
                "<th>Por dónde va</th><th>Llega</th></tr></thead><tbody>";
            r.van.forEach(function (b) {
                const otro = b.it !== "4502" ? '<span class="nx-it">' + esc(b.nombre) + "</span>" : "";
                h += '<tr data-bus="' + esc(b.interno) + '"' + (b.enExpo ? ' class="nx-fila-expo"' : "") + ">" +
                    '<td class="nx-bus">' + esc(b.interno) + otro + "</td>" +
                    "<td>" + (b.salio ? esc(hora(b.salio)) + ' <small class="nx-hace">hace ' + esc(textoMin(minutos(b.salio))) + "</small>" : "—") + "</td>" +
                    '<td class="nx-donde">' + (b.enExpo ? '<span class="nx-chip nx-chip-expo">En Exposiciones</span>'
                        : barra(b.progreso) + '<small class="nx-falta">a ' + esc(distTxt(b.dx)) + "</small>") + "</td>" +
                    '<td class="nx-llega">' + (b.enExpo ? "ya está" : esc(minTxt(b.falta)) +
                        (b.falta >= 1 ? ' <small class="nx-hace">' + esc(hora(Date.now() + b.falta * 60000)) + "</small>" : "")) + "</td>" +
                    "</tr>";
            });
            h += "</tbody></table></div>";
        }
        if (r.expoOtros.length) {
            h += '<div class="nx-expo-otros">También en Exposiciones: ' + r.expoOtros.map(function (b) {
                return "<b>" + esc(b.interno) + "</b>" + (b.d ? " (" + esc(b.nombre) + ")" : "");
            }).join(" · ") + "</div>";
        }
        el.innerHTML = h;
    }

    function pintarNuti(r) {
        const el = document.getElementById("nxNuti");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        let h = "";
        if (!r.nuti.length) {
            h = '<div class="nx-vacio">No hay buses en Nutibara.</div>';
        } else {
            h = '<div class="nx-tabla-box"><table class="nx-tabla nx-tabla-nuti"><thead><tr><th>Orden</th><th>Bus</th><th>Llegó</th>' +
                "<th>Espera</th><th>Despacho</th></tr></thead><tbody>";
            r.nuti.forEach(function (b) {
                const desp = b.sube && b.dT
                    ? '<span class="nx-chip nx-chip-ok">Despachado ' + esc(hora(b.dT)) + "</span>" +
                      (b.it !== "4502" ? '<span class="nx-it">' + esc(b.nombre) + "</span>" : "")
                    : '<span class="nx-chip nx-chip-sin">Sin despacho todavía</span>';
                h += '<tr data-bus="' + esc(b.interno) + '">' +
                    '<td class="nx-orden">' + b.orden + ".º</td>" +
                    '<td class="nx-bus">' + esc(b.interno) + "</td>" +
                    "<td>" + (b.llego ? (b.aprox ? "≈ " : "") + esc(hora(b.llego)) : "—") + "</td>" +
                    "<td>" + (b.llego ? esc(textoMin(minutos(b.llego))) : "—") + "</td>" +
                    "<td>" + desp + "</td></tr>";
            });
            h += "</tbody></table></div>" +
                '<div class="nx-pie">Salen hacia Exposiciones con <b>' + esc(nombreIt("4502")) + "</b>.</div>";
        }
        if (r.nutiViejos.length) {
            h += '<div class="nx-expo-otros">En Nutibara, pero con el GPS viejo: ' + r.nutiViejos.map(function (b) {
                return "<b>" + esc(b.interno) + "</b> (hace " + esc(textoMin(minutos(b.pos.t))) + ")";
            }).join(" · ") + "</div>";
        }
        el.innerHTML = h;
    }

    function vaPorTxt(b) {
        const tb = b.tb;
        if (!tb || !tb.e) return "a " + distTxt(b.va === "expo" ? b.dx : b.dn) + " de " + (b.va === "expo" ? "Exposiciones" : "Nutibara") + " (en línea recta)";
        const e = tb.e;
        if (e.estado === "fuera_ruta") return "Fuera de la ruta";
        if (e.estado === "aeropuerto") return "Saliendo del aeropuerto";
        if (e.estado === "sin_senal") return "Sin señal";
        if (tb.pasoExpo) return b.va === "expo" ? "Ya pasó Exposiciones" : "Ya pasó Exposiciones · sigue a Nutibara";
        return (e.paso_por ? "Pasó " + e.paso_por : "Salió") + (e.proximo_hito ? " · sigue " + e.proximo_hito : "");
    }

    function pintarVienen(r) {
        const el = document.getElementById("nxVienen");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        if (!r.vienen.length) { el.innerHTML = '<div class="nx-vacio">Nadie viene bajando del aeropuerto ahora.</div>'; return; }
        let h = '<div class="nx-tabla-box"><table class="nx-tabla nx-tabla-vienen"><thead><tr><th>Bus</th><th>Va a</th><th>Por dónde va</th>' +
            "<th>Llega a Exposiciones</th><th>Llega a Nutibara</th></tr></thead><tbody>";
        r.vienen.forEach(function (b) {
            const tb = b.tb;
            const e = tb && tb.e;
            const lejos = e && e.va_a_nutibara && (e.va_a_nutibara.nivel === "a_veces" || e.va_a_nutibara.nivel === "casi_nunca");
            const aExpo = tb ? (tb.pasoExpo ? "ya pasó" : tb.aExpo != null ? minTxt(tb.aExpo) : "—") : "—";
            const aNuti = b.va === "expo" ? "no sigue" : tb && tb.aNuti != null ? minTxt(tb.aNuti) : "—";
            h += '<tr data-bus="' + esc(b.interno) + '">' +
                '<td class="nx-bus">' + esc(b.interno) + "</td>" +
                "<td>" + (b.va === "expo" ? "Exposiciones" : "Nutibara") + '<span class="nx-it">' + esc(b.nombre) + "</span></td>" +
                '<td class="nx-donde">' + esc(vaPorTxt(b)) +
                (e && e.progreso != null ? '<span class="nx-riel-mini"><span style="width:' + Math.round(e.progreso * 100) + '%"></span></span>' : "") +
                (lejos ? '<small class="nx-ojo">Puede quedarse en San Diego</small>' : "") +
                (b.viejo ? '<small class="nx-ojo">GPS de hace ' + esc(textoMin(minutos(b.pos.t))) + "</small>" : "") +
                "</td>" +
                '<td class="nx-llega">' + esc(aExpo) + "</td>" +
                '<td class="nx-llega">' + esc(aNuti) + "</td></tr>";
        });
        h += "</tbody></table></div>";
        el.innerHTML = h;
    }

    function pintarPasaron(r) {
        const el = document.getElementById("nxPasaron");
        if (!el) return;
        if (!despachosOk) { cargando(el); return; }
        const desde = Date.now() - PASARON_H * 3600000;
        const lista = r.pasaron.filter(function (e) { return e.t >= desde; });
        if (!lista.length) {
            el.innerHTML = '<div class="nx-vacio">' + (pasosOk ? "No ha pasado ninguno en las últimas " + PASARON_H + " horas."
                : "Esta pantalla no ha visto pasar ninguno desde las " + esc(hora(mem.desde)) + ".") + "</div>";
            return;
        }
        const ev = eventos();
        let h = '<div class="nx-tabla-box"><table class="nx-tabla nx-tabla-pasaron"><thead><tr><th>Hora</th><th>Bus</th>' +
            "<th>Después del anterior</th><th>De Nutibara a Exposiciones</th></tr></thead><tbody>";
        for (let i = lista.length - 1; i >= 0; i--) {
            const e = lista[i];
            const j = r.pasaron.indexOf(e);
            const ant = j > 0 ? r.pasaron[j - 1] : null;
            const sal = ultimoEv(ev, e.mid, "salio_nutibara", (e.desp || e.t - 120 * 60000) - 5 * 60000);
            const viaje = sal && sal.t <= e.t ? Math.round((e.t - sal.t) / 60000) : null;
            h += '<tr data-bus="' + esc(e.interno) + '"><td>' + esc(hora(e.t)) + '</td><td class="nx-bus">' + esc(e.interno) + "</td>" +
                "<td>" + (ant ? esc(textoMin(Math.round((e.t - ant.t) / 60000))) : "—") + "</td>" +
                "<td>" + (viaje != null ? esc(textoMin(viaje)) : "—") + "</td></tr>";
        }
        h += "</tbody></table></div>";
        el.innerHTML = h;
    }

    function pintarPaso(r) {
        const el = document.getElementById("nxPaso");
        const cuando = document.getElementById("nxPasoCuando");
        const boton = document.getElementById("nxPasoMas");
        if (!el) return;
        if (cuando) cuando.textContent = pasoTodo ? "(últimas " + PASARON_H + " horas)" : "(última hora)";
        if (boton) boton.textContent = pasoTodo ? "Ver solo la última hora" : "Ver las " + PASARON_H + " horas";
        if (!despachosOk) { cargando(el); return; }
        const desde = Date.now() - (pasoTodo ? PASARON_H * 60 : PASO_MIN) * 60000;
        const ev = eventos();
        const lista = ev.filter(function (e) { return e.t >= desde; }).slice().sort(function (x, y) { return y.t - x.t; });
        if (!lista.length) {
            el.innerHTML = '<div class="nx-vacio">' + (pasosOk ? "Nada en este rato." : "Nada desde las " + esc(hora(mem.desde)) + ".") + "</div>";
            return;
        }
        el.innerHTML = lista.slice(0, 80).map(function (e) {
            const E = EVENTOS[e.evento];
            let extra = "";
            if (e.evento === "salio_nutibara") {
                const ll = ultimoEv(ev.filter(function (x) { return x.t <= e.t; }), e.mid, "llego_nutibara");
                if (ll && e.t - ll.t < 4 * 3600000) extra = "esperó " + textoMin(Math.round((e.t - ll.t) / 60000));
            } else if (e.evento === "paso_exposiciones") {
                const sal = ultimoEv(ev.filter(function (x) { return x.t <= e.t; }), e.mid, "salio_nutibara");
                if (sal && e.t - sal.t < 90 * 60000) extra = textoMin(Math.round((e.t - sal.t) / 60000)) + " desde Nutibara";
            }
            return '<div class="nx-ev nx-ev-' + E.cls + '"><span class="nx-ev-hora">' + esc(hora(e.t)) + "</span>" +
                '<span class="nx-ev-bus">' + esc(e.interno) + "</span>" +
                '<span class="nx-ev-que">' + esc(E.txt) + (extra ? ' <small>· ' + esc(extra) + "</small>" : "") + "</span></div>";
        }).join("");
    }

    // ---------------------------------------------------------------- mapa: cada bus en su punto exacto del GPS
    function crearMapa() {
        const el = document.getElementById("nxMapa");
        if (!el || typeof L === "undefined" || mapa) return;
        mapa = L.map(el, { zoomControl: true, attributionControl: false }).setView([6.2462, -75.5697], 15);
        encuadrar();
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(mapa);
        L.polygon(GEOCERCA_NUTI, { color: "#059669", weight: 2, fillOpacity: 0.15 }).addTo(mapa)
            .bindTooltip("Nutibara (aquí les ponen el despacho)", { direction: "top" });
        L.circle(NUTI, { radius: EN_NUTI_M, color: "#059669", weight: 1, dashArray: "4 6", fill: false }).addTo(mapa);
        L.circle(EXPO, { radius: EN_EXPO_M, color: "#d97706", weight: 2, fillOpacity: 0.1 }).addTo(mapa)
            .bindTooltip("Exposiciones", { direction: "top" });
        capaBuses = L.layerGroup().addTo(mapa);
    }

    // que se vean completos Nutibara y Exposiciones (la primera vez; después, el despachador mueve el mapa a su gusto)
    function encuadrar() {
        if (!mapa) return;
        mapa.fitBounds(L.latLngBounds(GEOCERCA_NUTI.concat([EXPO])).pad(0.18));
    }

    function pintarMapa(r) {
        if (!mapa || !capaBuses) return;
        capaBuses.clearLayers();
        function punto(b, color, etiqueta, gris) {
            L.circleMarker([b.pos.lat, b.pos.lon], { radius: 7, color: "#fff", weight: 2, fillOpacity: 1, fillColor: color })
                .addTo(capaBuses)
                .bindTooltip(etiqueta, { permanent: true, direction: "right", offset: [8, 0], className: "nx-tip" + (gris ? " nx-tip-gris" : "") });
        }
        r.nuti.forEach(function (b) { punto(b, "#059669", b.orden + ".º " + b.interno); });
        r.van.forEach(function (b) { punto(b, b.enExpo ? "#2563eb" : "#d97706", b.interno); });
        r.expoOtros.forEach(function (b) { punto(b, "#2563eb", b.interno); });
        r.vienen.forEach(function (b) {
            if (Math.min(b.dn, b.dx) > MAPA_VIENEN_M) return;
            punto(b, "#98a2b3", b.interno + " (viene)", true);
        });
    }

    // ---------------------------------------------------------------- lo que llama main.js
    function mostrar() {
        const primera = !activo;
        activo = true;
        if (primera) cargarMem();
        crearMapa();
        if (mapa) setTimeout(function () { mapa.invalidateSize(); if (primera) encuadrar(); }, 60);
        cargarTiempos();
        pintar();
        cargarDespachos();
        if (!timer) {
            timer = setInterval(function () {
                const a = app();
                // solo con la pestaña a la vista (en las otras, el número de la pestaña lo pone posicionesCambiaron)
                if (!navigator.onLine || document.visibilityState !== "visible" || !a || a.pestana() !== "nuti") return;
                cargarDespachos();
                pintar();
            }, ACTIVO_CADA_MS);
        }
    }

    function posicionesCambiaron() {
        const a = app();
        if (activo && a && a.pestana() === "nuti") pintar();
        else {
            const badge = document.getElementById("tabNutiBadge");
            if (badge) badge.textContent = String(cuantosEnNutibara());
        }
    }

    document.addEventListener("click", function (ev) {
        if (ev.target.closest && ev.target.closest("#nxPasoMas")) { pasoTodo = !pasoTodo; pintar(); }
    });

    window.NutibaraExpo = { mostrar: mostrar, posicionesCambiaron: posicionesCambiaron };
})();
