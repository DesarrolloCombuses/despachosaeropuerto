/* global L, supabase */
(function () {
    "use strict";

    // Operaciones contra Sonar que no se pueden cortar a la mitad (ver
    // recargarCuandoSeaSeguro). Va aquí arriba porque el SW la consulta.
    let operacionesEnCurso = 0;

    // ============== Service Worker (PWA) ==============
    if ("serviceWorker" in navigator) {
        window.addEventListener("load", function () {
            // updateViaCache:"none" evita que el navegador use su caché HTTP normal
            // (GitHub Pages sirve sw.js con Cache-Control: max-age=600) para decidir
            // si hay un service worker nuevo -- sin esto, una actualización recién
            // publicada puede tardar hasta 10 min en siquiera notarse.
            navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
                .then(function (reg) {
                    console.log("[PWA] Service Worker registrado", reg.scope);

                    // Cuando se instala un SW nuevo, mostramos un banner
                    // informando al usuario. Si no actúa en 10 s, lo aplicamos solo.
                    function activarSiInstalado(worker) {
                        if (!worker) return;
                        if (worker.state === "installed" && navigator.serviceWorker.controller) {
                            mostrarBannerActualizar(worker);
                        }
                    }
                    // Caso 1: ya hay un worker en "waiting" al cargar
                    activarSiInstalado(reg.waiting);
                    // Caso 2: detectamos una actualización mientras la app está abierta
                    reg.addEventListener("updatefound", function () {
                        const nuevo = reg.installing;
                        if (!nuevo) return;
                        nuevo.addEventListener("statechange", function () {
                            activarSiInstalado(nuevo);
                        });
                    });
                    // Revisar actualizaciones cuando la pestaña vuelve a primer plano
                    document.addEventListener("visibilitychange", function () {
                        if (document.visibilityState === "visible") {
                            reg.update().catch(function () { /* sin red, ignorar */ });
                        }
                    });
                    // Y cada 3 minutos: la pantalla del despachador se queda
                    // abierta y visible todo el día, sin recargar ni cambiar de
                    // pestaña, así que nunca se enteraba de una versión nueva.
                    setInterval(function () {
                        reg.update().catch(function () { /* sin red, ignorar */ });
                    }, 3 * 60 * 1000);
                })
                .catch(function (err) { console.warn("[PWA] SW falló:", err); });
            // Cuando el SW activo cambia (auto-update), recargamos una vez
            navigator.serviceWorker.addEventListener("controllerchange", function () {
                if (window._actualizandoSW) return;
                window._actualizandoSW = true;
                recargarCuandoSeaSeguro();
            });
        });
    }

    // La recarga por versión nueva es obligatoria, pero no en mitad de un
    // despacho: si Sonar ya aceptó la orden y la página se recarga antes de
    // guardarla en despachos_realizados, el despacho queda sin registro. Con una
    // ventana abierta (asignar, despacho manual, confirmación) o una operación
    // en curso, se espera y se vuelve a intentar.
    function recargarCuandoSeaSeguro() {
        const ventanaAbierta = document.querySelector(".modal-backdrop:not([hidden])");
        if (ventanaAbierta || operacionesEnCurso > 0) {
            setTimeout(recargarCuandoSeaSeguro, 2000);
            return;
        }
        window.location.reload();
    }

    function mostrarBannerActualizar(worker) {
        if (document.getElementById("updateBanner")) return; // ya hay uno
        const banner = document.createElement("div");
        banner.id = "updateBanner";
        banner.className = "update-banner";
        banner.innerHTML = `
            <span id="updateMsg">Nueva versión disponible · se actualizará en <b id="updateCount">10</b>s</span>
            <button type="button" class="btn-update">Actualizar ahora</button>
        `;
        document.body.appendChild(banner);

        let restante = 10;
        const countEl = banner.querySelector("#updateCount");
        const tick = setInterval(function () {
            restante -= 1;
            if (countEl) countEl.textContent = String(Math.max(0, restante));
            if (restante <= 0) {
                clearInterval(tick);
                aplicar();
            }
        }, 1000);

        function aplicar() {
            clearInterval(tick);
            const msg = document.getElementById("updateMsg");
            if (msg) msg.textContent = "Actualizando...";
            const btn = banner.querySelector(".btn-update");
            if (btn) btn.disabled = true;
            try { worker.postMessage("SKIP_WAITING"); } catch (_) { /* noop */ }
        }

        banner.querySelector("button").addEventListener("click", aplicar);
    }

    const cfg = window.APP_CONFIG;

    // Quitar el splash y pintar la versión en cuanto el DOM esté listo.
    // Con scripts deferred esto se ejecuta justo antes de DOMContentLoaded.
    function listoUiInicial() {
        const v = document.getElementById("appVersion");
        if (v && cfg && cfg.APP_VERSION) v.textContent = cfg.APP_VERSION;
        document.body.classList.add("app-ready");
        const splash = document.getElementById("appSplash");
        if (splash) setTimeout(function () { splash.remove(); }, 250);
    }
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", listoUiInicial, { once: true });
    } else {
        listoUiInicial();
    }
    if (!cfg || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
        document.getElementById("tablaBox").innerHTML =
            '<div class="loading">Falta configuración en config.js</div>';
        return;
    }

    // v1.30.0: gestores.html es la versión de los GESTORES. Entran con la cédula, como en la app del Personal, y SIN
    // sesión: ven lo mismo que el despachador pero no despachan, no cancelan ni ocultan (sin sesión la base tampoco
    // los deja). En Realizados solo salen las salidas del aeropuerto, para colocar los pasajeros de cada vuelo.
    const GESTOR = window.MODO_GESTOR === true;
    const LS_GESTOR = "aero_gestor_yo";
    let gestorYo = null; // { dni, nombre, cargo }

    // v1.33.0: con la señal del aeropuerto un pedido se puede quedar colgado minutos ("Cargando...", "Guardando...").
    // En la versión de los gestores ninguno espera más de 20 s: se corta y se vuelve a intentar después.
    function fetchConLimite(url, opciones) {
        opciones = opciones || {};
        if (opciones.signal || typeof AbortController === "undefined") return window.fetch(url, opciones);
        const ctrl = new AbortController();
        const t = setTimeout(function () { ctrl.abort(); }, 20000);
        return window.fetch(url, Object.assign({}, opciones, { signal: ctrl.signal }))
            .finally(function () { clearTimeout(t); });
    }

    const client = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        global: GESTOR ? { fetch: fetchConLimite } : {},
        auth: GESTOR
            // nunca toma la sesión de un despachador que haya entrado en este mismo navegador
            ? { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "aero-gestores-sin-sesion" }
            : {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: false,
            },
    });

    let currentUser = null;
    let appStarted = false;

    // Estado global
    let rows = [];
    let ocultos = new Set(); // ids (vehicle_id+llegada_aeropuerto) ocultados a mano de la lista de espera
    let posiciones = []; // flota completa en vivo (sonar_posiciones)
    let selectedItin = null; // null = todos
    let mapaBusqueda = ""; // filtro de texto del mapa (interno/placa/mid)
    let mapaFiltroEstado = "todos"; // "todos" | "andando" | "detenido"
    let mapaFiltroZona = null; // null | "patio_azul" | "subiendo" | "bajando" | "punto:Almacentro"... -- click en un mini-stat
    let map = null;
    let markersLayer = null;
    let markersByVehicleId = {}; // buses en fila
    let markersFlotaByMid = {}; // resto de la flota
    let turnoStopEls = {}; // línea de turno: vehicle_id -> elemento DOM
    let realtimeChannel = null;
    let reconnectTimer = null;
    let reconnectDelay = 2000; // ms, sube con backoff hasta 30s
    let activeTab = "mapa";
    let despachos = [];
    let despachosFiltroActivos = true;
    let despachosLoading = false;
    let vehiculos = [];
    let vehiculosLoading = null;
    let conductores = [];
    let conductoresLoading = null;
    let realizados = [];
    let realizadosFiltroActivos = !GESTOR;
    let realizadosChannel = null;
    let realizadosPage = 1;
    let realizadosSearch = "";
    const REALIZADOS_PAGE_SIZE = 25;
    let vuelos = [];
    let vuelosLoading = false;
    // v1.29.0: lo que anotan los gestores en la app del Personal ("fecha|VUELO" -> [{interno, pasajeros, anotado_en}]).
    // vuelosPasajerosOk: null = todavía no se sabe; false = la base no lo trae (la SQL v22.2 no está o falló).
    let vuelosPasajeros = {};
    let vuelosPasajerosOk = null;
    let resumenDirecciones = []; // en vivo, desde resumen_direcciones_actual
    let direccionVehiculos = []; // en vivo, desde direccion_vehiculo_actual (una fila por bus)
    let puntosAhora = []; // en vivo, desde puntos_ahora: la cuenta del programa por punto (vienen / están)
    let puntosIntentado = false; // ya se pidió puntos_ahora una vez (antes, los contadores no muestran el respaldo)
    let internosFlota = {}; // mid -> interno de los 51 buses (enturne_flota), para el filtro del mapa
    let sumasDirecciones = null; // { subiendo, bajando } de resumen_direcciones_actual: respaldo de los contadores
    let turnos = []; // programación de HOY, desde programacion_turnos
    let turnosLoading = false;
    const CANCEL_WINDOW_MS = 60 * 60 * 1000; // 1 hora

    // ============== Sacar y añadir buses a la lista, con el motivo (v1.36.0, 14-dic-2026) ==============
    // "Sacar" reemplaza a "Ocultar": antes el bus solo se escondía en ESTA pantalla y el portal del conductor, Control
    // y el programa lo seguían viendo. Ahora se saca de la lista de verdad (SQL v23: fila_sacar): sale para todos, el
    // programa no lo puede volver a meter por esa misma llegada (si se va y vuelve, entra solo, de último) y
    // "Deshacer" lo devuelve a su puesto en menos de un minuto.
    // "Añadir" mete un bus que no está (fila_anadir; el vigilante de la tarjeta lo pasa a la lista en menos de un
    // minuto) o cambia de puesto a uno que ya está: de primero en su grupo (prelación), después de otro bus o a la
    // hora en que llegó. Siempre con el motivo escrito: el conductor lo ve en su portal.
    // Si la base no tiene la v23, los botones no salen y todo queda como antes.
    const CAMBIOS_PUNTO = "Aeropuerto";
    const SUBIDAS_AEROPUERTO = [
        { id: "4505", nombre: "Almacentro-Tunel-Aeropuerto" },
        { id: "4504", nombre: "ccsandiego-tunel-aeropuerto" },
        { id: "4502", nombre: "Nutibara-exposiciones-tunel-aeropuerto" },
        { id: "4500", nombre: "Terminalnorte-autopista-aeropuerto" },
        { id: "3395", nombre: "San Diego-Aeropuerto-Variante Palmas" },
        { id: "3387", nombre: "Nutibara-Aeropuerto-Autopista" },
        { id: "3394", nombre: "Nutibara-Aeropuerto-Variante Palmas" },
    ];
    const MOTIVOS_SACAR = [
        ["dano", "Daño mecánico"],
        ["fuera_de_servicio", "Sale de servicio / fin de turno"],
        ["cambio_conductor", "Cambio de conductor"],
        ["despachado_radio", "Ya salió (despachado por radio)"],
        ["no_esta", "No está en el aeropuerto"],
        ["otro", "Otro motivo"],
    ];
    const MOTIVOS_ANADIR = [
        ["prelacion", "Prelación"],
        ["gps_danado", "GPS dañado"],
        ["no_lo_metio", "El sistema no lo metió"],
        ["sacado_por_error", "Lo sacaron por error"],
        ["otro", "Otro motivo"],
    ];
    let cambios = [];          // fila_cambios: lo que se sacó y se añadió en las últimas 18 horas
    let cambiosOk = null;      // null: todavía no se sabe; false: la base no tiene la v23 (no salen los botones)
    let cambiosTimer = null;
    let cambiosUltima = 0;

    // v1.37.0 (prueba): la pestaña del centro comercial (js/centro-comercial.js) usa esto. Sin ese archivo no pasa nada.
    window.AeroApp = {
        client: client,
        cfg: cfg,
        posiciones: function () { return posiciones; },
        pestana: function () { return activeTab; },
        toast: function (kind, msg) { showToast(kind, msg); },
        gestor: function () { return GESTOR; },
        flota: function () { return internosFlota; },   // v1.37.0: mid -> interno de los 51 buses (Añadir del CC)
        // v1.37.0: la pestaña Centro comercial despacha con la misma ventana de "Asignar" (4504 / 4505)
        despachar: function (row, opciones) { openAssignModal(row, opciones); },
        // v1.39.0: el WhatsApp del conductor (celulares del comprobante del biométrico)
        cedulaDeDrId: function (drId) { return cedulaDeDrId(drId); },
        celularesDe: function (cedulas) { return celularesDe(cedulas); },
        enlaceWhatsapp: function (cel) { return enlaceWhatsapp(cel); },
        iconoWhatsapp: function () { return ICONO_WA; },
        asegurarConductores: function () { return conductores.length || GESTOR ? Promise.resolve() : cargarConductores(); },
        // v1.40.0: "Despacho manual de subida" de las pestañas Centro comercial / Almacentro (sus itinerarios de subida)
        despachoManual: async function (op) {
            if (GESTOR) return;
            const tareas = [];
            if (!vehiculos.length) tareas.push(cargarVehiculos());
            if (!conductores.length) tareas.push(cargarConductores());
            if (tareas.length) await Promise.all(tareas);
            abrirManualModal(op);
        },
        // v1.39.0: la base del conductor según el correo de la hoja de Sonar (si no está en la programación del día)
        baseDeDrId: function (drId) {
            const c = drId ? conductorPorDrId(drId) : null;
            return c ? baseDelConductor(c) : "";   // v1.41.1
        },
    };

    function textoMotivo(lista, codigo) {
        const m = lista.find(function (x) { return x[0] === codigo; });
        return m ? m[1] : (codigo === "movido" ? "Cambio de puesto" : String(codigo || ""));
    }

    function nombreSubida(id) {
        const s = SUBIDAS_AEROPUERTO.find(function (x) { return x.id === String(id || ""); });
        return s ? s.nombre : String(id || "");
    }

    function idSubida(row) {
        if (!row) return "";
        const id = String(row.itinerario_id || "").trim();
        if (SUBIDAS_AEROPUERTO.some(function (x) { return x.id === id; })) return id;
        const nombre = String(row.itinerario || "").trim().toLowerCase();
        const s = SUBIDAS_AEROPUERTO.find(function (x) { return x.nombre.toLowerCase() === nombre; });
        return s ? s.id : "";
    }

    function internoLimpio(v) {
        return String(v == null ? "" : v).trim().replace(/^0+/, "");
    }

    function rowDelBus(interno) {
        const k = internoLimpio(interno);
        return rows.find(function (r) { return internoLimpio(r.interno) === k; }) || null;
    }

    // El añadido a mano que sigue en la lista, para la etiqueta "a mano · Prelación" de la tabla.
    function anadidoVivo(interno) {
        const k = internoLimpio(interno);
        return cambios.find(function (c) {
            return c.tipo === "anadido" && internoLimpio(c.interno) === k && (c.estado === "en_fila" || c.estado === "pedido");
        }) || null;
    }

    function etiquetaAMano(r) {
        if (!r || r.llegada_tipo !== "a_mano") return "";
        const c = anadidoVivo(r.interno);
        const motivo = c ? textoMotivo(MOTIVOS_ANADIR, c.motivo) : "";
        const titulo = c ? motivo + (c.nota ? ": " + c.nota : "") : "Añadido a mano";
        return `<span class="tag-mano" title="${escapeHtml(titulo)}">a mano${motivo ? " · " + escapeHtml(motivo) : ""}</span>`;
    }

    function botonSacar(r) {
        if (GESTOR || !cambiosOk) return "";
        return `<button type="button" class="btn-icon-hide btn-sacar" data-action="sacar"
                    data-interno="${escapeHtml(r.interno || "")}"
                    title="Sacar de la lista" aria-label="Sacar el bus ${escapeHtml(r.interno || "")} de la lista">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/>
                        <path d="M8 12h8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
                    </svg>
                </button>`;
    }

    async function cargarCambios() {
        if (GESTOR || !navigator.onLine) return;
        cambiosUltima = Date.now();
        try {
            const { data, error } = await client.rpc("fila_cambios", { p_punto: CAMBIOS_PUNTO, p_horas: 18 });
            if (error) throw error;
            cambios = data || [];
            cambiosOk = true;
            renderChipsAndTable();      // los botones de sacar y las etiquetas "a mano · motivo"
        } catch (err) {
            const t = String((err && (err.code || "")) + " " + (err && err.message || ""));
            if (/PGRST202|42883|does not exist|Could not find the function/i.test(t)) {
                cambiosOk = false;                          // la base no tiene la v23: todo como antes
            } else {
                console.warn("No se pudieron leer los cambios de la lista:", err);   // se queda con lo último que leyó
            }
        }
        const barra = document.getElementById("cambiosBarra");
        if (barra) barra.hidden = !cambiosOk;
        renderCambios();
    }

    // Después de cada cambio de la lista (en vivo), pero no más de una vez cada 8 s.
    function programarCargarCambios() {
        if (GESTOR || cambiosTimer) return;
        const espera = Math.max(1500, 8000 - (Date.now() - cambiosUltima));
        cambiosTimer = setTimeout(function () { cambiosTimer = null; cargarCambios(); }, espera);
    }

    function renderCambios() {
        const lista = document.getElementById("cambiosLista");
        if (!lista || !cambiosOk) return;
        const cuenta = document.getElementById("cambiosCuenta");
        // el cambio de puesto sale una vez (en su "añadido"), no también como sacado
        if (cuenta) cuenta.textContent = String(cambios.filter(function (c) { return !(c.tipo === "sacado" && c.movido); }).length);
        if (!cambios.length) {
            lista.innerHTML = '<div class="cambios-vacio">Hoy nadie ha sacado ni añadido buses a mano.</div>';
            return;
        }
        lista.innerHTML = cambios.map(function (c) {
            const sacado = c.tipo === "sacado";
            const que = sacado
                ? (c.movido ? "Cambió de puesto al " : "Sacó al ")
                : (c.movido ? "Puso en otro puesto al " : "Añadió al ");
            const motivo = sacado ? textoMotivo(MOTIVOS_SACAR, c.motivo) : textoMotivo(MOTIVOS_ANADIR, c.motivo);
            let estado = "", clase = "", deshacer = false;
            if (sacado) {
                if (c.estado === "deshecho") { estado = "deshecho"; clase = "gris"; }
                else if (c.movido) { estado = "(se deshace desde el añadido)"; clase = "gris"; }
                else { estado = "fuera de la lista"; clase = "rojo"; deshacer = true; }
            } else if (c.estado === "pedido") { estado = "entrando…"; clase = "azul"; deshacer = true; }
            else if (c.estado === "en_fila") { estado = "en la lista"; clase = "verde"; deshacer = true; }
            else if (c.estado === "saliendo") { estado = "saliendo…"; clase = "gris"; }
            else { estado = "salió" + (c.salida ? ": " + c.salida : ""); clase = "gris"; }
            if (sacado && c.movido) return "";            // el cambio de puesto se ve en su "añadido"
            return `
                <div class="cambio ${sacado ? "es-sacado" : "es-anadido"}">
                    <div class="cambio-hora">${escapeHtml(formatHora(c.hora))}</div>
                    <div class="cambio-que">
                        <strong>${escapeHtml(que)}${escapeHtml(c.interno || "")}</strong>
                        ${!sacado && c.itinerario ? `<span class="cambio-grupo">${escapeHtml(nombreSubida(c.itinerario))}</span>` : ""}
                        <div class="cambio-motivo">${escapeHtml(motivo)}${c.nota ? " — " + escapeHtml(c.nota) : ""}</div>
                        <div class="cambio-meta">${c.por ? "por " + escapeHtml(c.por) + " · " : ""}<span class="cambio-estado ${clase}">${escapeHtml(estado)}</span></div>
                    </div>
                    ${deshacer ? `<button type="button" class="btn btn-ghost btn-small" data-deshacer="${sacado ? "sacado" : "anadido"}" data-id="${escapeHtml(String(c.id))}" data-interno="${escapeHtml(c.interno || "")}">Deshacer</button>` : ""}
                </div>`;
        }).join("");
        lista.querySelectorAll("[data-deshacer]").forEach(function (btn) {
            btn.addEventListener("click", function () {
                deshacerCambio(btn.getAttribute("data-deshacer"), Number(btn.getAttribute("data-id")),
                    btn.getAttribute("data-interno"), btn);
            });
        });
    }

    async function deshacerCambio(que, id, interno, btn) {
        const ok = await mostrarConfirmacion({
            titulo: "Deshacer",
            mensaje: que === "sacado"
                ? "El bus vuelve a la lista, a su mismo puesto, en menos de un minuto."
                : "El bus sale del puesto que le dieron a mano. Si lo habían cambiado de puesto, vuelve al de antes.",
            detalle: `<div><strong>Bus:</strong> ${escapeHtml(interno || "")}</div>`,
            textoConfirmar: "Sí, deshacer",
            textoCancelar: "Volver",
            tipo: "warn",
        });
        if (!ok) return;
        if (btn) btn.disabled = true;
        try {
            const { error } = await client.rpc("fila_deshacer", { p_que: que, p_id: id });
            if (error) throw error;
            showToast("ok", que === "sacado" ? "Listo: el " + interno + " vuelve a la lista" : "Listo: se deshizo el cambio del " + interno);
            cargarInicial();
            cargarCambios();
        } catch (err) {
            showToast("err", (err && err.message) || "No se pudo deshacer");
            if (btn) btn.disabled = false;
        }
    }

    // ---- ventana: sacar ----
    function abrirSacar(interno) {
        const r = rowDelBus(interno);
        if (!r) { showToast("err", "Ese bus ya no está en la lista"); return; }
        const modal = document.getElementById("sacarModal");
        document.getElementById("sacarBus").textContent = (r.interno || "") +
            (r._posGrupo ? " · turno " + r._posGrupo + " de " + (r.itinerario || "Sin itinerario") : "");
        document.getElementById("sacarMotivo").value = "";
        document.getElementById("sacarNota").value = "";
        document.getElementById("sacarError").hidden = true;
        document.getElementById("sacarEnviar").disabled = false;
        modal.dataset.interno = r.interno || "";
        modal.hidden = false;
        setTimeout(function () { document.getElementById("sacarMotivo").focus(); }, 50);
    }

    async function enviarSacar(ev) {
        if (ev) ev.preventDefault();
        const modal = document.getElementById("sacarModal");
        const err = document.getElementById("sacarError");
        const motivo = document.getElementById("sacarMotivo").value;
        const nota = document.getElementById("sacarNota").value.trim();
        err.hidden = true;
        if (!motivo) { err.textContent = "Escoja el motivo."; err.hidden = false; return; }
        if (nota.length < 3) { err.textContent = "Escriba por qué lo saca (el conductor lo va a ver)."; err.hidden = false; return; }
        const boton = document.getElementById("sacarEnviar");
        boton.disabled = true;
        try {
            const { error } = await client.rpc("fila_sacar", {
                p_interno: modal.dataset.interno, p_punto: CAMBIOS_PUNTO, p_motivo: motivo, p_nota: nota,
            });
            if (error) throw error;
            modal.hidden = true;
            showToast("ok", "Listo: el " + modal.dataset.interno + " salió de la lista");
            cargarInicial();
            cargarCambios();
        } catch (e) {
            err.textContent = (e && e.message) || "No se pudo sacar";
            err.hidden = false;
            boton.disabled = false;
        }
    }

    // ---- ventana: añadir ----
    function grupoOrdenado(idIt, sinInterno) {
        const nombre = nombreSubida(idIt).toLowerCase();
        const k = internoLimpio(sinInterno);
        return rows.filter(function (r) {
            return String(r.itinerario || "").trim().toLowerCase() === nombre && internoLimpio(r.interno) !== k;
        }).sort(ordenFila);
    }

    function refrescarAnadir() {
        pintarBusesAnadir();
        const bus = internoLimpio(document.getElementById("anadirBus").value);
        const ya = bus ? rowDelBus(bus) : null;
        const aviso = document.getElementById("anadirYa");
        const sel = document.getElementById("anadirGrupo");
        if (ya) {
            aviso.innerHTML = "El <strong>" + escapeHtml(ya.interno) + "</strong> ya está en la lista (" +
                escapeHtml(ya.itinerario || "Sin itinerario") + ", turno " + escapeHtml(String(ya._posGrupo || "?")) +
                "): <strong>se cambia al puesto que escoja</strong>.";
            aviso.hidden = false;
            if (!sel.dataset.tocado) { const id = idSubida(ya); if (id) sel.value = id; }
        } else {
            aviso.hidden = true;
        }
        // "Después de…": los del grupo escogido, en su orden
        const despues = document.getElementById("anadirDespuesDe");
        const grupo = sel.value ? grupoOrdenado(sel.value, bus) : [];
        const antes = despues.value;
        despues.innerHTML = grupo.length
            ? grupo.map(function (r, i) {
                return `<option value="${escapeHtml(r.interno || "")}">${i + 1} · ${escapeHtml(r.interno || "")} (llegó ${escapeHtml(formatHora(r.llegada_aeropuerto))})</option>`;
            }).join("")
            : '<option value="">(el grupo está vacío)</option>';
        if (antes && grupo.some(function (r) { return r.interno === antes; })) despues.value = antes;
        const modo = (document.querySelector('input[name="anadirPuesto"]:checked') || {}).value || "primero";
        despues.disabled = modo !== "despues" || !grupo.length;
        document.getElementById("anadirHora").disabled = modo !== "hora";
        const primero = document.getElementById("anadirPrimeroTxt");
        primero.textContent = grupo.length
            ? "(antes del " + grupo[0].interno + ", que es el primero ahora)"
            : "(el grupo está vacío: queda de primero)";
    }

    function abrirAnadir(interno) {
        const modal = document.getElementById("anadirModal");
        document.getElementById("anadirBus").value = interno || "";
        const sel = document.getElementById("anadirGrupo");
        sel.value = "";
        delete sel.dataset.tocado;
        document.getElementById("anadirMotivo").value = "prelacion";
        document.getElementById("anadirNota").value = "";
        document.getElementById("anadirHora").value = "";
        document.querySelector('input[name="anadirPuesto"][value="primero"]').checked = true;
        document.getElementById("anadirError").hidden = true;
        document.getElementById("anadirEnviar").disabled = false;
        // v1.37.0: los 51 buses de la flota para tocar, cada uno con dónde está (igual que en el centro comercial)
        busesAnadir = busesParaAnadir();
        refrescarAnadir();
        modal.hidden = false;
        // en el celular no se abre el teclado solo: taparía la lista de buses
        const tactil = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
        if (!tactil) setTimeout(function () { document.getElementById("anadirBus").focus(); }, 50);
    }

    let busesAnadir = [];

    function metrosEntre(a, b) {
        const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
        const x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return 2 * 6371000 * Math.asin(Math.sqrt(x));
    }

    function busesParaAnadir() {
        const aero = (cfg.PUNTOS_ENTURNES || []).find(function (p) { return p.nombre === "Aeropuerto"; });
        const porMid = {};
        (posiciones || []).forEach(function (p) { if (p && p.mid) porMid[String(p.mid)] = p; });
        const vistos = {}, out = [];
        Object.keys(internosFlota || {}).forEach(function (mid) {
            const interno = internoLimpio(internosFlota[mid]);
            if (!interno || vistos[interno]) return;
            vistos[interno] = true;
            const r = rowDelBus(interno);
            const p = porMid[mid];
            const t = p ? Date.parse(p.gps_gmt || "") : NaN;
            let txt = "sin GPS", cerca = false;
            if (r) {
                txt = "en la lista " + (r._posGrupo || "?") + ".º";
            } else if (p && p.lat != null && p.lon != null && !isNaN(t) && Date.now() - t < 30 * 60000 && aero) {
                const m = metrosEntre([Number(p.lat), Number(p.lon)], [aero.lat, aero.lon]);
                cerca = m <= (aero.zona_m || 550);
                txt = cerca ? "en el aeropuerto"
                    : "a " + (m < 1000 ? Math.round(m / 10) * 10 + " m" : (m / 1000).toFixed(1).replace(".", ",") + " km");
            }
            out.push({ interno: interno, txt: txt, enLista: !!r, cerca: cerca });
        });
        return out.sort(function (a, b) { return (Number(a.interno) || 0) - (Number(b.interno) || 0) || a.interno.localeCompare(b.interno); });
    }

    function pintarBusesAnadir() {
        const caja = document.getElementById("anadirBusesTodos");
        if (!caja) return;
        const q = internoLimpio(document.getElementById("anadirBus").value);
        if (!busesAnadir.length) { caja.innerHTML = '<div class="anadir-buses-vacio">Cargando los buses…</div>'; return; }
        const vis = busesAnadir.filter(function (x) { return !q || x.interno.indexOf(q) >= 0; });
        caja.innerHTML = vis.length ? vis.map(function (x) {
            const cls = "anadir-chip" + (x.interno === q ? " anadir-chip-elegido" : "") + (x.enLista ? " anadir-chip-en-lista" : "") +
                (x.cerca ? " anadir-chip-cerca" : "");
            return `<button type="button" class="${cls}" data-elegir="${escapeHtml(x.interno)}" title="${escapeHtml(x.interno + " · " + x.txt)}">` +
                `<b>${escapeHtml(x.interno)}</b><small>${escapeHtml(x.txt)}</small></button>`;
        }).join("") : '<div class="anadir-buses-vacio">Ningún bus con ese número.</div>';
    }

    // La hora con que entra decide el puesto (el vigilante lo ordena por su hora de llegada).
    function horaDelPuesto(bus, idIt) {
        const modo = (document.querySelector('input[name="anadirPuesto"]:checked') || {}).value || "primero";
        const grupo = grupoOrdenado(idIt, bus);
        if (modo === "primero") {
            if (!grupo.length) return { t: new Date(Date.now() - 60000), texto: "de primero" };
            const t = Date.parse(grupo[0].llegada_aeropuerto) - 60000;
            return { t: new Date(t), texto: "de primero, antes del " + grupo[0].interno };
        }
        if (modo === "despues") {
            const x = grupo.find(function (r) { return r.interno === document.getElementById("anadirDespuesDe").value; });
            if (!x) return { error: "Escoja después de cuál bus." };
            return { t: new Date(Date.parse(x.llegada_aeropuerto) + 1000), texto: "después del " + x.interno };
        }
        const hhmm = document.getElementById("anadirHora").value;
        const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
        if (!m) return { error: "Escriba la hora en que llegó." };
        const d = new Date();
        d.setHours(Number(m[1]), Number(m[2]), 0, 0);
        if (d.getTime() > Date.now() + 120000) d.setDate(d.getDate() - 1);   // 23:50 escrito a las 00:10: es de ayer
        return { t: d, texto: "a la hora en que llegó (" + hhmm + ")" };
    }

    async function enviarAnadir(ev) {
        if (ev) ev.preventDefault();
        const err = document.getElementById("anadirError");
        err.hidden = true;
        const bus = internoLimpio(document.getElementById("anadirBus").value);
        const idIt = document.getElementById("anadirGrupo").value;
        const motivo = document.getElementById("anadirMotivo").value;
        const nota = document.getElementById("anadirNota").value.trim();
        const mal = function (t) { err.textContent = t; err.hidden = false; };
        if (!bus) return mal("Toque el bus o escriba su número.");
        if (busesAnadir.length && !busesAnadir.some(function (x) { return x.interno === bus; })) {
            return mal("El " + bus + " no está entre los " + busesAnadir.length + " buses. Toque uno de la lista.");
        }
        if (!idIt) return mal("Escoja el grupo (por qué itinerario subió).");
        if (!motivo) return mal("Escoja el motivo.");
        if (nota.length < 3) return mal("Escriba por qué lo añade (el conductor lo va a ver).");
        const p = horaDelPuesto(bus, idIt);
        if (p.error) return mal(p.error);
        if (p.t.getTime() < Date.now() - 6 * 3600 * 1000 + 60000) {
            return mal("Esa hora es de hace más de 6 horas. Escoja \"Después de…\" otro bus.");
        }
        const ya = rowDelBus(bus);
        const boton = document.getElementById("anadirEnviar");
        boton.disabled = true;
        try {
            const { data, error } = await client.rpc("fila_anadir", {
                p_interno: bus, p_punto: CAMBIOS_PUNTO, p_itinerario_id: idIt, p_llego_en: p.t.toISOString(),
                p_motivo: motivo, p_nota: nota,
            });
            if (error) throw error;
            document.getElementById("anadirModal").hidden = true;
            const movido = (data && data.movido) || !!ya;
            showToast("ok", (movido ? "Listo: el " + bus + " cambia de puesto (" : "Listo: el " + bus + " entra a la lista (") +
                p.texto + ") en menos de un minuto");
            cargarInicial();
            cargarCambios();
        } catch (e) {
            mal((e && e.message) || "No se pudo añadir");
            boton.disabled = false;
        }
    }

    function initCambiosLista() {
        if (GESTOR || document.getElementById("cambiosBarra")) return;
        const pane = document.getElementById("paneListas");
        const chips = document.getElementById("chips");
        if (!pane || !chips) return;
        const barra = document.createElement("div");
        barra.id = "cambiosBarra";
        barra.className = "cambios-barra";
        barra.hidden = true;
        barra.innerHTML = `
            <button type="button" class="btn btn-primary btn-small" id="cambiosAnadir">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M12 5v14m-7-7h14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
                Añadir bus a la lista
            </button>
            <button type="button" class="btn btn-ghost btn-small" id="cambiosVer">
                Cambios a mano de hoy <span id="cambiosCuenta" class="chip-count">0</span>
            </button>
            <span class="cambios-ayuda">Para sacar un bus: el botón <span class="cambios-icono">⊖</span> de su fila.</span>`;
        pane.insertBefore(barra, chips);

        const opciones = function (lista, vacia) {
            return (vacia ? '<option value="">Escoja…</option>' : "") +
                lista.map(function (m) { return `<option value="${m[0]}">${escapeHtml(m[1])}</option>`; }).join("");
        };
        const cerrar = '<button class="modal-close" type="button" aria-label="Cerrar" data-cerrar><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
        const modales = document.createElement("div");
        modales.innerHTML = `
            <div id="cambiosModal" class="modal-backdrop" hidden>
                <div class="modal" role="dialog" aria-modal="true" aria-labelledby="cambiosTitulo">
                    <div class="modal-head"><h2 id="cambiosTitulo">Cambios a mano de hoy</h2>${cerrar}</div>
                    <div class="modal-body"><div id="cambiosLista" class="cambios-lista"></div></div>
                    <div class="modal-foot"><button type="button" class="btn btn-ghost" data-cerrar>Cerrar</button></div>
                </div>
            </div>
            <div id="sacarModal" class="modal-backdrop" hidden>
                <div class="modal" role="dialog" aria-modal="true" aria-labelledby="sacarTitulo">
                    <div class="modal-head"><h2 id="sacarTitulo">Sacar de la lista</h2>${cerrar}</div>
                    <form id="sacarForm" class="modal-body">
                        <div class="form-row"><label>Bus</label><div id="sacarBus" class="form-static">—</div></div>
                        <div class="form-row"><label for="sacarMotivo">Motivo</label>
                            <select id="sacarMotivo">${opciones(MOTIVOS_SACAR, true)}</select></div>
                        <div class="form-row"><label for="sacarNota">Por qué (obligatorio)</label>
                            <textarea id="sacarNota" rows="2" maxlength="300" placeholder="Ej.: se varó en la bahía, lo recoge la grúa"></textarea></div>
                        <div class="cambios-nota">Sale de la lista para todos (esta app, Control y el portal del conductor). Si el bus se va y vuelve a llegar, entra solo, de último. Con "Deshacer" vuelve a su puesto. <strong>El conductor ve el motivo y lo que escriba.</strong></div>
                        <div id="sacarError" class="form-error" hidden></div>
                    </form>
                    <div class="modal-foot">
                        <button type="button" class="btn btn-ghost" data-cerrar>Cancelar</button>
                        <button type="submit" form="sacarForm" id="sacarEnviar" class="btn btn-danger">Sacar de la lista</button>
                    </div>
                </div>
            </div>
            <div id="anadirModal" class="modal-backdrop" hidden>
                <div class="modal" role="dialog" aria-modal="true" aria-labelledby="anadirTitulo">
                    <div class="modal-head"><h2 id="anadirTitulo">Añadir bus a la lista</h2>${cerrar}</div>
                    <form id="anadirForm" class="modal-body">
                        <div class="form-row"><label for="anadirBus">Bus</label>
                            <input id="anadirBus" inputmode="numeric" autocomplete="off" placeholder="Toque el bus o escriba para buscar">
                            <div id="anadirBusesTodos" class="anadir-buses-todos" aria-label="Todos los buses"></div>
                            <div id="anadirYa" class="ya-en-lista deja" hidden></div></div>
                        <div class="form-row"><label for="anadirGrupo">Grupo (subió por)</label>
                            <select id="anadirGrupo"><option value="">Escoja…</option>${SUBIDAS_AEROPUERTO.map(function (s) {
                                return `<option value="${s.id}">${escapeHtml(s.nombre)}</option>`; }).join("")}</select></div>
                        <div class="form-row"><label>Puesto</label>
                            <label class="cambios-radio"><input type="radio" name="anadirPuesto" value="primero" checked> De primero en su grupo <span id="anadirPrimeroTxt" class="cambios-sub"></span></label>
                            <label class="cambios-radio"><input type="radio" name="anadirPuesto" value="despues"> Después de <select id="anadirDespuesDe"></select></label>
                            <label class="cambios-radio"><input type="radio" name="anadirPuesto" value="hora"> A la hora en que llegó <input id="anadirHora" type="time"></label></div>
                        <div class="form-row"><label for="anadirMotivo">Motivo</label>
                            <select id="anadirMotivo">${opciones(MOTIVOS_ANADIR, false)}</select></div>
                        <div class="form-row"><label for="anadirNota">Por qué (obligatorio)</label>
                            <textarea id="anadirNota" rows="2" maxlength="300" placeholder="Ej.: prelación autorizada por el coordinador"></textarea></div>
                        <div class="cambios-nota">Entra a la lista en menos de un minuto y se queda en ese puesto hasta que lo despachen. <strong>El conductor ve el motivo y lo que escriba.</strong></div>
                        <div id="anadirError" class="form-error" hidden></div>
                    </form>
                    <div class="modal-foot">
                        <button type="button" class="btn btn-ghost" data-cerrar>Cancelar</button>
                        <button type="submit" form="anadirForm" id="anadirEnviar" class="btn btn-primary">Añadir a la lista</button>
                    </div>
                </div>
            </div>`;
        while (modales.firstElementChild) document.body.appendChild(modales.firstElementChild);

        ["sacarModal", "anadirModal", "cambiosModal"].forEach(function (id) {
            const m = document.getElementById(id);
            m.querySelectorAll("[data-cerrar]").forEach(function (b) { b.addEventListener("click", function () { m.hidden = true; }); });
            m.addEventListener("click", function (ev) { if (ev.target === m) m.hidden = true; });
            document.addEventListener("keydown", function (ev) {
                const conf = document.getElementById("confirmModal");
                if (ev.key === "Escape" && !m.hidden && !(conf && !conf.hidden)) m.hidden = true;
            });
        });
        document.getElementById("sacarForm").addEventListener("submit", enviarSacar);
        document.getElementById("anadirForm").addEventListener("submit", enviarAnadir);
        document.getElementById("cambiosAnadir").addEventListener("click", function () { abrirAnadir(""); });
        document.getElementById("cambiosVer").addEventListener("click", function () {
            renderCambios();
            document.getElementById("cambiosModal").hidden = false;
            cargarCambios();
        });
        document.getElementById("anadirBus").addEventListener("input", refrescarAnadir);
        document.getElementById("anadirBusesTodos").addEventListener("click", function (ev) {
            const b = ev.target.closest && ev.target.closest("[data-elegir]");
            if (!b) return;
            document.getElementById("anadirBus").value = b.getAttribute("data-elegir");
            document.getElementById("anadirError").hidden = true;
            refrescarAnadir();
        });
        document.getElementById("anadirGrupo").addEventListener("change", function () {
            document.getElementById("anadirGrupo").dataset.tocado = "1";
            refrescarAnadir();
        });
        document.querySelectorAll('input[name="anadirPuesto"]').forEach(function (r) { r.addEventListener("change", refrescarAnadir); });
        document.getElementById("anadirMotivo").addEventListener("change", function () {
            // GPS dañado / no lo metió: lo normal es ponerlo a la hora en que llegó
            const v = document.getElementById("anadirMotivo").value;
            if (v === "gps_danado" || v === "no_lo_metio") {
                document.querySelector('input[name="anadirPuesto"][value="hora"]').checked = true;
                refrescarAnadir();
            }
        });
        // Se vuelven a leer después de cada carga de la lista (en vivo y cada minuto): programarCargarCambios.
        cargarCambios();
    }

    // ============== Tabs ==============
    function initTabs() {
        document.querySelectorAll(".tab").forEach(function (btn) {
            btn.addEventListener("click", function () {
                const target = btn.getAttribute("data-tab");
                setActiveTab(target);
            });
        });
    }

    function setActiveTab(name) {
        // v1.29.1: una pestaña oculta (Despachos) no se abre: se va al Mapa
        const boton = document.querySelector('.tab[data-tab="' + name + '"]');
        if (!boton || boton.hidden) name = "mapa";
        activeTab = name;
        document.querySelectorAll(".tab").forEach(function (btn) {
            const isActive = btn.getAttribute("data-tab") === name;
            btn.classList.toggle("active", isActive);
            btn.setAttribute("aria-selected", isActive ? "true" : "false");
        });
        // v1.39.0: la pestaña Almacentro usa el mismo panel del centro comercial (js/centro-comercial.js)
        const panel = name === "alm" ? "cc" : name;
        document.querySelectorAll(".pane").forEach(function (pane) {
            pane.classList.toggle("active", pane.id === "pane" + capitalize(panel));
        });
        // Leaflet necesita invalidateSize si el contenedor cambió de visibilidad
        if (name === "mapa" && map) {
            setTimeout(function () {
                map.invalidateSize();
            }, 50);
        }
        if ((name === "cc" || name === "alm") && window.CentroComercial) window.CentroComercial.mostrar(name);   // v1.37.0 / v1.39.0
        if (name === "nuti" && window.NutibaraExpo) window.NutibaraExpo.mostrar();   // v1.41.0: de Nutibara a Exposiciones
        if (GESTOR) { refrescarGestor({ tab: true }); return; } // v1.33.0: solo lo de esta pestaña
        // Cargar despachos cuando se entra a esa pestaña (si no se ha cargado todavía)
        if (name === "despachos" && !despachos.length && !despachosLoading) {
            cargarDespachos();
        }
        if (name === "realizados") {
            cargarRealizados();
        }
        if (name === "vuelos" && !vuelos.length && !vuelosLoading) {
            cargarVuelos();
        }
        if (name === "subida") {
            if (!realizados.length) cargarRealizados();
            if (!resumenDirecciones.length) cargarResumenDirecciones();
        }
        if (name === "mapa") {
            cargarPuntos();
            if (!resumenDirecciones.length) cargarResumenDirecciones();
            if (!direccionVehiculos.length) cargarDireccionVehiculos();
        }
        if (name === "turnos" && !turnos.length && !turnosLoading) {
            cargarTurnos();
        }
    }

    function capitalize(s) {
        return s.charAt(0).toUpperCase() + s.slice(1);
    }

    // ============== Mapa ==============
    function initMap() {
        // El zoom va abajo a la derecha: en su sitio de siempre (arriba a la
        // izquierda) tapaba el contador "En fila" de la franja de arriba.
        map = L.map("map", { zoomControl: false }).setView(
            [cfg.MAP_CENTER.lat, cfg.MAP_CENTER.lng],
            cfg.MAP_ZOOM
        );
        L.control.zoom({ position: "bottomright" }).addTo(map);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        }).addTo(map);
        markersLayer = L.layerGroup().addTo(map);
        dibujarGeocercas();
    }

    function initMapaControles() {
        const buscar = document.getElementById("mapaBuscarBus");
        if (buscar) {
            buscar.addEventListener("input", function () {
                mapaBusqueda = buscar.value || "";
                renderMap();
                if (mapaBusqueda.trim()) ajustarVistaAFiltroDebounced();
            });
        }
        const filtro = document.getElementById("mapaFiltroEstado");
        if (filtro) {
            filtro.addEventListener("change", function () {
                mapaFiltroEstado = filtro.value || "todos";
                renderMap();
            });
        }
        function alternarFiltroZona(valor) {
            mapaFiltroZona = (mapaFiltroZona === valor) ? null : valor;
            document.querySelectorAll(".mini-stat--filtro").forEach(function (e) {
                e.classList.toggle("activo", e.getAttribute("data-filtro") === mapaFiltroZona);
            });
            renderMap();
            if (!mapaFiltroZona) return;
            // El tablero de un punto lleva el mapa a ese punto (los que vienen quedan
            // marcados por la carretera, al alejar el mapa se ven).
            const punto = puntoDeFiltro(mapaFiltroZona);
            if (punto) verPunto(punto);
            else ajustarVistaAFiltro();
        }
        crearTablerosPuntos();
        document.querySelectorAll(".mini-stat--filtro").forEach(function (el) {
            el.addEventListener("click", function () {
                alternarFiltroZona(el.getAttribute("data-filtro"));
            });
            el.addEventListener("keydown", function (ev) {
                if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    alternarFiltroZona(el.getAttribute("data-filtro"));
                }
            });
        });
    }

    // Dibuja las geocercas configuradas como referencia visual. Solo
    // informativas: la evaluación de entradas/salidas la hace el backend
    // (despachosautomaticos), esta web pública no la recalcula.
    function dibujarGeocercas() {
        const viejas = L.layerGroup();
        (cfg.GEOCERCAS || []).forEach(function (g) {
            if (!Array.isArray(g.puntos) || !g.puntos.length) return;
            L.polygon(g.puntos, {
                color: g.color,
                weight: 2,
                dashArray: "6 4",
                fillColor: g.color,
                fillOpacity: 0.08,
            }).bindPopup(g.etiqueta || g.nombre).addTo(viejas);
        });
        viejas.addTo(map);

        // El mapa del programa de enturnes, con su misma forma de
        // mostrar las cosas. Por cada punto de llegada van tres capas:
        //
        //   1. la RAYA de llegada (o el circulo, donde no hay raya): lo que el bus
        //      tiene que cruzar para entrar a la fila;
        //   2. el circulo de espera: si se aleja de ahi mas de 30 min, pierde el turno;
        //   3. una ETIQUETA con el nombre, del color del punto.
        //
        // La etiqueta es lo importante para poder verlo: las zonas son chiquitas
        // (Patio Azul mide 119 metros) y alejado el mapa no se ven, pero la etiqueta
        // se ve siempre, a cualquier acercamiento.
        const nuevas = L.layerGroup();

        (cfg.PUNTOS_ENTURNES || []).forEach(function (p) {
            // El circulo de espera, punteado y casi transparente: es referencia, no estorbo.
            L.circle([p.lat, p.lon], {
                radius: p.zona_m, color: p.color, weight: 1,
                dashArray: "6 6", fillOpacity: 0.03,
            }).bindTooltip("Zona de espera de " + escapeHtml(p.nombre) + " · " + p.zona_m + " m")
              .addTo(nuevas);

            // La raya de llegada, gruesa: es la que decide.
            if (Array.isArray(p.linea) && p.linea.length === 2) {
                L.polyline(p.linea, { color: p.color, weight: 8, opacity: 0.9 })
                    .bindTooltip("Raya de llegada de " + escapeHtml(p.nombre))
                    .addTo(nuevas);
            } else if (p.radio_m) {
                L.circle([p.lat, p.lon], {
                    radius: p.radio_m, color: p.color, weight: 3, fillOpacity: 0.15,
                }).bindTooltip("Llegada a " + escapeHtml(p.nombre)).addTo(nuevas);
            }

            // La etiqueta con el nombre.
            L.marker([p.lat, p.lon], {
                interactive: false,
                icon: L.divIcon({
                    className: "etiqueta-punto",
                    html: '<span style="background:' + p.color + '">' + escapeHtml(p.nombre) + "</span>",
                    iconSize: null,
                }),
            }).addTo(nuevas);
        });

        // Las zonas dibujadas a mano, del color de su punto.
        (cfg.ZONAS_ENTURNES || []).forEach(function (z) {
            if (!Array.isArray(z.puntos) || !z.puntos.length) return;
            L.polygon(z.puntos, {
                color: z.color, weight: 3, fillColor: z.color, fillOpacity: 0.14,
            }).bindPopup("<strong>" + escapeHtml(z.nombre) + "</strong><br>Zona dibujada de " +
                         escapeHtml(z.punto || "")).addTo(nuevas);
        });

        if ((cfg.PUNTOS_ENTURNES || []).length || (cfg.ZONAS_ENTURNES || []).length) {
            nuevas.addTo(map);
            // Abajo a la izquierda: arriba a la derecha tapaba el buscador de buses.
            L.control.layers(null, {
                "Puntos y zonas del programa": nuevas,
                "Geocercas de antes": viejas,
            }, { collapsed: false, position: "bottomleft" }).addTo(map);
        }
    }

    // Ray-casting: true si [lat,lon] está dentro de poligono (array de [lat,lng]).
    // Mismo algoritmo que usa el backend (app/utils/geo.py::punto_en_poligono).
    function puntoEnPoligono(lat, lon, poligono) {
        let dentro = false;
        for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
            const yi = poligono[i][0], xi = poligono[i][1];
            const yj = poligono[j][0], xj = poligono[j][1];
            const intersecta = ((yi > lat) !== (yj > lat)) &&
                (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-9) + xi);
            if (intersecta) dentro = !dentro;
        }
        return dentro;
    }

    // Cuenta buses (en fila + resto de la flota, sin duplicar) dentro de la
    // geocerca "patio azul" -- refleja la presencia real, sin importar el
    // buscador/filtro de estado que solo afecta lo dibujado en el mapa.
    function contarEnPatioAzul() {
        const patioAzul = (cfg.GEOCERCAS || []).find(function (g) { return g.nombre === "patio azul"; });
        if (!patioAzul || !Array.isArray(patioAzul.puntos)) return null;

        const posicionesPorMid = mapaPosicionesPorMid();
        const idsEnFila = new Set(rows.map(function (r) { return r.vehicle_id; }));
        const vistos = new Set();
        let contador = 0;

        rows.forEach(function (row) {
            if (vistos.has(row.vehicle_id)) return;
            vistos.add(row.vehicle_id);
            const fresca = posicionesPorMid[row.vehicle_id];
            const lat = fresca ? Number(fresca.lat) : Number(row.lat);
            const lon = fresca ? Number(fresca.lon) : Number(row.lon);
            if (isFinite(lat) && isFinite(lon) && puntoEnPoligono(lat, lon, patioAzul.puntos)) contador++;
        });

        posiciones.forEach(function (p) {
            if (!p.mid || idsEnFila.has(p.mid) || vistos.has(p.mid)) return;
            vistos.add(p.mid);
            const lat = Number(p.lat), lon = Number(p.lon);
            if (isFinite(lat) && isFinite(lon) && puntoEnPoligono(lat, lon, patioAzul.puntos)) contador++;
        });

        return contador;
    }

    // Flecha que indica el sentido de marcha real (rumbo GPS 0-360°, tal como
    // lo reporta sonar_posiciones.course) -- solo se muestra si el bus está
    // en movimiento, porque parado el rumbo del GPS deja de ser confiable.
    function direccionArrowHtml(course, speed, modificador) {
        const mov = estadoMovimiento(speed);
        const grados = Number(course);
        if (!mov || mov.cls !== "activo" || !isFinite(grados)) return "";
        return `<div class="marker-arrow ${modificador}" style="transform:rotate(${grados}deg)"></div>`;
    }

    function busMarkerIcon(row) {
        const label = escapeHtml(String(row.interno || row.vehicle_id || ""));
        const flecha = direccionArrowHtml(row._course, row._speed, "marker-arrow--fila");
        return L.divIcon({
            className: "",
            html: `<div class="marker-shell"><div class="bus-marker">${label}</div>${flecha}</div>`,
            iconSize: [36, 36],
            iconAnchor: [18, 18],
        });
    }

    function fleetDotIcon(label, course, speed) {
        const flecha = direccionArrowHtml(course, speed, "marker-arrow--flota");
        return L.divIcon({
            className: "",
            html: `<div class="marker-shell"><div class="fleet-marker">${escapeHtml(String(label || ""))}</div>${flecha}</div>`,
            iconSize: [28, 28],
            iconAnchor: [14, 14],
        });
    }

    // Actualiza un marcador existente en vez de destruirlo y recrearlo (evita
    // el parpadeo de todo el mapa en cada refresco de posiciones/turnos).
    function upsertMarker(store, key, lat, lon, icon, popupContent, zIndexOffset) {
        let marker = store[key];
        if (marker) {
            marker.setLatLng([lat, lon]);
            marker.setIcon(icon);
            marker.setPopupContent(popupContent);
        } else {
            marker = L.marker([lat, lon], { icon: icon, zIndexOffset: zIndexOffset || 0 });
            marker.bindPopup(popupContent);
            marker.addTo(markersLayer);
            store[key] = marker;
        }
        return marker;
    }

    function removeMarkersNotIn(store, idsVigentes) {
        Object.keys(store).forEach(function (key) {
            if (!idsVigentes.has(key)) {
                markersLayer.removeLayer(store[key]);
                delete store[key];
            }
        });
    }

    // Umbral de velocidad (km/h) para considerar un bus "andando" -- por debajo
    // se toma como ruido de GPS de un bus parado, no movimiento real (mismo
    // umbral que ya usa la app de escritorio).
    const VELOCIDAD_MOVIMIENTO_KMH = 3;

    // Qué valor de "direccion" (resumen_direcciones_actual y
    // direccion_vehiculo_actual) es SUBIENDO y cuál BAJANDO, como se dice en la
    // operación: subir es ir hacia Medellín. Ojo, es al revés de lo que sugiere
    // el nombre del valor. Contadores, filtro del mapa y resumen leen de aquí.
    const DIRECCION_SUBIENDO = "aeropuerto_medellin";
    const DIRECCION_BAJANDO = "medellin_aeropuerto";

    // La cuenta del programa (puntos_ahora): cada 30 s publica, por punto, cuántos
    // buses vienen por la carretera y cuántos están en él (y en qué zona). Aquí subir
    // es ir hacia Medellín: los que vienen a un punto de abajo (Almacentro, Nutibara,
    // Exposiciones, Terminal Norte) van SUBIENDO y los que vienen al Aeropuerto van
    // BAJANDO. Si el dato tiene más de cfg.PUNTOS_VIEJO_SEG (el programa no está
    // publicando), devuelve null y los contadores vuelven a la cuenta de antes.
    const ZONA_PATIO = "Patio Azul";
    function cuentaDelPrograma() {
        if (!puntosAhora.length) return null;
        const foto = puntosAhora.reduce(function (max, r) {
            return r.foto_en && r.foto_en > max ? r.foto_en : max;
        }, "");
        const edadSeg = foto ? (Date.now() - new Date(foto).getTime()) / 1000 : Infinity;
        if (!(edadSeg <= (cfg.PUNTOS_VIEJO_SEG || 180))) return null;
        const c = {
            foto: foto, patio: 0, subiendo: 0, bajando: 0,
            sinArrancarSubiendo: 0, sinArrancarBajando: 0,
            detalleSubiendo: [], restoAeropuerto: [],
            internosPatio: new Set(), internosSubiendo: new Set(), internosBajando: new Set(),
            porPunto: {}, // Almacentro, Nutibara...: su renglón, más los internos de los que están y los que vienen
        };
        puntosAhora.forEach(function (r) {
            const buses = r.buses || {};
            if (r.sentido === "sube") {          // vienen al Aeropuerto: BAJANDO
                c.bajando += r.vienen || 0;
                c.sinArrancarBajando += r.vienen_sin_arrancar || 0;
                (buses.vienen || []).forEach(function (b) { c.internosBajando.add(String(b.interno)); });
                const zonas = r.por_zona || {};
                c.patio = zonas[ZONA_PATIO] || 0;
                (buses.estan || []).forEach(function (b) {
                    if (b.zona === ZONA_PATIO) c.internosPatio.add(String(b.interno));
                });
                Object.keys(zonas).forEach(function (z) {
                    if (z !== ZONA_PATIO && zonas[z]) c.restoAeropuerto.push(z + " " + zonas[z]);
                });
            } else if (r.sentido === "baja") {   // vienen a un punto de abajo: SUBIENDO
                c.subiendo += r.vienen || 0;
                c.sinArrancarSubiendo += r.vienen_sin_arrancar || 0;
                if (r.vienen) c.detalleSubiendo.push(r.punto + " " + r.vienen);
                (buses.vienen || []).forEach(function (b) { c.internosSubiendo.add(String(b.interno)); });
                c.porPunto[r.punto] = Object.assign({}, r, {
                    internos: new Set((buses.estan || []).concat(buses.vienen || [])
                        .map(function (b) { return String(b.interno); })),
                });
            }
        });
        return c;
    }

    // Los puntos de Medellín (todos menos el Aeropuerto), de sur a norte como en la
    // cuenta del programa. El filtro del mapa de cada tablero es "punto:<nombre>".
    const FILTRO_PUNTO = "punto:";
    const PUNTOS_DE_ABAJO = (cfg.PUNTOS_ENTURNES || [])
        .filter(function (p) { return p.nombre !== "Aeropuerto"; })
        .sort(function (a, b) { return a.lat - b.lat; });
    function puntoDeFiltro(filtro) {
        if (!filtro || filtro.indexOf(FILTRO_PUNTO) !== 0) return null;
        const nombre = filtro.slice(FILTRO_PUNTO.length);
        return PUNTOS_DE_ABAJO.find(function (p) { return p.nombre === nombre; }) || null;
    }

    function crearTablerosPuntos() {
        const caja = document.getElementById("miniPuntos");
        if (!caja) return;
        caja.innerHTML = PUNTOS_DE_ABAJO.map(function (p) {
            return '<div class="mini-stat mini-stat--filtro mini-stat--punto" role="button" tabindex="0"' +
                ' data-filtro="' + escapeHtml(FILTRO_PUNTO + p.nombre) + '" style="--color-punto:' + escapeHtml(p.color) + '">' +
                '<span class="mini-num">…</span>' +
                '<span class="mini-lbl">' + escapeHtml(p.nombre) + '<span class="mini-sub">…</span></span></div>';
        }).join("");
    }

    // Lleva el mapa al punto, con su zona entera a la vista y sin que la tapen los tableros.
    function verPunto(p) {
        if (!map) return;
        const tapa = (document.querySelector(".map-overlay-top") || {}).offsetHeight || 0;
        map.fitBounds(L.latLng(p.lat, p.lon).toBounds(2 * (p.zona_m || 350)), {
            paddingTopLeft: [20, tapa + 30], paddingBottomRight: [20, 20], maxZoom: 17,
        });
    }

    // Cada tablero de punto: el número grande son los que están en el punto, debajo los
    // que vienen por la carretera. Sin la cuenta del programa no hay de dónde sacarlos.
    function actualizarTablerosPuntos(c) {
        document.querySelectorAll(".mini-stat--punto").forEach(function (el) {
            const p = puntoDeFiltro(el.getAttribute("data-filtro"));
            const num = el.querySelector(".mini-num");
            const sub = el.querySelector(".mini-sub");
            if (!p || !num || !sub) return;
            const r = c && c.porPunto[p.nombre];
            if (!r) {
                if (!puntosIntentado) return;
                num.textContent = "—";
                sub.textContent = "sin dato";
                el.title = "El programa no ha publicado en los últimos " +
                    Math.round((cfg.PUNTOS_VIEJO_SEG || 180) / 60) + " minutos: no hay cuenta de " + p.nombre + ".";
                return;
            }
            const vienen = r.vienen || 0;
            num.textContent = String(r.estan || 0);
            sub.textContent = "↑ " + vienen + (vienen === 1 ? " viene" : " vienen");
            const zonas = Object.keys(r.por_zona || {})
                .filter(function (z) { return r.por_zona[z]; })
                .map(function (z) { return z + " " + r.por_zona[z]; });
            const n = r.vienen_sin_arrancar || 0;
            el.title = `En ${p.nombre} ahora: ${r.estan || 0}` +
                (zonas.length ? ` (${zonas.join(" · ")})` : "") +
                ` · en fila: ${r.en_fila || 0} · ya despachados hacia otro punto: ${r.por_salir || 0}. ` +
                `Por la carretera hacia acá: ${vienen}` +
                (n ? ` · además ${n} despachado${n === 1 ? "" : "s"} que todavía no arranca${n === 1 ? "" : "n"} de otro punto` : "") +
                `. Dato del programa de las ${formatHora(c.foto)}. Tóquelo para ver estos buses en el mapa.`;
        });
    }

    // Los tres contadores del mapa que dependen de la cuenta del programa. El número de
    // "En fila" no cambia: sigue saliendo de la fila del aeropuerto (updateStats).
    function actualizarMiniStats() {
        const patio = document.getElementById("miniPatioAzul");
        const sube = document.getElementById("miniSubiendo");
        const baja = document.getElementById("miniBajando");
        const c = cuentaDelPrograma();
        actualizarTablerosPuntos(c);
        if (c) {
            const dato = "Dato del programa de las " + formatHora(c.foto);
            const ademas = function (n) {
                return n ? ` · además ${n} despachado${n === 1 ? "" : "s"} que todavía no arranca${n === 1 ? "" : "n"} de otro punto` : "";
            };
            if (patio) {
                patio.textContent = String(c.patio);
                patio.parentElement.title = `En Patio Azul ahora: ${c.patio}` +
                    (c.restoAeropuerto.length ? ` · en el resto del aeropuerto: ${c.restoAeropuerto.join(", ")}` : "") +
                    `. ${dato}.`;
            }
            if (sube) {
                sube.textContent = String(c.subiendo);
                sube.parentElement.title = "Por la carretera hacia Medellín: " +
                    (c.detalleSubiendo.length ? c.detalleSubiendo.join(" · ") : "ninguno") +
                    ademas(c.sinArrancarSubiendo) + `. ${dato}.`;
            }
            if (baja) {
                baja.textContent = String(c.bajando);
                baja.parentElement.title = `Por la carretera hacia el aeropuerto: ${c.bajando}` +
                    ademas(c.sinArrancarBajando) + `. ${dato}.`;
            }
            return;
        }
        // Mientras llega la primera respuesta, nada: si no, al abrir se vería un instante la cuenta vieja.
        if (!puntosIntentado) return;
        // Respaldo: el programa no ha publicado en los últimos minutos.
        const respaldo = "Cuenta de respaldo: el programa no ha publicado en los últimos " +
            Math.round((cfg.PUNTOS_VIEJO_SEG || 180) / 60) + " minutos.";
        if (patio) {
            const enPatioAzul = contarEnPatioAzul();
            patio.textContent = enPatioAzul == null ? "—" : String(enPatioAzul);
            patio.parentElement.title = respaldo;
        }
        if (sube) {
            sube.textContent = sumasDirecciones ? String(sumasDirecciones.subiendo) : "—";
            sube.parentElement.title = respaldo;
        }
        if (baja) {
            baja.textContent = sumasDirecciones ? String(sumasDirecciones.bajando) : "—";
            baja.parentElement.title = respaldo;
        }
    }

    function mapaPosicionesPorMid() {
        const mapa = {};
        posiciones.forEach(function (p) {
            if (p && p.mid) mapa[p.mid] = p;
        });
        return mapa;
    }

    function estadoMovimiento(speed) {
        const v = Number(speed);
        if (!isFinite(v)) return null;
        return v > VELOCIDAD_MOVIMIENTO_KMH
            ? { txt: "Andando", cls: "activo" }
            : { txt: "Detenido", cls: "cancelado" };
    }

    // Filtros del mapa (buscador de texto + estado andando/detenido). Solo
    // afectan qué se dibuja en el mapa -- los contadores de otras pestañas
    // siguen mostrando el total real, sin filtrar.
    function coincideBusquedaMapa(valores) {
        const q = mapaBusqueda.trim().toLowerCase();
        if (!q) return true;
        return valores.some(function (v) { return v != null && String(v).toLowerCase().includes(q); });
    }

    function pasaFiltroEstadoMapa(speed) {
        if (mapaFiltroEstado === "todos") return true;
        const mov = estadoMovimiento(speed);
        if (!mov) return false; // sin dato de velocidad: no entra en ningún filtro específico
        return mapaFiltroEstado === "andando" ? mov.cls === "activo" : mov.cls === "cancelado";
    }

    function renderMap() {
        if (!map) return;

        const posicionesPorMid = mapaPosicionesPorMid();
        const idsEnFila = new Set(rows.map(function (r) { return r.vehicle_id; }));
        // vehiculossonar es la fuente "correcta" pero hoy está vacía; despachos_realizados
        // ya tiene el mismo mapeo mid->interno cubriendo toda la flota, así que se usa
        // como respaldo (y vehiculossonar manda si algún día se llena).
        // enturne_flota (los 51 buses del programa) va en medio: tiene a todos, también a
        // los que no han tenido despacho hoy.
        const internoPorMid = {};
        realizados.forEach(function (r) { if (r.vehicle_id && r.interno) internoPorMid[r.vehicle_id] = r.interno; });
        Object.keys(internosFlota).forEach(function (mid) { internoPorMid[mid] = internosFlota[mid]; });
        vehiculos.forEach(function (v) { if (v.mid && v.interno) internoPorMid[v.mid] = v.interno; });

        // Filtro por click en un mini-stat (patio azul / subiendo / bajando). Muestra
        // justo los buses que cuenta el programa en ese contador (puntos_ahora). Si el
        // programa no está publicando, se filtra como antes: la dirección de
        // direccion_vehiculo_actual (running=Y en Sonar) y el Patio Azul dibujado.
        const cuenta = cuentaDelPrograma();
        const direccionPorMid = direccionVehiculosPorMid();
        const patioAzulPuntos = ((cfg.GEOCERCAS || []).find(function (g) { return g.nombre === "patio azul"; }) || {}).puntos;
        const puntoFiltro = puntoDeFiltro(mapaFiltroZona);
        function pasaFiltroZonaMapa(mid, lat, lon, interno) {
            if (!mapaFiltroZona) return true;
            if (cuenta) {
                const lista = puntoFiltro ? (cuenta.porPunto[puntoFiltro.nombre] || {}).internos
                    : mapaFiltroZona === "patio_azul" ? cuenta.internosPatio
                    : mapaFiltroZona === "subiendo" ? cuenta.internosSubiendo : cuenta.internosBajando;
                return interno != null && !!lista && lista.has(String(interno));
            }
            // Sin la cuenta: los que están cerca del punto (dentro de su zona de llegada).
            if (puntoFiltro) {
                return L.latLng(lat, lon).distanceTo([puntoFiltro.lat, puntoFiltro.lon]) <= (puntoFiltro.zona_m || 350);
            }
            if (mapaFiltroZona === "patio_azul") {
                return Array.isArray(patioAzulPuntos) && puntoEnPoligono(lat, lon, patioAzulPuntos);
            }
            const dir = direccionPorMid[mid];
            if (!dir) return false;
            return mapaFiltroZona === "subiendo" ? dir === DIRECCION_SUBIENDO : dir === DIRECCION_BAJANDO;
        }

        // Resto de la flota (de fondo, con zIndex negativo para quedar
        // siempre debajo de los buses en fila).
        const idsFlota = new Set();
        posiciones.forEach(function (p) {
            if (!p.mid || idsEnFila.has(p.mid)) return;
            const lat = Number(p.lat), lon = Number(p.lon);
            if (!isFinite(lat) || !isFinite(lon)) return;
            const interno = internoPorMid[p.mid];
            if (!coincideBusquedaMapa([interno, p.plate, p.mid])) return;
            if (!pasaFiltroEstadoMapa(p.speed)) return;
            if (!pasaFiltroZonaMapa(p.mid, lat, lon, interno)) return;
            idsFlota.add(p.mid);
            const label = interno || p.plate || p.mid;
            upsertMarker(markersFlotaByMid, p.mid, lat, lon, fleetDotIcon(label, p.course, p.speed), fleetPopupHtml(p, interno), -1000);
        });
        removeMarkersNotIn(markersFlotaByMid, idsFlota);

        // Buses en fila: se usa la posición más fresca de sonar_posiciones
        // cuando está disponible; si no, la que ya trae enturnamiento_actual.
        const idsFila = new Set();
        rows.forEach(function (row) {
            const fresca = posicionesPorMid[row.vehicle_id];
            row._speed = fresca ? fresca.speed : null;
            row._course = fresca ? fresca.course : null;
            if (!coincideBusquedaMapa([row.interno, row.vehicle_id, fresca ? fresca.plate : null])) return;
            if (!pasaFiltroEstadoMapa(row._speed)) return;
            let lat = fresca ? Number(fresca.lat) : Number(row.lat);
            let lon = fresca ? Number(fresca.lon) : Number(row.lon);
            if (!isFinite(lat) || !isFinite(lon)) {
                lat = Number(row.lat);
                lon = Number(row.lon);
            }
            if (!isFinite(lat) || !isFinite(lon)) return;
            if (!pasaFiltroZonaMapa(row.vehicle_id, lat, lon, row.interno || internoPorMid[row.vehicle_id])) return;
            idsFila.add(row.vehicle_id);
            upsertMarker(markersByVehicleId, row.vehicle_id, lat, lon, busMarkerIcon(row), popupHtml(row), 0);
        });
        removeMarkersNotIn(markersByVehicleId, idsFila);

        actualizarMiniStats();
    }

    // Centra/hace zoom sobre los marcadores visibles ahora mismo (después de
    // aplicar buscador y/o filtro de zona) -- se llama solo desde acciones del
    // usuario (buscar, click en un mini-stat), nunca desde el refresco
    // periódico, para no mover el mapa mientras el usuario lo está mirando.
    function ajustarVistaAFiltro() {
        if (!map) return;
        const puntos = Object.values(markersByVehicleId)
            .concat(Object.values(markersFlotaByMid))
            .map(function (m) { return m.getLatLng(); });
        if (!puntos.length) return;
        if (puntos.length === 1) {
            map.setView(puntos[0], Math.max(map.getZoom(), 16));
        } else {
            map.fitBounds(L.latLngBounds(puntos), { padding: [40, 40], maxZoom: 16 });
        }
    }

    let mapaFitTimer = null;
    function ajustarVistaAFiltroDebounced() {
        if (mapaFitTimer) clearTimeout(mapaFitTimer);
        mapaFitTimer = setTimeout(ajustarVistaAFiltro, 400);
    }

    function popupHtml(row) {
        const hace = humanizeAge(row.llegada_aeropuerto);
        const mov = estadoMovimiento(row._speed);
        return `
            <div style="font-size:13px;min-width:180px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
                <div style="font-weight:900;color:#2b33ff;font-size:16px;margin-bottom:6px;">
                    Bus ${escapeHtml(row.interno || row.vehicle_id || "")}
                </div>
                <div style="margin-bottom:4px;"><b>${escapeHtml(row.itinerario || "")}</b></div>
                <div style="margin-bottom:4px;">Posición: <b>#${row._posGrupo ?? "-"}</b></div>
                <div style="margin-bottom:4px;">Llegada: <b>${escapeHtml(formatHora(row.llegada_aeropuerto))}</b></div>
                ${mov ? `<div style="margin-bottom:4px;"><span class="estado-pill ${mov.cls}">${mov.txt}</span></div>` : ""}
                <div style="color:#6b7280;font-size:12px;">${escapeHtml(hace)}</div>
            </div>
        `;
    }

    function fleetPopupHtml(p, interno) {
        const hace = humanizeAge(p.updated_at);
        const velocidad = (typeof p.speed === "number") ? `${p.speed} km/h` : "—";
        const mov = estadoMovimiento(p.speed);
        const titulo = interno ? `Bus ${interno}` : (p.plate || p.mid || "");
        return `
            <div style="font-size:13px;min-width:170px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
                <div style="font-weight:900;color:#4f46e5;font-size:15px;margin-bottom:2px;">
                    ${escapeHtml(titulo)}
                </div>
                ${interno && p.plate ? `<div style="margin-bottom:4px;color:#6b7280;font-size:12px;">${escapeHtml(p.plate)}</div>` : ""}
                <div style="margin-bottom:4px;">Velocidad: <b>${escapeHtml(velocidad)}</b> ${mov ? `<span class="estado-pill ${mov.cls}">${mov.txt}</span>` : ""}</div>
                <div style="margin-bottom:4px;">${escapeHtml(p.address || "")}</div>
                <div style="color:#6b7280;font-size:12px;">${escapeHtml(hace)}</div>
            </div>
        `;
    }

    // ============== Stats ==============
    function updateStats() {
        const total = rows.length;
        document.getElementById("statTotal").textContent = String(total);
        document.getElementById("miniTotal").textContent = String(total);
        document.getElementById("tabListasBadge").textContent = String(total);
    }

    // ============== Tabla y chips ==============
    // Orden de la fila: el turno y, si dos buses tienen el mismo, primero el que
    // llegó antes. Pasa con el bus metido a mano desde Control (GPS dañado): queda
    // con el mismo número del que llegó antes que él, porque el turno es un número
    // entero y los del servidor no se mueven. Sin esto el orden entre los dos
    // quedaba al azar de la base y podía cambiar de un minuto a otro.
    function ordenFila(a, b) {
        return (a.turno || 9999) - (b.turno || 9999) ||
            (Date.parse(a.llegada_aeropuerto) || 0) - (Date.parse(b.llegada_aeropuerto) || 0);
    }

    function renderChipsAndTable() {
        refrescarAvisoManual();
        const posicionesPorMid = mapaPosicionesPorMid();
        const grupos = {};
        rows.forEach(function (r) {
            const k = r.itinerario || "Sin itinerario";
            (grupos[k] = grupos[k] || []).push(r);
        });
        Object.values(grupos).forEach(function (arr) {
            // "turno" es el orden FIFO global (por hora real de llegada al
            // aeropuerto, con corroboración GPS); acá solo reordenamos cada
            // grupo por ese mismo criterio y numeramos 1..N DENTRO del grupo
            // (misma posición "por itinerario" que mostraba esta tabla antes).
            arr.sort(ordenFila);
            arr.forEach(function (r, idx) { r._posGrupo = idx + 1; });
        });

        const itins = Object.keys(grupos).sort();
        const total = rows.length;

        // Chips
        if (selectedItin && !itins.includes(selectedItin)) selectedItin = null;
        const chipsBox = document.getElementById("chips");
        const chipsHtml = [
            `<button type="button" class="chip ${selectedItin === null ? "active" : ""}" data-itin="">
                Todos<span class="chip-count">${total}</span>
            </button>`,
        ].concat(itins.map(function (itin) {
            return `<button type="button" class="chip ${selectedItin === itin ? "active" : ""}" data-itin="${escapeHtml(itin)}">
                ${escapeHtml(itin)}<span class="chip-count">${grupos[itin].length}</span>
            </button>`;
        })).join("");
        chipsBox.innerHTML = chipsHtml;
        chipsBox.querySelectorAll(".chip").forEach(function (btn) {
            btn.addEventListener("click", function () {
                const val = btn.getAttribute("data-itin");
                selectedItin = val ? val : null;
                renderChipsAndTable();
            });
        });

        // Tabla
        const visible = selectedItin === null ? itins : itins.filter(function (i) { return i === selectedItin; });
        const tablaBox = document.getElementById("tablaBox");
        if (!visible.length) {
            tablaBox.innerHTML = '<div class="loading">Sin buses en la geocerca</div>';
            return;
        }
        tablaBox.innerHTML = visible.map(function (itin) {
            const items = grupos[itin];
            const filas = items.map(function (r) {
                const hace = humanizeAge(r.llegada_aeropuerto);
                const fresca = posicionesPorMid[r.vehicle_id];
                const mov = estadoMovimiento(fresca ? fresca.speed : null);
                const puesto = puestoPorInterno(r.interno);
                return `
                    <tr class="bus-row" data-vehicle-id="${escapeHtml(r.vehicle_id || "")}" tabindex="0" role="button" aria-label="Asignar itinerario al bus ${escapeHtml(r.interno || "")}">
                        <td class="pos">${r._posGrupo ?? "-"}</td>
                        <td class="hora">${escapeHtml(formatHora(r.llegada_aeropuerto))}</td>
                        <td class="hace">${escapeHtml(hace)}</td>
                        <td class="interno">${escapeHtml(r.interno || "")}${etiquetaAMano(r)}</td>
                        <td>${escapeHtml(puesto || "—")}</td>
                        <td class="col-estado">
                            ${mov ? `<span class="estado-pill ${mov.cls}">${mov.txt}</span>` : '<span class="estado-vacio">—</span>'}
                            ${cambiosOk ? botonSacar(r) : `<button type="button" class="btn-icon-hide" data-action="ocultar"
                                data-vehicle-id="${escapeHtml(r.vehicle_id || "")}"
                                data-interno="${escapeHtml(r.interno || "")}"
                                data-llegada="${escapeHtml(r.llegada_aeropuerto || "")}"
                                title="Ocultar de la lista" aria-label="Ocultar bus ${escapeHtml(r.interno || "")} de la lista">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                    <path d="M3 3l18 18M10.58 10.58a2 2 0 002.83 2.83M9.88 4.6A9.77 9.77 0 0112 4.5c5 0 9 4.5 9 7.5a10.6 10.6 0 01-2.16 3.19M6.1 6.1C3.87 7.66 2 9.86 2 12c0 3 4 7.5 9 7.5 1.09 0 2.13-.2 3.09-.56"
                                        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                </svg>
                            </button>`}
                        </td>
                        <td>
                            <button type="button" class="btn-assign" data-action="assign" data-vehicle-id="${escapeHtml(r.vehicle_id || "")}">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                                    <path d="M12 5v14m-7-7h14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
                                </svg>
                                Asignar
                            </button>
                        </td>
                    </tr>
                `;
            }).join("");
            return `
                <div class="itin-group">
                    <div class="itin-head">
                        ${escapeHtml(itin)}
                        <span class="itin-count">${items.length}</span>
                    </div>
                    <table class="arrivals">
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Hora</th>
                                <th>Hace</th>
                                <th>Bus</th>
                                <th>Puesto</th>
                                <th>Estado</th>
                                <th>Acción</th>
                            </tr>
                        </thead>
                        <tbody>${filas}</tbody>
                    </table>
                </div>
            `;
        }).join("");

        // Click/tap en cualquier parte de la fila abre el modal de asignar.
        // Esto resuelve móviles donde la columna del botón está oculta.
        function abrirDesdeFila(tr) {
            const vid = tr.getAttribute("data-vehicle-id");
            if (!vid) return;
            const row = rows.find(function (r) { return r.vehicle_id === vid; });
            if (row) openAssignModal(row);
        }
        tablaBox.querySelectorAll("tr.bus-row").forEach(function (tr) {
            tr.addEventListener("click", function () { abrirDesdeFila(tr); });
            tr.addEventListener("keydown", function (ev) {
                if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    abrirDesdeFila(tr);
                }
            });
        });

        // v1.36.0: Sacar de la lista (con motivo). No abre la ventana de asignar.
        tablaBox.querySelectorAll('[data-action="sacar"]').forEach(function (btn) {
            btn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (GESTOR) return;
                abrirSacar(btn.getAttribute("data-interno"));
            });
        });

        // Ocultar de la lista: para casos donde Sonar todavía no refleja que el
        // bus ya no está esperando turno (ej. está andando lejos, sin GPS en el
        // aeropuerto, sin despacho nuevo). No cancela ni despacha nada -- solo
        // oculta ESE arribo puntual (vehicle_id + llegada_aeropuerto), así que
        // si el mismo bus vuelve a llegar de verdad más tarde, sí aparece.
        tablaBox.querySelectorAll('[data-action="ocultar"]').forEach(function (btn) {
            btn.addEventListener("click", async function (ev) {
                ev.stopPropagation();
                if (GESTOR) return; // v1.30.0: los gestores no ocultan
                const vid = btn.getAttribute("data-vehicle-id");
                const interno = btn.getAttribute("data-interno");
                const llegada = btn.getAttribute("data-llegada");
                if (!vid) return;
                const ok = await mostrarConfirmacion({
                    titulo: "Ocultar de la lista",
                    mensaje: "Esto solo lo quita de esta lista de espera -- no cancela ni despacha nada en Sonar. Si el bus vuelve a llegar de verdad, aparece de nuevo.",
                    detalle: `<div><strong>Bus:</strong> ${escapeHtml(interno || vid)}</div>`,
                    textoConfirmar: "Sí, ocultar",
                    textoCancelar: "Volver",
                    tipo: "warn",
                });
                if (!ok) return;

                btn.disabled = true;
                try {
                    const idOculto = claveOculto(vid, llegada);
                    const { error } = await client.from(cfg.TABLA_ENTURNAMIENTO_OCULTOS).upsert({
                        id: idOculto,
                        vehicle_id: vid,
                        interno: interno || null,
                        llegada_aeropuerto: llegada || null,
                        oculto_por: currentUser?.email || "unknown",
                    });
                    if (error) throw error;
                    ocultos.add(idOculto);
                    showToast("ok", "Bus ocultado de la lista");
                    cargarInicial();
                } catch (err) {
                    showToast("err", "Error: " + (err.message || err));
                    btn.disabled = false;
                }
            });
        });
    }

    // ============== Línea de turno (animada) ==============
    // Franja horizontal con el orden FIFO real (global, no por itinerario).
    // Reutiliza el mismo elemento DOM por bus entre renders y usa la técnica
    // FLIP para animar el reacomodo cuando cambia el orden, en vez de
    // redibujar todo de golpe.
    function renderTurnoLine() {
        const wrap = document.getElementById("turnoLine");
        if (!wrap) return;

        const ordenados = rows.slice().sort(ordenFila);

        const antes = {};
        Object.keys(turnoStopEls).forEach(function (vid) {
            antes[vid] = turnoStopEls[vid].getBoundingClientRect().left;
        });

        const idsNuevos = new Set(ordenados.map(function (r) { return r.vehicle_id; }));
        Object.keys(turnoStopEls).forEach(function (vid) {
            if (!idsNuevos.has(vid)) {
                turnoStopEls[vid].remove();
                delete turnoStopEls[vid];
            }
        });

        if (!ordenados.length) {
            wrap.innerHTML = '<div class="turno-empty">Sin buses en fila</div>';
            turnoStopEls = {};
            return;
        }
        if (wrap.querySelector(".turno-empty")) wrap.innerHTML = "";

        ordenados.forEach(function (row, idx) {
            const vid = row.vehicle_id;
            let el = turnoStopEls[vid];
            if (!el) {
                el = document.createElement("div");
                el.className = "turno-stop";
                el.innerHTML =
                    '<span class="turno-tag"></span>' +
                    '<span class="turno-badge"></span>' +
                    '<span class="turno-wait"></span>';
                el.addEventListener("click", function () {
                    const actual = rows.find(function (r) { return r.vehicle_id === vid; });
                    if (actual) openAssignModal(actual);
                });
                turnoStopEls[vid] = el;
            }
            el.classList.toggle("next", idx === 0);
            el.querySelector(".turno-tag").textContent = idx === 0 ? "Próximo" : "";
            el.querySelector(".turno-badge").textContent = row.interno || vid;
            el.querySelector(".turno-wait").textContent = humanizeAge(row.llegada_aeropuerto);
            el.title = row.itinerario || "";
            wrap.appendChild(el); // reinserta en el orden correcto (mueve si ya estaba)
        });

        // FLIP: aplicar la posición anterior como transform y soltarla para
        // que el navegador anime el desplazamiento al lugar nuevo.
        requestAnimationFrame(function () {
            Object.keys(turnoStopEls).forEach(function (vid) {
                const el = turnoStopEls[vid];
                const anteriorLeft = antes[vid];
                if (anteriorLeft == null) return; // elemento nuevo, sin animación de movimiento
                const nuevoLeft = el.getBoundingClientRect().left;
                const delta = anteriorLeft - nuevoLeft;
                if (Math.abs(delta) < 1) return;
                el.style.transition = "none";
                el.style.transform = `translateX(${delta}px)`;
                requestAnimationFrame(function () {
                    el.style.transition = "";
                    el.style.transform = "";
                });
            });
        });
    }

    // ============== Conductor del bus según el biométrico (v1.35.0, 13-dic-2026) ==============
    // Al abrir "Asignar" (y al escoger el bus en el despacho manual) se le pregunta a Supabase
    // (conductor_del_bus, solo lectura) quién va en el bus:
    // 1) el último que marcó ENTRADA en el biométrico con ese bus (cuando marca el siguiente, él toma el bus);
    // 2) si nadie ha marcado, el programado a esa hora; 3) si tampoco, el que tiene Sonar (solo se informa).
    // En 1 y 2 se despacha con ese conductor aunque Sonar tenga a otro o a nadie; si Sonar tenía a otro,
    // el despachador puede volver a él con "Usar el de Sonar". Si la consulta falla o tarda más de 4 s,
    // todo queda exactamente como antes.
    const CONDUCTOR_DEL_BUS_RPC = "conductor_del_bus";
    const CONDUCTOR_DEL_BUS_ESPERA_MS = 4000;
    let assignBioSeq = 0;
    let assignConfirmando = false;
    let assignRowActual = null;        // v1.37.0: el bus de la ventana (puede no estar en la lista del aeropuerto)
    let assignItinsActuales = null;    // v1.37.0: los itinerarios que mostró la ventana
    let assignOpcionesActuales = null; // v1.37.0: lo que mandó la pestaña Centro comercial (pasa al despacho manual)
    let manualItinsActuales = null;    // v1.37.0: los itinerarios del despacho manual (4504 / 4505 si viene del CC)
    let manualOpcionesActuales = null; // v1.40.0: el despacho manual abierto desde el centro comercial / Almacentro
    let manualBioSeq = 0;
    let manualBioAuto = "";
    let manualBioInterno = "";

    async function consultarConductorDelBus(interno) {
        const k = String(interno == null ? "" : interno).trim();
        if (!k) return { ok: false };
        try {
            const pedido = client.rpc(CONDUCTOR_DEL_BUS_RPC, { p_interno: k });
            const espera = new Promise(function (resolve) {
                setTimeout(function () {
                    resolve({ data: null, error: { message: "tardó demasiado" } });
                }, CONDUCTOR_DEL_BUS_ESPERA_MS);
            });
            const res = await Promise.race([pedido, espera]);
            if (res.error) return { ok: false, error: res.error.message || "consulta fallida" };
            const fila = Array.isArray(res.data) ? (res.data[0] || null) : (res.data || null);
            return { ok: true, fila: fila };
        } catch (err) {
            return { ok: false, error: (err && err.message) || "consulta fallida" };
        }
    }

    function horaCortaBio(ts) {
        const m = String(ts || "").match(/(\d{2}:\d{2})/);
        return m ? m[1] : "";
    }

    // Qué hacer y qué decir: { drId, nombre, tipo: ok | aviso | info, texto }.
    function leerConductorDelBus(res) {
        if (!res || !res.ok) {
            return { drId: "", nombre: "", tipo: "info", texto: "Biométrico: no se pudo consultar. Revise el conductor." };
        }
        const f = res.fila;
        if (!f) return { drId: "", nombre: "", tipo: "info", texto: "Biométrico: este bus no aparece en la consulta. Revise el conductor." };
        const nombre = String(f.nombre || "").trim();
        const drId = String(f.dr_id || "").trim();
        const turno = f.turno ? " (turno " + f.turno + ")" : "";
        const extras = String(f.aviso || "").split(". ").map(function (s) { return s.trim(); }).filter(function (s) {
            return s && !/^No está en Sonar/.test(s) && !/^Nadie ha marcado entrada/.test(s) &&
                !/^Nadie marcó ni está programado/.test(s) && !/^Sin conductor/.test(s);
        });
        const cola = extras.length ? " Ojo: " + extras.join(". ") + "." : "";
        if (f.segun === "marca") {
            if (!drId) {
                return { drId: "", nombre: nombre, tipo: "aviso",
                    texto: "Biométrico: " + (nombre || "el conductor") + " marcó entrada en este bus a las " + horaCortaBio(f.desde) +
                        turno + ", pero no está en Sonar: escoja el conductor a mano." + cola };
            }
            return { drId: drId, nombre: nombre, tipo: "ok",
                texto: "Biométrico: " + nombre + " marcó entrada en este bus a las " + horaCortaBio(f.desde) + turno + "." + cola };
        }
        if (f.segun === "programacion") {
            if (!drId) {
                return { drId: "", nombre: nombre, tipo: "aviso",
                    texto: "Biométrico: nadie ha marcado entrada en este bus. El programado es " + (nombre || "un conductor") + turno +
                        ", pero no está en Sonar: escoja el conductor a mano." + cola };
            }
            return { drId: drId, nombre: nombre, tipo: "aviso",
                texto: "Biométrico: nadie ha marcado entrada en este bus. Va el programado: " + nombre + turno +
                    ", entra a las " + horaCortaBio(f.desde) + "." + cola };
        }
        if (f.segun === "sonar") {
            return { drId: "", nombre: "", tipo: "info",
                texto: "Biométrico: nadie ha marcado ni hay programado a esta hora. Sonar tiene a " + (nombre || f.dr_id || "un conductor") + "." };
        }
        return { drId: "", nombre: "", tipo: "aviso", texto: "Biométrico: " + String(f.aviso || "sin conductor").replace(/\.$/, "") + "." };
    }

    function pintarNotaBio(el, nota) {
        if (!el) return;
        el.classList.remove("bio-cargando", "bio-ok", "bio-aviso", "bio-info");
        if (!nota) { el.hidden = true; el.textContent = ""; return; }
        el.classList.add(nota.tipo === "cargando" ? "bio-cargando" : "bio-" + nota.tipo);
        el.textContent = nota.texto;
        el.hidden = false;
    }

    // Pone el conductor con el que sale el despacho desde "Asignar" (o lo quita si no hay).
    function ponerConductorAsignar(drId, texto) {
        const estatico = document.getElementById("assignDriver");
        const sinConductor = document.getElementById("assignSinConductor");
        const boton = document.getElementById("assignSubmit");
        if (drId) {
            estatico.hidden = false;
            estatico.textContent = texto;
            sinConductor.hidden = true;
            boton.hidden = false;
        } else {
            estatico.hidden = true;
            sinConductor.hidden = false;
            boton.hidden = true;
        }
        boton.dataset.driverId = drId || "";
    }

    function conductorDelBusEnAsignar(row, drvSonar) {
        const seq = ++assignBioSeq;
        const nota = document.getElementById("assignBio");
        const volver = document.getElementById("assignUsarSonar");
        if (volver) volver.hidden = true;
        pintarNotaBio(nota, { tipo: "cargando", texto: "Biométrico: consultando quién va en el bus…" });
        pintarWaAsignar(null);   // v1.39.0
        consultarConductorDelBus(row.interno).then(function (res) {
            const modal = document.getElementById("assignModal");
            if (seq !== assignBioSeq || !modal || modal.hidden) return;
            const n = leerConductorDelBus(res);
            // v1.39.0: el WhatsApp del conductor que dice el biométrico (si su cédula tiene celular)
            if (n.drId) {
                const ced = cedulaDeDrId(n.drId), quienWa = conductorPorDrId(n.drId);
                if (ced) celularesDe([ced]).then(function (m) {
                    const modal2 = document.getElementById("assignModal");
                    if (seq !== assignBioSeq || !modal2 || modal2.hidden) return;
                    pintarWaAsignar(m[ced] ? { cel: m[ced], nombre: quienWa ? quienWa.nombre : n.nombre } : null);
                });
            }
            if (n.drId && n.drId === drvSonar) {
                n.texto += " Es el mismo que tiene Sonar.";
            } else if (n.drId && assignConfirmando) {
                n.tipo = "aviso";
                n.texto += " Llegó mientras confirmaba: no se cambió el conductor.";
            } else if (n.drId) {
                const quien = conductorPorDrId(n.drId);
                ponerConductorAsignar(n.drId, (quien ? quien.nombre : (n.nombre || "Conductor")) + " · ID " + n.drId);
                if (drvSonar) {
                    const deSonar = conductorPorDrId(drvSonar);
                    const nomSonar = deSonar ? deSonar.nombre : "ID " + drvSonar;
                    n.texto += " Se despacha con él (Sonar tenía a " + nomSonar + ").";
                    if (volver) {
                        volver.textContent = "Usar el de Sonar: " + nomSonar;
                        volver.dataset.driverId = drvSonar;
                        volver.dataset.texto = deSonar ? (deSonar.nombre + " · ID " + drvSonar) : drvSonar;
                        volver.hidden = false;
                    }
                } else {
                    n.texto += " Se despacha con él (Sonar no tenía a nadie).";
                }
            }
            pintarNotaBio(nota, n);
        });
    }

    // Despacho manual: solo escribe el conductor si el campo está vacío o lo llenó la app.
    function conductorDelBusEnManual(v) {
        const nota = document.getElementById("manualBio");
        const interno = v && v.interno != null ? String(v.interno).trim() : "";
        const inputCond = document.getElementById("manualConductor");
        // Si el conductor lo había puesto la app para otro bus, se quita: no se queda el del bus anterior.
        function quitarElDeLaApp() {
            if (manualBioAuto && inputCond.value.trim() === manualBioAuto) {
                inputCond.value = "";
                actualizarCamposConductor();
            }
            manualBioAuto = "";
        }
        if (!interno) {
            manualBioSeq++;
            manualBioInterno = "";
            quitarElDeLaApp();
            pintarNotaBio(nota, null);
            return;
        }
        if (interno === manualBioInterno) return;   // ya se preguntó por este bus
        manualBioInterno = interno;
        const seq = ++manualBioSeq;
        quitarElDeLaApp();
        const antes = inputCond.value.trim();
        const puedeEscribir = !antes;
        pintarNotaBio(nota, { tipo: "cargando", texto: "Biométrico: consultando quién va en el bus…" });
        consultarConductorDelBus(interno).then(function (res) {
            const modal = document.getElementById("manualModal");
            if (seq !== manualBioSeq || !modal || modal.hidden) return;
            const n = leerConductorDelBus(res);
            if (n.drId) {
                const c = conductorPorDrId(n.drId);
                const actual = inputCond.value.trim();
                const idActual = document.getElementById("manualDriverId").value.trim();
                if (idActual === n.drId) {
                    n.texto += " Quedó escogido.";
                } else if (!c) {
                    n.tipo = "aviso";
                    n.texto += " No está en la lista de conductores de esta app (ID " + n.drId + "): escójalo a mano.";
                } else if (puedeEscribir && actual === antes) {
                    inputCond.value = c.nombre;
                    manualBioAuto = c.nombre;
                    actualizarCamposConductor();
                    n.texto += " Quedó escogido.";
                } else {
                    n.tipo = "aviso";
                    n.texto += " Usted escribió otro conductor.";
                }
            }
            pintarNotaBio(nota, n);
        });
    }

    // ============== Modal asignar itinerario ==============

    // El conductor del despacho.
    //
    // El número que trae la fila (driver_id) es el ID del conductor EN SONAR,
    // no la cédula, aunque se le parezca: el 735 sale con 61254297 y ese es el
    // ID. Con la lista de conductores se traduce a nombre, para que el
    // despachador vea a quién está despachando y no un número pelado.
    // v1.39.0 (17-dic-2026): el WhatsApp del conductor. Los celulares son los MISMOS a los que el biométrico manda el
    // comprobante (tabla contactos_whatsapp, por cédula). La cédula sale de la hoja de conductores (dr_id de Sonar).
    // Solo se piden las cédulas que hacen falta y se guardan 10 min. El enlace abre WhatsApp Web en el computador y
    // WhatsApp en el celular: ahí se le escribe o se le llama.
    const CONTACTOS_WA_TABLA = "contactos_whatsapp";
    const CONTACTOS_WA_MS = 10 * 60000;
    const contactosWa = {};             // cédula sin ceros adelante -> { cel, en }
    const ICONO_WA = '<svg class="ico-wa" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>';

    function soloDigitos(x) {
        return String(x == null ? "" : x).replace(/\D/g, "");
    }

    function claveCedula(x) {
        return soloDigitos(x).replace(/^0+/, "");
    }

    function cedulaDeDrId(drId) {
        const c = conductorPorDrId(drId);
        return c ? soloDigitos(c.cedula) : "";
    }

    // { cédula como llegó -> celular } de las que tienen celular
    async function celularesDe(cedulas) {
        const salida = {};
        if (GESTOR || !Array.isArray(cedulas)) return salida;
        const ahora = Date.now();
        const faltan = [];
        cedulas.forEach(function (c) {
            const k = claveCedula(c);
            if (!k || faltan.indexOf(k) >= 0) return;
            if (!(contactosWa[k] && ahora - contactosWa[k].en < CONTACTOS_WA_MS)) faltan.push(k);
        });
        if (faltan.length) {
            // la cédula puede venir con o sin ceros adelante: se pregunta por las dos formas
            const variantes = [];
            faltan.forEach(function (k) { variantes.push(k); variantes.push("0" + k); variantes.push("00" + k); });
            try {
                const { data, error } = await client.from(CONTACTOS_WA_TABLA).select("dni,celular").in("dni", variantes);
                if (!error) {
                    faltan.forEach(function (k) { contactosWa[k] = { cel: "", en: ahora }; });
                    (data || []).forEach(function (r) {
                        const k = claveCedula(r.dni), cel = soloDigitos(r.celular);
                        if (k && cel.length >= 10) contactosWa[k] = { cel: cel, en: ahora };
                    });
                }
            } catch (_) { /* sin conexión: se vuelve a intentar la próxima vez */ }
        }
        cedulas.forEach(function (c) {
            const k = claveCedula(c);
            if (k && contactosWa[k] && contactosWa[k].cel) salida[c] = contactosWa[k].cel;
        });
        return salida;
    }

    function enlaceWhatsapp(cel) {
        let n = soloDigitos(cel);
        if (n.length === 10) n = "57" + n;
        if (n.length < 11) return "";
        const esCelular = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
        return esCelular ? "https://wa.me/" + n : "https://web.whatsapp.com/send?phone=" + n;
    }

    // en la ventana Asignar: el WhatsApp del conductor que dice el biométrico
    function pintarWaAsignar(x) {
        const el = document.getElementById("assignWa");
        if (!el) return;
        const url = x && x.cel ? enlaceWhatsapp(x.cel) : "";
        if (!url) { el.hidden = true; el.innerHTML = ""; return; }
        el.innerHTML = '<a class="wa-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' + ICONO_WA +
            "<span>WhatsApp de " + escapeHtml(x.nombre || "el conductor") + "</span></a>";
        el.hidden = false;
    }

    function conductorPorDrId(drId) {
        const d = String(drId == null ? "" : drId).trim();
        if (!d) return null;
        return conductores.find(function (c) {
            return String(c.dr_id || "").trim() === d;
        }) || null;
    }

    function openAssignModal(row, opciones) {
        if (GESTOR) return; // v1.30.0: los gestores no despachan
        const modal = document.getElementById("assignModal");
        assignRowActual = row;
        assignOpcionesActuales = opciones && Array.isArray(opciones.itins) ? opciones : null;
        document.getElementById("assignBus").textContent = row.interno || row.vehicle_id || "—";

        // --- Conductor -------------------------------------------------
        // El número que trae la fila (driver_id) es el ID del conductor EN
        // SONAR, no la cédula, aunque se le parezca: el 735 sale con 61254297
        // y ese es el ID. Con la hoja de conductores se traduce a nombre, para
        // que el despachador vea a quién despacha y no un número pelado.
        //
        // Si Sonar no sabe quién va manejando (el conductor no se conectó en
        // el equipo del bus), desde aquí NO se despacha: se manda al despacho
        // manual, que es donde se escoge el conductor a mano.
        // Ojo con el "0": Sonar dice 0 cuando nadie se conectó. Nuestra fila ya
        // lo deja vacío, pero el 0 es justo lo que se coló 116 veces en los
        // despachos por la tabla vieja, donde sí llegaba como texto "0".
        let drvFila = String(row.driver_id || "").trim();
        if (drvFila === "0") drvFila = "";
        const quien = conductorPorDrId(drvFila);
        const estatico = document.getElementById("assignDriver");
        const sinConductor = document.getElementById("assignSinConductor");
        const botonAsignar = document.getElementById("assignSubmit");
        if (drvFila) {
            estatico.hidden = false;
            estatico.textContent = quien ? (quien.nombre + " · ID " + drvFila) : drvFila;
            sinConductor.hidden = true;
            botonAsignar.hidden = false;
        } else {
            estatico.hidden = true;
            sinConductor.hidden = false;
            botonAsignar.hidden = true;   // sin conductor no hay nada que asignar
        }
        // El botón de abajo necesita saber de qué bus se trata.
        document.getElementById("assignIrManual").dataset.interno =
            String(row.interno || "");

        const select = document.getElementById("assignItin");
        const EXCLUIDOS = ["4413", "3385"]; // Aeropuerto-Exposiciones, Aeropuerto-San Diego-Tunel
        // v1.37.0: desde la pestaña Centro comercial llegan sus propios itinerarios (4504 / 4505)
        const itins = assignOpcionesActuales ? assignOpcionesActuales.itins : (cfg.ITINERARIOS || []).filter(function (i) {
            return i.grupo === "AEROPUERTO" && !EXCLUIDOS.includes(i.id);
        });
        assignItinsActuales = itins;
        select.innerHTML =
            '<option value="">— Seleccionar itinerario —</option>' +
            itins.map(function (i) {
                return `<option value="${escapeHtml(i.id)}">${escapeHtml(i.etiqueta || i.nombre)}</option>`;
            }).join("");
        // Preseleccionar si el itinerario actual del bus coincide con alguno conocido
        const match = itins.find(function (i) { return i.nombre === row.itinerario; });
        if (match) select.value = match.id;
        if (assignOpcionesActuales && assignOpcionesActuales.elegido) select.value = assignOpcionesActuales.elegido;
        pintarItinFijo(select);   // v1.39.0
        document.getElementById("assignObs").value = (assignOpcionesActuales && assignOpcionesActuales.obs) || "";
        document.getElementById("assignError").hidden = true;
        document.getElementById("assignSubmit").dataset.vehicleId = row.vehicle_id || "";
        document.getElementById("assignSubmit").dataset.driverId = drvFila;
        modal.hidden = false;
        conductorDelBusEnAsignar(row, drvFila);   // v1.35.0: el del biométrico, si lo hay
    }

    // v1.39.0 (17-dic-2026): desde el centro comercial la ventana dice de una vez con qué itinerario sale (el de la
    // bahía donde está el bus). "Usar otro itinerario de subida" muestra la lista, que trae SOLO los de subida (los
    // manda la pestaña). Desde las otras pestañas todo sigue igual: la lista de siempre.
    function pintarItinFijo(select) {
        const caja = document.getElementById("assignItinFijo");
        if (!caja) return;
        const op = assignOpcionesActuales;
        const elegido = op && op.elegido
            ? (assignItinsActuales || []).find(function (i) { return i.id === op.elegido; }) : null;
        if (!elegido) {
            caja.hidden = true;
            caja.innerHTML = "";
            select.hidden = false;
            return;
        }
        caja.innerHTML =
            '<div class="itin-fijo-sale">Sale con <b>' + escapeHtml(elegido.nombre) + "</b></div>" +    // v1.39.0: el nombre, sin el número
            (op.porQue ? '<div class="itin-fijo-por">' + escapeHtml(op.porQue) + "</div>" : "") +
            (op.datos ? '<div class="itin-fijo-datos">' + escapeHtml(op.datos) + "</div>" : "") +
            '<button type="button" class="btn btn-ghost itin-fijo-otro" id="assignItinOtro">Usar otro itinerario de subida</button>';
        caja.hidden = false;
        select.hidden = true;
        document.getElementById("assignItinOtro").onclick = function () {
            caja.hidden = true;
            select.hidden = false;
            select.focus();
        };
    }

    function closeAssignModal() {
        document.getElementById("assignModal").hidden = true;
    }

    async function submitAssign(ev) {
        ev.preventDefault();
        const submitBtn = document.getElementById("assignSubmit");
        const errorBox = document.getElementById("assignError");
        const mId = submitBtn.dataset.vehicleId;
        const drvId = String(submitBtn.dataset.driverId || "").trim();
        const itinerary = document.getElementById("assignItin").value;
        const observaciones = document.getElementById("assignObs").value.trim();

        if (!mId) {
            errorBox.textContent = "Falta el ID del bus.";
            errorBox.hidden = false;
            return;
        }
        if (!itinerary) {
            errorBox.textContent = "Selecciona un itinerario.";
            errorBox.hidden = false;
            return;
        }
        if (!drvId) {
            errorBox.textContent = "Este bus no trae conductor. Use Despacho manual.";
            errorBox.hidden = false;
            return;
        }

        // Datos del bus seleccionado (para guardar en despachos_realizados)
        const row = rows.find(function (r) { return r.vehicle_id === mId; }) ||
            (assignRowActual && assignRowActual.vehicle_id === mId ? assignRowActual : null);
        const itinObj = (assignItinsActuales || []).find(function (i) { return i.id === itinerary; }) ||
            (cfg.ITINERARIOS || []).find(function (i) { return i.id === itinerary; });

        // Confirmación previa al envío a Sonar
        const resuelto = conductorPorDrId(drvId);
        const driverNombre = resuelto
            ? (resuelto.nombre + " · ID " + drvId)
            : (document.getElementById("assignDriver")?.textContent || drvId || "—");
        const detalleHtml = `
            <div><strong>Bus:</strong> ${escapeHtml(row?.interno || mId)}</div>
            <div><strong>Conductor:</strong> ${escapeHtml(driverNombre)}</div>
            <div><strong>Itinerario:</strong> ${escapeHtml(itinObj?.nombre || itinerary)}</div>
            ${observaciones ? `<div><strong>Observación:</strong> ${escapeHtml(observaciones)}</div>` : ""}
        `;
        assignConfirmando = true;
        const okDespachar = await mostrarConfirmacion({
            titulo: "Confirmar despacho",
            mensaje: "Se enviará la orden a Sonar y quedará registrada en Despachos realizados.",
            detalle: detalleHtml,
            textoConfirmar: "Sí, despachar",
            textoCancelar: "Revisar",
            tipo: "info",
        });
        assignConfirmando = false;
        if (!okDespachar) return;

        errorBox.hidden = true;
        submitBtn.disabled = true;
        submitBtn.textContent = "Enviando...";

        try {
            const resp = await fetch(cfg.SONAR_DISPATCH_URL, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    apikey: cfg.SUPABASE_ANON_KEY,
                    Authorization: "Bearer " + cfg.SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({ mId, itinerary, drvId, observaciones }),
            });
            const data = await resp.json().catch(function () { return {}; });
            if (!resp.ok || data.success === false) {
                throw new Error(data.message || data.error || ("HTTP " + resp.status));
            }

            const regId = data?.data?.regId || "";
            // Guardar despacho en tabla despachos_realizados (si tenemos regId)
            if (regId) {
                try {
                    const { error } = await client.from(cfg.TABLA_REALIZADOS).insert({
                        reg_id: regId,
                        vehicle_id: mId,
                        interno: row?.interno || mId,
                        placa: "",
                        itinerario_id: itinerary,
                        itinerario: itinObj?.nombre || "",
                        driver_id: drvId,
                        observaciones: observaciones,
                        pasajeros: 0,
                        created_by: currentUser?.id || null,
                    });
                    if (error) console.warn("Insert despachos_realizados falló:", error);
                } catch (e) {
                    console.warn("No se pudo guardar el despacho local:", e);
                }
            }

            closeAssignModal();
            showToast("ok", `Despacho asignado${regId ? " · regId: " + regId : ""}`);
            if (window.CentroComercial && window.CentroComercial.despachado) window.CentroComercial.despachado();
        } catch (err) {
            errorBox.textContent = "Error: " + (err.message || String(err));
            errorBox.hidden = false;
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = "Asignar";
        }
    }

    function initModal() {
        const modal = document.getElementById("assignModal");
        modal.querySelectorAll("[data-close]").forEach(function (btn) {
            btn.addEventListener("click", closeAssignModal);
        });
        modal.addEventListener("click", function (ev) {
            if (ev.target === modal) closeAssignModal();
        });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !modal.hidden) closeAssignModal();
        });
        document.getElementById("assignForm").addEventListener("submit", submitAssign);

        // Botón "Ir a despacho manual": cierra este modal y abre el otro ya
        // con el bus puesto, para no volver a escribirlo. Los dos ofrecen los
        // mismos tres itinerarios del aeropuerto, así que no se pierde nada.
        const irManual = document.getElementById("assignIrManual");
        if (irManual) {
            irManual.addEventListener("click", async function () {
                const interno = irManual.dataset.interno || "";
                const opcionesCc = assignOpcionesActuales;   // v1.37.0: si viene del centro comercial, 4504 / 4505
                closeAssignModal();
                const tareas = [];
                if (!vehiculos.length) tareas.push(cargarVehiculos());
                if (!conductores.length) tareas.push(cargarConductores());
                if (tareas.length) await Promise.all(tareas);
                abrirManualModal(opcionesCc);
                if (interno) {
                    document.getElementById("manualInterno").value = interno;
                    actualizarCamposVehiculo();
                    // El foco va al conductor, que es lo único que falta.
                    document.getElementById("manualConductor").focus();
                }
            });
        }
        // v1.35.0: volver al conductor que tiene Sonar si el despachador no está de acuerdo con el biométrico.
        const usarSonar = document.getElementById("assignUsarSonar");
        if (usarSonar) {
            usarSonar.addEventListener("click", function () {
                assignBioSeq++;   // cualquier respuesta pendiente ya no cambia nada
                ponerConductorAsignar(usarSonar.dataset.driverId || "", usarSonar.dataset.texto || "");
                usarSonar.hidden = true;
                pintarNotaBio(document.getElementById("assignBio"),
                    { tipo: "aviso", texto: "Se despacha con el conductor que tiene Sonar, como usted lo escogió." });
            });
        }
    }

    // ============== Toast ==============
    let toastTimer = null;
    function showToast(kind, msg) {
        const toast = document.getElementById("toast");
        toast.className = "toast toast-" + kind;
        toast.textContent = "";
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("width", "18");
        icon.setAttribute("height", "18");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("fill", "none");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "2.5");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        path.setAttribute("d", kind === "ok" ? "M5 13l4 4L19 7" : "M12 9v4m0 4h.01M12 3a9 9 0 100 18 9 9 0 000-18z");
        icon.appendChild(path);
        toast.appendChild(icon);
        toast.appendChild(document.createTextNode(msg));
        toast.hidden = false;
        requestAnimationFrame(function () { toast.classList.add("show"); });
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove("show");
            setTimeout(function () { toast.hidden = true; }, 250);
        }, 4500);
    }

    // ============== Modal de confirmación ==============
    function mostrarConfirmacion(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            const modal = document.getElementById("confirmModal");
            const titleEl = document.getElementById("confirmTitle");
            const msgEl = document.getElementById("confirmMessage");
            const detailEl = document.getElementById("confirmDetail");
            const iconEl = document.getElementById("confirmIcon");
            const btnOk = document.getElementById("confirmAccept");
            const btnCancel = document.getElementById("confirmCancel");
            if (!modal) {
                // Fallback si por alguna razón no está montado
                resolve(window.confirm(opts.mensaje || "¿Confirmar?"));
                return;
            }

            titleEl.textContent = opts.titulo || "¿Confirmar acción?";
            msgEl.textContent = opts.mensaje || "Esta acción se realizará a continuación.";

            if (opts.detalle) {
                detailEl.innerHTML = opts.detalle;
                detailEl.hidden = false;
            } else {
                detailEl.innerHTML = "";
                detailEl.hidden = true;
            }

            const tipo = opts.tipo || "warn"; // warn | danger | info
            iconEl.className = "confirm-icon confirm-icon-" + tipo;

            btnOk.textContent = opts.textoConfirmar || "Confirmar";
            btnCancel.textContent = opts.textoCancelar || "Cancelar";
            btnOk.className = "btn " + (tipo === "danger" ? "btn-danger" : "btn-primary");

            function cerrar(valor) {
                modal.hidden = true;
                btnOk.removeEventListener("click", onOk);
                btnCancel.removeEventListener("click", onCancel);
                modal.removeEventListener("click", onBackdrop);
                document.removeEventListener("keydown", onKey);
                resolve(valor);
            }
            function onOk() { cerrar(true); }
            function onCancel() { cerrar(false); }
            function onBackdrop(ev) { if (ev.target === modal) cerrar(false); }
            function onKey(ev) {
                if (ev.key === "Escape") cerrar(false);
                if (ev.key === "Enter") cerrar(true);
            }

            btnOk.addEventListener("click", onOk);
            btnCancel.addEventListener("click", onCancel);
            modal.addEventListener("click", onBackdrop);
            document.addEventListener("keydown", onKey);

            modal.hidden = false;
            setTimeout(function () { btnOk.focus(); }, 50);
        });
    }

    // ============== Utilidades ==============
    function escapeHtml(s) {
        return String(s == null ? "" : s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatHora(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    }

    function humanizeAge(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (isNaN(d.getTime())) return "";
        const mins = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
        if (mins < 60) return `hace ${mins} min`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return `hace ${h} h ${m} min`;
    }

    function setConnection(state) {
        const el = document.getElementById("connection");
        el.className = "badge";
        if (state === "ok") {
            el.classList.add("badge-ok");
            el.textContent = "En vivo";
        } else if (state === "offline") {
            el.classList.add("badge-err");
            el.textContent = "Sin internet";
        } else if (state === "err") {
            el.classList.add("badge-err");
            el.textContent = "Sin conexión";
        } else if (state === "reconnecting") {
            el.classList.add("badge-warn");
            el.textContent = "Reconectando...";
        } else {
            el.classList.add("badge-warn");
            el.textContent = "Conectando...";
        }
    }

    function setLastUpdate() {
        document.getElementById("lastUpdate").textContent = new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
    }

    // ============== Despachos ==============
    function despachoIsoUtc(d) {
        // Sonar devuelve initDate/initTime en HORA LOCAL COLOMBIA (UTC-5),
        // a pesar de que su campo se llame "UTC_datetime". Marcamos -05:00
        // para que JS lo interprete bien sin importar la zona del navegador.
        const date = String(d.initDate || "").trim();
        const time = String(d.initTime || "").trim();
        if (!date) return null;
        const t = time || "00:00:00";
        return `${date}T${t}-05:00`;
    }

    function despachoEstado(d) {
        // lcanceled / lcanceledbyuser → cancelado
        // lrunning="true" → activo en ruta
        // lclose="true" + no cancelado → completado
        const canceled = String(d.lcanceled).toLowerCase() === "true" || String(d.lcanceledbyuser).toLowerCase() === "true";
        const running = String(d.lrunning).toLowerCase() === "true";
        const closed = String(d.lclose).toLowerCase() === "true";
        if (canceled) return { txt: "CANCELADO", cls: "cancelado" };
        if (running) return { txt: "EN RUTA", cls: "activo" };
        if (closed) return { txt: "COMPLETADO", cls: "listo" };
        return { txt: "PENDIENTE", cls: "espera" };
    }

    async function cargarDespachos() {
        if (GESTOR) return; // v1.30.0
        if (despachosLoading) return;
        if (!navigator.onLine) {
            document.getElementById("despachosBox").innerHTML =
                '<div class="loading">Sin conexión. Conéctate a internet para ver despachos.</div>';
            return;
        }
        despachosLoading = true;
        const box = document.getElementById("despachosBox");
        const subtitle = document.getElementById("despachosSubtitle");
        if (subtitle) subtitle.textContent = "Cargando últimas " + cfg.DESPACHOS_LOOKBACK_HORAS + " horas...";
        try {
            const ahora = new Date();
            const inicio = new Date(ahora.getTime() - (cfg.DESPACHOS_LOOKBACK_HORAS || 5) * 60 * 60 * 1000);
            const resp = await fetch(cfg.SONAR_DESPACHOS_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    fecha_inicio: inicio.toISOString(),
                    fecha_fin: ahora.toISOString(),
                }),
            });
            const data = await resp.json();
            if (!resp.ok || !data.success) {
                throw new Error(data.message || "Error " + resp.status);
            }
            despachos = (data.despachos || []).slice();
            // Ordenar por hora desc (más reciente arriba)
            despachos.sort(function (a, b) {
                const ta = despachoIsoUtc(a) || "";
                const tb = despachoIsoUtc(b) || "";
                return tb.localeCompare(ta);
            });
            renderDespachos();
        } catch (err) {
            console.error(err);
            box.innerHTML = `<div class="loading">Error: ${escapeHtml(err.message || String(err))}</div>`;
            if (subtitle) subtitle.textContent = "Error al cargar";
        } finally {
            despachosLoading = false;
        }
    }

    function normalizarItinerario(s) {
        return String(s || "")
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "") // quita tildes
            .toLowerCase()
            .trim();
    }


    function renderDespachos() {
        const box = document.getElementById("despachosBox");
        const subtitle = document.getElementById("despachosSubtitle");
        const badge = document.getElementById("tabDespachosBadge");

        // Filtro por lista blanca de itinerarios (config.js)
        const permitidos = new Set((cfg.DESPACHOS_ITINERARIOS_PERMITIDOS || []).map(normalizarItinerario));
        const despachosFiltrados = permitidos.size
            ? despachos.filter(function (d) { return permitidos.has(normalizarItinerario(d.itDesc)); })
            : despachos;

        const visibles = despachosFiltroActivos
            ? despachosFiltrados.filter(function (d) {
                  const canceled = String(d.lcanceled).toLowerCase() === "true" || String(d.lcanceledbyuser).toLowerCase() === "true";
                  return !canceled;
              })
            : despachosFiltrados;

        if (badge) badge.textContent = String(visibles.length);

        if (subtitle) {
            const totalSinFiltro = despachos.length;
            const totalFiltrado = despachosFiltrados.length;
            const partes = [`${visibles.length} mostrados`];
            if (despachosFiltroActivos) partes.push(`${totalFiltrado} totales del itinerario`);
            if (permitidos.size) partes.push(`${totalSinFiltro} despachos totales`);
            partes.push(`últimas ${cfg.DESPACHOS_LOOKBACK_HORAS} h`);
            subtitle.textContent = partes.join(" · ");
        }

        if (!visibles.length) {
            box.innerHTML = '<div class="loading">No hay despachos en este rango</div>';
            return;
        }

        const filas = visibles.map(function (d) {
            const iso = despachoIsoUtc(d);
            const hora = iso ? formatHora(iso) : (d.initTime || "");
            const hace = iso ? humanizeAge(iso) : "";
            const estado = despachoEstado(d);
            return `
                <tr>
                    <td class="hora">${escapeHtml(hora)}</td>
                    <td class="hace">${escapeHtml(hace)}</td>
                    <td class="interno">
                        ${escapeHtml(d.mDesc || d.interno || "")}
                        <span class="placa-tag">${escapeHtml(d.mPlaca || d.placa || "")}</span>
                    </td>
                    <td>${escapeHtml(d.itDesc || "")}</td>
                    <td class="conductor-cell" title="${escapeHtml(d.drName || "")}">${escapeHtml(d.drName || "—")}</td>
                    <td><span class="estado-pill ${estado.cls}">${estado.txt}</span></td>
                </tr>
            `;
        }).join("");

        box.innerHTML = `
            <table class="arrivals">
                <thead>
                    <tr>
                        <th>Hora</th>
                        <th>Hace</th>
                        <th>Bus</th>
                        <th>Itinerario</th>
                        <th>Conductor</th>
                        <th>Estado</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;
    }

    // ============== Vuelos (vuelos_mde) ==============
    function vueloTimestamp(v) {
        if (v.operation_time) {
            const t = new Date(v.operation_time).getTime();
            if (!isNaN(t)) return t;
        }
        if (v.fecha) {
            const hora = String(v.hora || "00:00").trim();
            const horaCompleta = hora.length === 5 ? hora + ":00" : hora;
            const t = new Date(`${v.fecha}T${horaCompleta}`).getTime();
            if (!isNaN(t)) return t;
        }
        return Infinity; // sin hora conocida: al final
    }

    function vueloHora(v) {
        const ts = vueloTimestamp(v);
        if (ts === Infinity) return v.hora || "—";
        return new Date(ts).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
    }

    // Códigos reales vistos en vuelos_mde.estado_code (más confiable que
    // matchear el texto de "estado", que trae tildes).
    const VUELO_ESTADO_CLASES = {
        OT: "listo",     // A tiempo
        LD: "listo",     // Aterrizó
        DP: "listo",     // Salió
        BD: "activo",    // Abordando
        ER: "activo",    // En ruta
        LC: "activo",    // Último llamado
        CL: "activo",    // Cerrado (gate cerrado, a punto de salir)
        DL: "espera",    // Demorado
        CN: "cancelado", // Cancelado
        PR: "cancelado", // Programado (gris neutro: todavía no hay novedad)
    };

    function vueloEstadoPill(v) {
        const code = String(v.estado_code || "").toUpperCase();
        const cls = VUELO_ESTADO_CLASES[code] || "cancelado";
        return { txt: v.estado || v.estado_code || "—", cls: cls };
    }

    // Ventana alrededor de "ahora": vuelos recién aterrizados (todavía relevantes
    // para el despacho de buses) hasta un par de horas adelante. Se recalcula en
    // cada carga, así que se va moviendo sola con el reloj.
    const VUELOS_VENTANA_ATRAS_MS = 60 * 60 * 1000; // 1h hacia atrás
    const VUELOS_VENTANA_ADELANTE_MS = 2 * 60 * 60 * 1000; // 2h hacia adelante
    // v1.29.0: un vuelo que ya tiene pasajeros anotados se sigue viendo hasta 4 h después de llegar
    // (la gente sale ~25 min después de aterrizar y el bus se despacha más tarde).
    const VUELOS_CON_PASAJEROS_ATRAS_MS = 4 * 60 * 60 * 1000;
    const RPC_PASAJEROS_VUELOS = cfg.RPC_PASAJEROS_VUELOS || "vuelos_gestor_por_vuelo";
    // Para decir si el bus ya salió: un despacho de bajada del mismo bus entre 1 h antes y 1 h 30 después de anotar
    // (la misma regla que usa la app del Personal).
    const BUS_SALIO_ANTES_MS = 60 * 60 * 1000;
    const BUS_SALE_DESPUES_MS = 90 * 60 * 1000;
    const DESTINO_BAJADA = { "4501": "Terminal Norte", "4503": "Nutibara", "4507": "Almacentro", "4413": "Exposiciones", "3385": "San Diego" };

    function fechaLocalStr(d) {
        return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }

    function claveVuelo(fecha, vuelo) {
        return String(fecha || "").slice(0, 10) + "|" + String(vuelo || "").trim().toUpperCase();
    }

    function pasajerosDe(v) {
        return vuelosPasajeros[claveVuelo(v.fecha, v.vuelo)] || [];
    }

    // Lo anotado por los gestores en esos días. Nunca hace caer la pestaña: si la base no lo trae, la tabla de
    // vuelos sale igual que antes y se avisa en el subtítulo.
    async function cargarPasajerosVuelos(fechas) {
        try {
            let data;
            if (GESTOR) {
                // v1.30.0: el gestor no tiene sesión: lo anotado le llega en el tablero de los gestores
                const tb = await cargarTableroGestor(false);
                if (!tb) throw new Error("Sin el tablero de los gestores");
                const quiero = new Set(fechas);
                data = (tb.registros || []).filter(function (r) { return quiero.has(String(r.fecha || "").slice(0, 10)); });
            } else {
                const res = await client.rpc(RPC_PASAJEROS_VUELOS, { p_fechas: fechas });
                if (res.error) throw res.error;
                data = res.data;
            }
            const mapa = {};
            (Array.isArray(data) ? data : []).forEach(function (r) {
                const n = Number(r.pasajeros) || 0;
                if (!r.vuelo || !r.interno || n <= 0) return;
                const k = claveVuelo(r.fecha, r.vuelo);
                (mapa[k] = mapa[k] || []).push({ interno: String(r.interno), pasajeros: n, anotado_en: r.anotado_en });
            });
            vuelosPasajeros = mapa;
            vuelosPasajerosOk = true;
        } catch (err) {
            console.warn("Pasajeros de los gestores no disponibles:", err);
            vuelosPasajeros = {};
            vuelosPasajerosOk = false;
        }
    }

    const ITINERARIOS_BAJAN = new Set((cfg.ITINERARIOS || [])
        .filter(function (i) { return i.grupo === "AEROPUERTO"; })
        .map(function (i) { return String(i.id); }));
    const NOMBRES_BAJAN = new Set((cfg.ITINERARIOS || [])
        .filter(function (i) { return i.grupo === "AEROPUERTO"; })
        .map(function (i) { return normalizarItinerario(i.nombre); }));

    // ¿Ese bus ya salió con los pasajeros anotados a esa hora? Busca su despacho de bajada en Realizados; si no, si
    // está en la fila del aeropuerto.
    function estadoBusVuelo(interno, anotadoEn) {
        const n = soloNumeroBus(interno);
        const t = new Date(anotadoEn).getTime();
        let mejor = null;
        if (!isNaN(t)) {
            realizados.forEach(function (r) {
                if (canceladoDeVerdad(r) || soloNumeroBus(r.interno) !== n) return;
                const baja = ITINERARIOS_BAJAN.has(String(r.itinerario_id || "")) ||
                    NOMBRES_BAJAN.has(normalizarItinerario(r.itinerario));
                if (!baja) return;
                const s = new Date(r.created_at).getTime();
                if (isNaN(s) || s < t - BUS_SALIO_ANTES_MS || s > t + BUS_SALE_DESPUES_MS) return;
                if (!mejor || Math.abs(s - t) < Math.abs(mejor.s - t)) mejor = { s: s, r: r };
            });
        }
        if (mejor) {
            const destino = DESTINO_BAJADA[String(mejor.r.itinerario_id || "")];
            const hora = new Date(mejor.s).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
            return { cls: "salio", txt: "salió " + hora + (destino ? " a " + destino : "") };
        }
        const enFila = rows.find(function (r) { return soloNumeroBus(r.interno) === n; });
        if (enFila) return { cls: "fila", txt: enFila.turno ? "en la fila · turno " + enFila.turno : "en la fila" };
        return { cls: "espera", txt: "sin despacho" };
    }

    // Celda "Pasajeros": el total del vuelo y, debajo, cada bus con lo suyo y si ya salió.
    function celdaPasajeros(v) {
        const regs = pasajerosDe(v);
        if (!regs.length) {
            return vuelosPasajerosOk === false
                ? '<span class="vp-nada">—</span>'
                : '<span class="vp-nada">Sin anotar</span>';
        }
        const porBus = {};
        regs.forEach(function (r) {
            const k = soloNumeroBus(r.interno);
            const b = porBus[k] = porBus[k] || { interno: r.interno, pasajeros: 0, anotado_en: r.anotado_en };
            b.pasajeros += r.pasajeros;
            if (new Date(r.anotado_en) > new Date(b.anotado_en)) b.anotado_en = r.anotado_en;
        });
        const buses = Object.values(porBus).sort(function (a, b) { return new Date(a.anotado_en) - new Date(b.anotado_en); });
        const total = buses.reduce(function (s, b) { return s + b.pasajeros; }, 0);
        const chips = buses.map(function (b) {
            const e = estadoBusVuelo(b.interno, b.anotado_en);
            return `<span class="vp-bus vp-${e.cls}" title="Bus ${escapeHtml(b.interno)}: ${b.pasajeros} pasajeros de este vuelo · ${escapeHtml(e.txt)}">` +
                `<b>${escapeHtml(b.interno)}</b><span class="vp-num">${b.pasajeros}</span><span class="vp-pas">pas.</span>` +
                `<span class="vp-estado">${escapeHtml(e.txt)}</span></span>`;
        }).join("");
        return `<div class="vp-total"><b>${total}</b> pasajero${total === 1 ? "" : "s"}` +
            `<span class="vp-sub"> en ${buses.length} bus${buses.length === 1 ? "" : "es"}</span></div>` +
            `<div class="vp-buses">${chips}</div>`;
    }

    async function cargarVuelos() {
        if (vuelosLoading) return;
        if (!navigator.onLine) {
            document.getElementById("vuelosBox").innerHTML =
                '<div class="loading">Sin conexión. Conéctate a internet para ver vuelos.</div>';
            return;
        }
        vuelosLoading = true;
        const box = document.getElementById("vuelosBox");
        const subtitle = document.getElementById("vuelosSubtitle");
        if (subtitle) subtitle.textContent = "Cargando...";
        try {
            const ahora = new Date();
            const desde = new Date(ahora.getTime() - VUELOS_VENTANA_ATRAS_MS);
            const hasta = new Date(ahora.getTime() + VUELOS_VENTANA_ADELANTE_MS);
            const desdeConPasajeros = new Date(ahora.getTime() - VUELOS_CON_PASAJEROS_ATRAS_MS);
            // La ventana puede cruzar la medianoche (ej. a las 11:30pm, "+2h" ya es
            // del día siguiente) -- se consultan todas las fechas que toca, no solo
            // la de hoy, para no perder vuelos ya cruzada la medianoche.
            const fechas = Array.from(new Set([fechaLocalStr(desdeConPasajeros), fechaLocalStr(desde),
                fechaLocalStr(ahora), fechaLocalStr(hasta)]));
            const [{ data, error }] = await Promise.all([
                client
                    .from(cfg.TABLA_VUELOS)
                    .select("*")
                    .eq("tipo", "llegada")
                    .in("fecha", fechas),
                cargarPasajerosVuelos(fechas),
            ]);
            if (error) throw error;
            // vuelos_mde es un log de eventos: cada cambio de estado de un vuelo
            // agrega una fila nueva (mismo "vuelo", distinto operation_time), no
            // una fila por vuelo. Nos quedamos solo con el estado más reciente de
            // cada vuelo para mostrar un tablero, no un historial.
            const masRecientePorVuelo = {};
            (data || []).forEach(function (v) {
                // La fecha va en la clave: un mismo número de vuelo se repite día a
                // día (confirmado en datos reales), y sin la fecha dos ocurrencias
                // distintas se mezclaban -- la de mañana (con operation_time más
                // futuro) le ganaba a la de hoy y la sacaba de la ventana visible.
                const clave = (v.vuelo || v.id) + "|" + (v.fecha || "");
                const actual = masRecientePorVuelo[clave];
                if (!actual || vueloTimestamp(v) > vueloTimestamp(actual)) {
                    masRecientePorVuelo[clave] = v;
                }
            });
            vuelos = Object.values(masRecientePorVuelo)
                .filter(function (v) {
                    const ts = vueloTimestamp(v);
                    if (ts >= desde.getTime() && ts <= hasta.getTime()) return true;
                    // v1.29.0: el que ya llegó hace más de 1 h se queda si los gestores le anotaron pasajeros
                    return ts >= desdeConPasajeros.getTime() && ts < desde.getTime() && pasajerosDe(v).length > 0;
                })
                .sort(function (a, b) { return vueloTimestamp(a) - vueloTimestamp(b); });
            renderVuelos();
        } catch (err) {
            console.error(err);
            box.innerHTML = `<div class="loading">Error: ${escapeHtml(err.message || String(err))}</div>`;
            if (subtitle) subtitle.textContent = "Error al cargar";
        } finally {
            vuelosLoading = false;
        }
    }

    function renderVuelos() {
        const box = document.getElementById("vuelosBox");
        const subtitle = document.getElementById("vuelosSubtitle");
        const badge = document.getElementById("tabVuelosBadge");
        if (!box) return;

        if (badge) badge.textContent = String(vuelos.length);
        if (subtitle) {
            let texto = `${vuelos.length} vuelos · última hora y próximas 2 horas`;
            if (vuelosPasajerosOk === true) {
                texto = `${vuelos.length} vuelos · última hora (4 h si tienen pasajeros) y próximas 2 horas`;
                let pas = 0, conPas = 0;
                vuelos.forEach(function (v) {
                    const n = pasajerosDe(v).reduce(function (s, r) { return s + r.pasajeros; }, 0);
                    pas += n;
                    if (n) conPas++;
                });
                texto += conPas
                    ? ` · ${pas} pasajero${pas === 1 ? "" : "s"} anotado${pas === 1 ? "" : "s"} por los gestores en ${conPas} vuelo${conPas === 1 ? "" : "s"}`
                    : " · los gestores todavía no han anotado pasajeros";
            } else if (vuelosPasajerosOk === false) {
                texto += " · pasajeros de los gestores: no disponibles";
            }
            subtitle.textContent = texto;
        }

        if (!vuelos.length) {
            box.innerHTML = '<div class="loading">No hay vuelos de llegada en este rango de horas</div>';
            return;
        }

        const filas = vuelos.map(function (v) {
            const estado = vueloEstadoPill(v);
            const conPasajeros = pasajerosDe(v).length > 0;
            return `
                <tr data-vuelo="${escapeHtml(v.vuelo || "")}"${conPasajeros ? ' class="vp-con"' : ""}>
                    <td class="hora">${escapeHtml(vueloHora(v))}</td>
                    <td class="interno">${escapeHtml(v.vuelo || "—")}<span class="vp-aero">${escapeHtml(v.aerolinea || "")}</span></td>
                    <td>${escapeHtml(v.aerolinea || "—")}</td>
                    <td>${escapeHtml(v.ciudad || "—")}</td>
                    <td>${escapeHtml(v.puerta || "—")}</td>
                    <td><span class="estado-pill ${estado.cls}">${escapeHtml(estado.txt)}</span></td>
                    <td class="vp-celda">${celdaPasajeros(v)}</td>
                </tr>
            `;
        }).join("");

        box.innerHTML = `
            <table class="arrivals vuelos-tabla">
                <thead>
                    <tr>
                        <th>Hora</th>
                        <th>Vuelo</th>
                        <th>Aerolínea</th>
                        <th>Origen</th>
                        <th>Puerta</th>
                        <th>Estado</th>
                        <th>Pasajeros y buses</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;
    }

    // ============== Turnos (programacion_turnos, solo hoy) ==============
    function nombrePorDni(dni) {
        if (!dni) return "";
        const c = conductores.find(function (x) { return x.cedula && String(x.cedula) === String(dni); });
        return c ? c.nombre : "";
    }

    function formatHoraSimple(h) {
        if (!h) return "—";
        return String(h).slice(0, 5); // "HH:MM:SS" -> "HH:MM"
    }

    async function cargarTurnos() {
        if (turnosLoading) return;
        if (!navigator.onLine) {
            document.getElementById("turnosBox").innerHTML =
                '<div class="loading">Sin conexión. Conéctate a internet para ver los turnos.</div>';
            return;
        }
        turnosLoading = true;
        const box = document.getElementById("turnosBox");
        const subtitle = document.getElementById("turnosSubtitle");
        if (subtitle) subtitle.textContent = "Cargando...";
        try {
            if (!GESTOR && !conductores.length) await cargarConductores();
            const hoy = fechaLocalStr(new Date());
            const data = await consultar("turnos", function () {
                return client
                    .from(cfg.TABLA_PROGRAMACION_TURNOS)
                    .select("*")
                    .eq("fecha", hoy)
                    .order("hora_entrada", { ascending: true, nullsFirst: false });
            });
            turnos = data || [];
            renderTurnos();
            renderChipsAndTable(); // refresca la columna "Puesto" de Listas si ya estaba pintada
        } catch (err) {
            console.error(err);
            box.innerHTML = `<div class="loading">Error: ${escapeHtml(err.message || String(err))}</div>`;
            if (subtitle) subtitle.textContent = "Error al cargar";
        } finally {
            turnosLoading = false;
        }
    }

    function puestoPorInterno(interno) {
        if (!interno) return "";
        const t = turnos.find(function (x) {
            return x.vehiculo && String(x.vehiculo).trim() === String(interno).trim();
        });
        return t ? (t.puesto || "") : "";
    }

    function renderTurnos() {
        const box = document.getElementById("turnosBox");
        const subtitle = document.getElementById("turnosSubtitle");
        const badge = document.getElementById("tabTurnosBadge");
        if (!box) return;

        if (badge) badge.textContent = String(turnos.length);
        if (subtitle) subtitle.textContent = `${turnos.length} turnos programados hoy`;

        if (!turnos.length) {
            box.innerHTML = '<div class="loading">No hay turnos programados para hoy</div>';
            return;
        }

        const filas = turnos.map(function (t) {
            const nombre = t.nombre || nombrePorDni(t.dni); // v1.30.0: al gestor el nombre le llega de la base, sin cédula
            return `
                <tr>
                    <td>${escapeHtml(t.turno != null ? String(t.turno) : "—")}</td>
                    <td class="hora">${escapeHtml(formatHoraSimple(t.hora_entrada))} – ${escapeHtml(formatHoraSimple(t.hora_salida))}</td>
                    <td>${escapeHtml(nombre || (t.dni ? "DNI " + t.dni : "—"))}</td>
                    <td class="interno">${escapeHtml(t.vehiculo || "—")}</td>
                    <td>${escapeHtml(t.base || "—")}</td>
                    <td>${escapeHtml(t.puesto || "—")}</td>
                </tr>
            `;
        }).join("");

        box.innerHTML = `
            <table class="arrivals">
                <thead>
                    <tr>
                        <th>Turno</th>
                        <th>Horario</th>
                        <th>Conductor</th>
                        <th>Vehículo</th>
                        <th>Base</th>
                        <th>Puesto</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;
    }

    function initTurnosControles() {
        const btn = document.getElementById("btnRefreshTurnos");
        if (btn) btn.addEventListener("click", cargarTurnos);
    }

    // ============== Realizados (despachos_realizados) ==============
    async function cargarRealizados() {
        try {
            const data = await consultar("realizados", function () {
                return client
                    .from(cfg.TABLA_REALIZADOS)
                    .select("*")
                    .order("created_at", { ascending: false })
                    .limit(500);
            });
            realizados = data || [];
            realizadosListo = true;
            if (GESTOR) setConnection("ok");   // v1.33.0: sin conexión en vivo, el aviso de arriba sale de aquí
            if (GESTOR && pendientes.length && !enviando) enviarPendientes();   // v1.33.0: volvió la señal
            renderRealizados();
            renderSubida();
            renderMap();
            if (activeTab === "vuelos" && vuelos.length) renderVuelos();   // v1.29.0: el bus que acaba de salir
        } catch (err) {
            console.warn("Error cargando realizados:", err);
            if (GESTOR) {
                setConnection(navigator.onLine ? "err" : "offline");
                // v1.33.0: con la señal del aeropuerto una falla suelta no borra la lista que ya se ve
                if (realizadosListo) return;
            }
            const box = document.getElementById("realizadosBox");
            if (box) box.innerHTML = `<div class="loading">Error: ${escapeHtml(err.message || String(err))}</div>`;
        }
    }

    function suscribirRealizadosRealtime() {
        if (GESTOR) return; // v1.33.0: las salidas las pide refrescarGestor (cada 30 s en esa pestaña, 60 s en las otras)
        if (realizadosChannel) return;
        realizadosChannel = client
            .channel("despachos_realizados_changes")
            .on("postgres_changes", { event: "*", schema: "public", table: cfg.TABLA_REALIZADOS }, function () {
                cargarRealizados();
            })
            .subscribe();
    }

    function detenerRealizadosRealtime() {
        if (realizadosChannel) {
            try { client.removeChannel(realizadosChannel); } catch (_) {}
            realizadosChannel = null;
        }
    }

    function realizadoMatchesSearch(r, q) {
        if (!q) return true;
        const campos = [
            r.interno, r.placa, r.itinerario, r.itinerario_id,
            r.estado, r.reg_id, r.vehicle_id, r.driver_id,
            r.observaciones, r.created_by,
        ];
        for (let i = 0; i < campos.length; i++) {
            const v = campos[i];
            if (v != null && String(v).toLowerCase().includes(q)) return true;
        }
        return false;
    }

    function renderRealizados() {
        const box = document.getElementById("realizadosBox");
        const subtitle = document.getElementById("realizadosSubtitle");
        const badge = document.getElementById("tabRealizadosBadge");
        const pager = document.getElementById("realizadosPager");
        const pagerInfo = document.getElementById("pagerInfo");
        const pagerPrev = document.getElementById("pagerPrev");
        const pagerNext = document.getElementById("pagerNext");
        if (!box) return;
        if (GESTOR) { renderRealizadosGestor(); return; } // v1.30.0

        const q = (realizadosSearch || "").toLowerCase().trim();
        let visibles = realizadosFiltroActivos
            ? realizados.filter(function (r) { return r.estado === "ACTIVO"; })
            : realizados.slice();
        if (q) visibles = visibles.filter(function (r) { return realizadoMatchesSearch(r, q); });

        if (badge) badge.textContent = String(visibles.length);
        if (subtitle) {
            const activos = realizados.filter(function (r) { return r.estado === "ACTIVO"; }).length;
            const cancelados = realizados.length - activos;
            subtitle.textContent = `${activos} activos · ${cancelados} cancelados · ${realizados.length} totales`;
        }

        if (!visibles.length) {
            box.innerHTML = q
                ? '<div class="loading">No hay resultados para tu búsqueda</div>'
                : '<div class="loading">No hay despachos realizados todavía</div>';
            if (pager) pager.hidden = true;
            return;
        }

        // Paginación
        const totalPaginas = Math.max(1, Math.ceil(visibles.length / REALIZADOS_PAGE_SIZE));
        if (realizadosPage > totalPaginas) realizadosPage = totalPaginas;
        if (realizadosPage < 1) realizadosPage = 1;
        const inicio = (realizadosPage - 1) * REALIZADOS_PAGE_SIZE;
        const paginaItems = visibles.slice(inicio, inicio + REALIZADOS_PAGE_SIZE);

        if (pager) {
            pager.hidden = totalPaginas <= 1;
            if (pagerInfo) {
                pagerInfo.textContent =
                    `Página ${realizadosPage} de ${totalPaginas} · ${visibles.length} registros`;
            }
            if (pagerPrev) pagerPrev.disabled = realizadosPage <= 1;
            if (pagerNext) pagerNext.disabled = realizadosPage >= totalPaginas;
        }

        const ahora = Date.now();
        const filas = paginaItems.map(function (r) {
            const hora = formatHora(r.created_at);
            const hace = humanizeAge(r.created_at);
            const isCancelado = r.estado !== "ACTIVO";
            const estadoCls = isCancelado ? "cancelado-est" : "activo";
            const estadoTxt = isCancelado ? "CANCELADO" : "ACTIVO";
            const creadoMs = new Date(r.created_at).getTime();
            const expirado = Number.isFinite(creadoMs) && (ahora - creadoMs) > CANCEL_WINDOW_MS;

            let accionHtml;
            if (isCancelado) {
                accionHtml = '<span class="muted" style="font-size:11px;">—</span>';
            } else if (expirado) {
                accionHtml = '<span class="muted" title="No se puede cancelar después de 1 hora" style="font-size:11px;">Expirado</span>';
            } else {
                accionHtml = `<button type="button" class="btn-cancelar" data-action="cancelar"
                    data-id="${escapeHtml(r.id)}"
                    data-reg-id="${escapeHtml(r.reg_id)}"
                    data-mid="${escapeHtml(r.vehicle_id || "")}">Cancelar</button>`;
            }

            return `
                <tr data-id="${escapeHtml(r.id)}" data-reg-id="${escapeHtml(r.reg_id)}" data-mid="${escapeHtml(r.vehicle_id || "")}">
                    <td class="hora">${escapeHtml(hora)}</td>
                    <td class="hace">${escapeHtml(hace)}</td>
                    <td class="interno">
                        ${escapeHtml(r.interno || "")}
                    </td>
                    <td>${escapeHtml(r.itinerario || "")}</td>
                    <td>
                        <input type="number" min="0" max="999" class="pasajeros-input"
                            value="${escapeHtml(r.pasajeros ?? 0)}"
                            ${isCancelado ? "disabled" : ""}
                            data-id="${escapeHtml(r.id)}">
                    </td>
                    <td>
                        <input type="text" class="observaciones-input"
                            value="${escapeHtml(r.observaciones || "")}"
                            placeholder="Sin observaciones"
                            maxlength="500"
                            ${isCancelado ? "disabled" : ""}
                            data-id="${escapeHtml(r.id)}">
                    </td>
                    <td><span class="estado-pill ${estadoCls}">${estadoTxt}</span></td>
                    <td>${accionHtml}</td>
                </tr>
            `;
        }).join("");

        box.innerHTML = `
            <table class="arrivals">
                <thead>
                    <tr>
                        <th>Hora</th>
                        <th>Hace</th>
                        <th>Bus</th>
                        <th>Itinerario</th>
                        <th>Pasajeros</th>
                        <th>Observaciones</th>
                        <th>Estado</th>
                        <th>Acción</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;

        // Listeners para edición de pasajeros (auto-save al cambiar)
        box.querySelectorAll(".pasajeros-input").forEach(function (input) {
            input.addEventListener("change", async function () {
                const id = input.dataset.id;
                const nuevo = parseInt(input.value, 10);
                if (!Number.isFinite(nuevo) || nuevo < 0) {
                    input.value = "0";
                    return;
                }
                input.classList.add("saving");
                try {
                    const { error } = await client
                        .from(cfg.TABLA_REALIZADOS)
                        .update({ pasajeros: nuevo })
                        .eq("id", id);
                    if (error) throw error;
                    input.classList.remove("saving");
                    input.classList.add("saved");
                    setTimeout(function () { input.classList.remove("saved"); }, 1500);
                    const r = realizados.find(function (x) { return x.id === id; });
                    if (r) r.pasajeros = nuevo;
                } catch (err) {
                    input.classList.remove("saving");
                    showToast("err", "Error guardando pasajeros: " + (err.message || err));
                }
            });
        });

        // Listeners para edición de observaciones (auto-save con debounce + en blur)
        box.querySelectorAll(".observaciones-input").forEach(function (input) {
            let t = null;
            async function guardar() {
                const id = input.dataset.id;
                const nuevo = (input.value || "").trim();
                const r = realizados.find(function (x) { return x.id === id; });
                if (r && (r.observaciones || "") === nuevo) return; // sin cambios reales
                input.classList.add("saving");
                try {
                    const { error } = await client
                        .from(cfg.TABLA_REALIZADOS)
                        .update({ observaciones: nuevo })
                        .eq("id", id);
                    if (error) throw error;
                    input.classList.remove("saving");
                    input.classList.add("saved");
                    setTimeout(function () { input.classList.remove("saved"); }, 1500);
                    if (r) r.observaciones = nuevo;
                } catch (err) {
                    input.classList.remove("saving");
                    showToast("err", "Error guardando observación: " + (err.message || err));
                }
            }
            // Auto-save 700ms después de dejar de escribir
            input.addEventListener("input", function () {
                clearTimeout(t);
                t = setTimeout(guardar, 700);
            });
            // Y al perder el foco, garantizado
            input.addEventListener("blur", function () {
                clearTimeout(t);
                guardar();
            });
        });

        // Listeners para cancelar
        box.querySelectorAll('[data-action="cancelar"]').forEach(function (btn) {
            btn.addEventListener("click", async function () {
                if (GESTOR) return; // v1.30.0: los gestores no cancelan
                const id = btn.dataset.id;
                const regId = btn.dataset.regId;
                const mId = btn.dataset.mid;
                const reg = realizados.find(function (x) { return x.id === id; });
                // Doble verificación: bloquea si pasó la ventana de 1h
                if (reg?.created_at) {
                    const ageMs = Date.now() - new Date(reg.created_at).getTime();
                    if (Number.isFinite(ageMs) && ageMs > CANCEL_WINDOW_MS) {
                        showToast("err", "No se puede cancelar: pasó más de 1 hora desde el despacho");
                        renderRealizados();
                        return;
                    }
                }
                const detalleHtml = `
                    <div><strong>Bus:</strong> ${escapeHtml(reg?.interno || mId)}</div>
                    <div><strong>Itinerario:</strong> ${escapeHtml(reg?.itinerario || "—")}</div>
                    <div><strong>Despachado:</strong> ${escapeHtml(formatHora(reg?.created_at))} · ${escapeHtml(humanizeAge(reg?.created_at))}</div>
                `;
                const ok = await mostrarConfirmacion({
                    titulo: "Cancelar despacho",
                    mensaje: "Esta acción anula el despacho en Sonar y no se puede deshacer.",
                    detalle: detalleHtml,
                    textoConfirmar: "Sí, cancelar despacho",
                    textoCancelar: "Volver",
                    tipo: "danger",
                });
                if (!ok) return;

                btn.disabled = true;
                btn.textContent = "Cancelando...";
                // Aquí ya no hay ventana abierta que frene una recarga por
                // versión nueva (Asignar y Despacho manual sí la tienen).
                operacionesEnCurso++;
                try {
                    const resp = await fetch(cfg.SONAR_CANCEL_URL, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            apikey: cfg.SUPABASE_ANON_KEY,
                            Authorization: "Bearer " + cfg.SUPABASE_ANON_KEY,
                        },
                        body: JSON.stringify({
                            mId,
                            regId,
                            comments: "Cancelado desde web",
                            dispatchId: id,
                            canceledBy: currentUser?.email || "unknown",
                            vehicle: { interno: reg?.interno, placa: reg?.placa },
                            dispatch: { itinerario: reg?.itinerario, itinerario_id: reg?.itinerario_id },
                        }),
                    });
                    const data = await resp.json().catch(function () { return {}; });
                    if (!resp.ok || data.success === false) {
                        throw new Error(data.message || ("HTTP " + resp.status));
                    }
                    // Marcar como cancelado en la tabla
                    await client.from(cfg.TABLA_REALIZADOS).update({
                        estado: "CANCELADO",
                        cancelled_at: new Date().toISOString(),
                        cancel_response: data?.data || null,
                    }).eq("id", id);
                    showToast("ok", "Despacho cancelado");
                } catch (err) {
                    showToast("err", "Error: " + (err.message || err));
                    btn.disabled = false;
                    btn.textContent = "Cancelar";
                } finally {
                    operacionesEnCurso--;
                }
            });
        });
    }

    // ============== Listas de subida (despachos_realizados agrupados) ==============
    function esHoy(fechaIso) {
        if (!fechaIso) return false;
        const d = new Date(fechaIso);
        const ahora = new Date();
        return d.getFullYear() === ahora.getFullYear() &&
            d.getMonth() === ahora.getMonth() &&
            d.getDate() === ahora.getDate();
    }

    // Conteo en vivo (no derivado de despachos_realizados, que no se actualiza
    // solo cuando el bus termina el viaje) de "en camino ahora" por dirección e
    // itinerario -- lo calcula y sincroniza despachosautomaticos cada 2 minutos
    // desde el despacho más reciente de cada bus en Sonar (running=Y).
    async function cargarResumenDirecciones() {
        if (!navigator.onLine) return;
        try {
            const { data, error } = await client.from(cfg.TABLA_RESUMEN_DIRECCIONES).select("*");
            if (error) throw error;
            resumenDirecciones = data || [];
            renderResumenDirecciones();
        } catch (err) {
            console.warn("Error cargando resumen de direcciones:", err);
        }
    }

    // Mismo dato que cargarResumenDirecciones, pero una fila por vehículo --
    // permite filtrar los marcadores del mapa por dirección (ver mapaFiltroZona).
    async function cargarDireccionVehiculos() {
        if (!navigator.onLine) return;
        try {
            const { data, error } = await client.from(cfg.TABLA_DIRECCION_VEHICULOS).select("*");
            if (error) throw error;
            direccionVehiculos = data || [];
            renderMap();
        } catch (err) {
            console.warn("Error cargando dirección de vehículos:", err);
        }
    }

    // La cuenta del programa por punto (puntos_ahora). El programa la renueva cada 30 s;
    // aquí se pide cada 15 s mientras se ve el mapa. Si falla, se deja la anterior:
    // cuentaDelPrograma() la descarta sola cuando se pone vieja.
    async function cargarPuntos() {
        if (!navigator.onLine || !cfg.TABLA_PUNTOS) return;
        try {
            const data = await consultar("puntos", function () {
                return client.from(cfg.TABLA_PUNTOS)
                    .select("punto,orden,sentido,vienen,vienen_sin_arrancar,estan,en_fila,por_salir,por_zona,buses,foto_en")
                    .order("orden", { ascending: true });
            });
            puntosAhora = data || [];
        } catch (err) {
            console.warn("Error cargando la cuenta de los puntos:", err);
        }
        puntosIntentado = true;
        renderMap();
    }

    // mid -> interno de toda la flota, para que el filtro del mapa encuentre también a los
    // buses que no han tenido despacho hoy (la cuenta del programa dice el interno).
    async function cargarInternosFlota() {
        if (!navigator.onLine || !cfg.TABLA_FLOTA) return;
        try {
            const data = await consultar("flota", function () {
                return client.from(cfg.TABLA_FLOTA).select("mid,interno");
            });
            const mapa = {};
            (data || []).forEach(function (r) { if (r.mid && r.interno) mapa[r.mid] = String(r.interno); });
            internosFlota = mapa;
            renderMap();
        } catch (err) {
            console.warn("Error cargando los internos de la flota:", err);
        }
    }

    function direccionVehiculosPorMid() {
        const mapa = {};
        direccionVehiculos.forEach(function (r) { if (r.vehicle_id) mapa[r.vehicle_id] = r.direccion; });
        return mapa;
    }

    function renderResumenDirecciones() {
        const subiendo = {};
        const bajando = {};
        resumenDirecciones.forEach(function (r) {
            const itin = r.itinerario || "Sin itinerario";
            const grupo = r.direccion === DIRECCION_SUBIENDO ? subiendo : bajando;
            grupo[itin] = (grupo[itin] || 0) + (r.cantidad || 0);
        });

        function sumar(grupo) {
            return Object.keys(grupo).reduce(function (s, k) { return s + grupo[k]; }, 0);
        }
        // Los contadores del mapa salen de la cuenta del programa; esto queda de respaldo.
        sumasDirecciones = { subiendo: sumar(subiendo), bajando: sumar(bajando) };
        actualizarMiniStats();

        const boxes = document.querySelectorAll("[data-resumen-box]");
        if (!boxes.length) return;

        function renderColumna(titulo, grupo) {
            const entradas = Object.keys(grupo)
                .map(function (itin) { return [itin, grupo[itin]]; })
                .sort(function (a, b) { return b[1] - a[1]; });
            const total = entradas.reduce(function (s, e) { return s + e[1]; }, 0);
            const filas = entradas.length
                ? entradas.map(function (e) {
                    return `<div class="resumen-fila"><span>${escapeHtml(e[0])}</span><span class="tab-badge">${e[1]}</span></div>`;
                }).join("")
                : '<div class="resumen-vacio">Nadie en camino en esta dirección</div>';
            return `
                <div class="resumen-col">
                    <h4>${titulo}<span class="tab-badge">${total}</span></h4>
                    ${filas}
                </div>
            `;
        }

        const masReciente = resumenDirecciones.reduce(function (max, r) {
            return r.updated_at && r.updated_at > max ? r.updated_at : max;
        }, "");
        const notaTexto = masReciente ? `En vivo · actualizado ${humanizeAge(masReciente)}` : "";
        document.querySelectorAll("[data-resumen-nota]").forEach(function (nota) {
            nota.textContent = notaTexto;
        });

        const html =
            renderColumna("↑ Subiendo · hacia Medellín", subiendo) +
            renderColumna("↓ Bajando · hacia aeropuerto", bajando);
        boxes.forEach(function (box) { box.innerHTML = html; });
    }

    function renderSubida() {
        const box = document.getElementById("subidaBox");
        const subtitle = document.getElementById("subidaSubtitle");
        const badge = document.getElementById("tabSubidaBadge");
        if (!box) return;

        const permitidos = new Set((cfg.SUBIDA_ITINERARIOS_PERMITIDOS || []).map(normalizarItinerario));
        const visibles = realizados.filter(function (r) {
            return r.estado === "ACTIVO" && esHoy(r.created_at) &&
                (!permitidos.size || permitidos.has(normalizarItinerario(r.itinerario)));
        });

        if (badge) badge.textContent = String(visibles.length);

        if (!visibles.length) {
            if (subtitle) subtitle.textContent = "0 despachos activos hoy";
            box.innerHTML = '<div class="loading">No hay despachos activos hoy</div>';
            return;
        }

        if (subtitle) {
            subtitle.textContent = `${visibles.length} despachos activos hoy`;
        }

        // Lista única ordenada por hora descendente (más reciente arriba),
        // sin separar por itinerario -- ya viene como columna en cada fila.
        const ordenados = visibles.slice().sort(function (a, b) {
            return new Date(b.created_at) - new Date(a.created_at);
        });

        const filas = ordenados.map(function (r) {
            return `
                <tr>
                    <td class="hora">${escapeHtml(formatHora(r.created_at))}</td>
                    <td class="interno">
                        ${escapeHtml(r.interno || "")}
                        ${r.placa ? `<span class="placa-tag">${escapeHtml(r.placa)}</span>` : ""}
                    </td>
                    <td>${escapeHtml(r.itinerario || "")}</td>
                    <td>${r.pasajeros != null ? escapeHtml(String(r.pasajeros)) : "0"}</td>
                </tr>
            `;
        }).join("");

        box.innerHTML = `
            <table class="arrivals">
                <thead>
                    <tr>
                        <th>Hora</th>
                        <th>Bus</th>
                        <th>Itinerario</th>
                        <th>Pasajeros</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;
    }

    function initRealizadosControles() {
        const chk = document.getElementById("filterRealizadosActivos");
        if (chk) {
            chk.addEventListener("change", function () {
                realizadosFiltroActivos = chk.checked;
                realizadosPage = 1;
                renderRealizados();
            });
        }
        const search = document.getElementById("searchRealizados");
        if (search) {
            let t = null;
            search.addEventListener("input", function () {
                clearTimeout(t);
                t = setTimeout(function () {
                    realizadosSearch = search.value || "";
                    realizadosPage = 1;
                    renderRealizados();
                }, 200);
            });
        }
        const pPrev = document.getElementById("pagerPrev");
        const pNext = document.getElementById("pagerNext");
        if (pPrev) {
            pPrev.addEventListener("click", function () {
                if (realizadosPage > 1) {
                    realizadosPage--;
                    renderRealizados();
                }
            });
        }
        if (pNext) {
            pNext.addEventListener("click", function () {
                realizadosPage++;
                renderRealizados();
            });
        }
    }

    // ============== Ocultos manuales (enturnamiento_ocultos) ==============
    // Clave por arribo puntual (no solo por bus): si el mismo vehicle_id vuelve
    // a llegar de verdad más tarde (nuevo llegada_aeropuerto), ya no coincide
    // con lo oculto y reaparece solo -- ocultar un caso puntual no destierra al
    // bus para siempre de la lista.
    function claveOculto(vehicleId, llegada) {
        return String(vehicleId || "") + "|" + String(llegada || "");
    }

    async function cargarOcultos() {
        if (!navigator.onLine) return;
        try {
            const { data, error } = await client.from(cfg.TABLA_ENTURNAMIENTO_OCULTOS).select("id");
            if (error) throw error;
            ocultos = new Set((data || []).map(function (r) { return r.id; }));
        } catch (err) {
            console.warn("Error cargando ocultos:", err);
        }
    }

    // ============== Carga inicial + Realtime ==============
    async function cargarInicial() {
        if (!navigator.onLine) {
            setConnection("offline");
            return;
        }
        try {
            // La tabla nueva (enturne_filas) guarda las filas de TODOS
            // los puntos -- aeropuerto, Almacentro, Nutibara... Esta pantalla es solo la
            // del aeropuerto, asi que se pide nada mas ese punto. Si cfg.SOLO_PUNTO no
            // esta puesto (la tabla vieja), pide todo como siempre.
            let consulta = client.from(cfg.TABLA).select("*");
            if (cfg.SOLO_PUNTO) consulta = consulta.eq("punto", cfg.SOLO_PUNTO);
            const { data, error } = await consulta
                .order("itinerario", { ascending: true })
                .order("turno", { ascending: true });
            if (error) throw error;
            rows = (data || []).filter(function (r) {
                return !ocultos.has(claveOculto(r.vehicle_id, r.llegada_aeropuerto));
            });
            updateStats();
            renderChipsAndTable();
            renderTurnoLine();
            renderMap();
            if (activeTab === "vuelos" && vuelos.length) renderVuelos();   // v1.29.0: el turno de cada bus en la fila
            programarCargarCambios();   // v1.36.0: quién sacó o añadió buses a mano
            if (window.CentroComercial) window.CentroComercial.filasCambiaron();   // v1.37.0: la lista del CC
            setLastUpdate();
            // v1.33.0: antes aquí la espera volvía a 2 s aunque la conexión en vivo siguiera caída, y la app se quedaba
            // bajando todo cada 2 s. Ahora solo vuelve a 2 s cuando la conexión en vivo está bien.
            if (realtimeChannel && realtimeChannel.state === "joined") reconnectDelay = 2000;
        } catch (err) {
            console.error("Error cargando datos:", err);
            const tablaBox = document.getElementById("tablaBox");
            if (!rows.length) {
                tablaBox.innerHTML =
                    `<div class="loading">Sin datos. Reintentando...</div>`;
            }
            setConnection(navigator.onLine ? "err" : "offline");
            programarReintento();
        }
    }

    async function cargarPosiciones() {
        if (!navigator.onLine) return;
        try {
            const { data, error } = await client.from(cfg.TABLA_POSICIONES).select("*");
            if (error) throw error;
            posiciones = data || [];
            renderMap();
            renderChipsAndTable();
            if (window.CentroComercial) window.CentroComercial.posicionesCambiaron();   // v1.37.0
            if (window.NutibaraExpo) window.NutibaraExpo.posicionesCambiaron();         // v1.41.0
        } catch (err) {
            console.warn("Error cargando posiciones de flota:", err);
        }
    }

    function suscribirRealtime() {
        // v1.33.0: los gestores no escuchan en vivo: la fila la piden cada rato (refrescarGestor). Con la señal del
        // aeropuerto la conexión en vivo se caía a cada rato y cada caída bajaba todo otra vez.
        if (GESTOR) return;
        if (realtimeChannel) {
            // v1.33.0: primero se suelta. Al quitar el canal viejo, ese canal avisa "CLOSED"; antes ese aviso se tomaba
            // como una caída nueva y la app reconectaba otra vez, para siempre, bajando todo cada 2 s.
            const viejo = realtimeChannel;
            realtimeChannel = null;
            try { client.removeChannel(viejo); } catch (_) { /* noop */ }
        }
        const canal = client
            .channel("enturnamiento_changes")
            .on("postgres_changes", { event: "*", schema: "public", table: cfg.TABLA }, function () {
                cargarInicial();
            });
        realtimeChannel = canal;
        canal.subscribe(function (status) {
                if (canal !== realtimeChannel) return;   // v1.33.0: lo que diga un canal ya soltado no cuenta
                if (status === "SUBSCRIBED") {
                    setConnection("ok");
                    reconnectDelay = 2000;
                } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
                    setConnection(navigator.onLine ? "reconnecting" : "offline");
                    programarReintento();
                }
            });
    }

    function programarReintento() {
        if (GESTOR) return; // v1.33.0: los gestores reintentan con refrescarGestor, sin repetir todo
        if (reconnectTimer) return;
        if (!navigator.onLine) return;
        const wait = reconnectDelay;
        reconnectDelay = Math.min(reconnectDelay * 2, 30000);
        console.log(`Reintentando en ${wait}ms...`);
        reconnectTimer = setTimeout(function () {
            reconnectTimer = null;
            cargarInicial();
            cargarPosiciones();
            suscribirRealtime();
        }, wait);
    }

    // ============== Detección online/offline ==============
    window.addEventListener("online", function () {
        console.log("Conexión recuperada");
        if (GESTOR) { refrescarGestor({ volver: true }); enviarPendientes(); return; } // v1.33.0
        setConnection("reconnecting");
        reconnectDelay = 2000;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        cargarInicial();
        cargarPosiciones();
        suscribirRealtime();
    });

    window.addEventListener("offline", function () {
        console.log("Sin internet");
        setConnection("offline");
    });

    document.addEventListener("visibilitychange", function () {
        if (GESTOR) {   // v1.33.0: al volver a la app, las salidas al día y lo pendiente se manda
            if (document.visibilityState === "visible") { refrescarGestor({ volver: true }); enviarPendientes(); }
            return;
        }
        if (document.visibilityState === "visible" && navigator.onLine) {
            cargarInicial();
            cargarPosiciones();
            if (appStarted) cargarPuntos();
            if (!realtimeChannel || realtimeChannel.state !== "joined") {
                suscribirRealtime();
            }
        }
    });

    // Posición de toda la flota: no tiene canal Realtime propio, se refresca por polling.
    setInterval(function () {
        if (GESTOR) return; // v1.33.0
        if (navigator.onLine) cargarPosiciones();
    }, 15000);

    // Refresca "hace X min" cada minuto sin volver a pedir datos.
    setInterval(function () {
        renderChipsAndTable();
        renderTurnoLine();
        if (despachos.length) renderDespachos();
    }, 60000);

    // Auto-refresh de despachos cada 2 minutos si estás en la pestaña
    setInterval(function () {
        if (activeTab === "despachos" && navigator.onLine) cargarDespachos();
    }, 120000);

    // Auto-refresh de vuelos cada minuto si estás en la pestaña
    setInterval(function () {
        if (activeTab === "vuelos" && navigator.onLine) cargarVuelos();
    }, 60000);

    // Auto-refresh de turnos cada minuto si estás en la pestaña (refleja
    // entrada_ts/salida_ts en vivo a medida que los conductores marcan)
    setInterval(function () {
        if (activeTab === "turnos" && navigator.onLine) cargarTurnos();
    }, 60000);

    // Auto-refresh de ocultos cada minuto (para que si otro operador oculta un
    // bus, también desaparezca de tu lista sin recargar la página)
    setInterval(function () {
        if (GESTOR) return; // v1.33.0
        if (navigator.onLine) cargarOcultos().then(cargarInicial);
    }, 60000);

    // Auto-refresh del resumen de direcciones cada 30s si estás en Mapa o Subida
    // (el backend lo sincroniza cada 2 min, esto solo evita esperar hasta el
    // próximo cambio de pestaña para verlo).
    setInterval(function () {
        if (GESTOR) return; // v1.33.0
        if ((activeTab === "mapa" || activeTab === "subida") && navigator.onLine) cargarResumenDirecciones();
        if (activeTab === "mapa" && navigator.onLine) cargarDireccionVehiculos();
    }, 30000);

    // La cuenta del programa (Patio azul, Subiendo, Bajando) cada 15 s mientras se ve el
    // mapa: el programa la renueva cada 30 s, así nunca se ve con más de 45 s de atraso.
    setInterval(function () {
        if (GESTOR) return; // v1.33.0
        if (appStarted && activeTab === "mapa" && navigator.onLine) cargarPuntos();
    }, 15000);

    // Los internos de la flota casi no cambian: cada 5 minutos alcanza.
    setInterval(function () {
        if (GESTOR) return; // v1.33.0
        if (appStarted && navigator.onLine) cargarInternosFlota();
    }, 300000);

    // ---- v1.33.0: con la señal del aeropuerto, los gestores piden solo lo de la pestaña que están mirando ----
    // Antes la app pedía todo (flota, fila, direcciones, puntos...) cada 15-60 s y escuchaba en vivo: unos 33 pedidos
    // por minuto, y cuando se caía la conexión en vivo los repetía cada 2 s. Ahora, con la pantalla prendida:
    //   Salidas (realizados): las salidas cada 30 s. En las otras pestañas, cada 60 s (para el aviso de las que faltan).
    //   Mapa: la flota y la cuenta de los puntos cada 30 s; la fila y las direcciones cada 60 s; los internos cada 10 min.
    //   Listas: la fila cada 30 s.
    // Con la pantalla apagada o sin internet no se pide nada, y lo que todavía no ha contestado no se vuelve a pedir.
    const GESTOR_CADA_MS = {
        realizados: 30000, realizadosFuera: 60000, resumen: 60000,
        posiciones: 30000, filas: 60000, filasListas: 30000, puntos: 30000, direcciones: 60000, flota: 10 * 60000,
    };
    const gestorPedido = {};     // qué -> cuándo se pidió por última vez
    const gestorEnCurso = {};    // qué -> todavía no contesta

    function pedirGestor(que, cada, cargar) {
        if (gestorEnCurso[que]) return;
        if (Date.now() - (gestorPedido[que] || 0) < cada) return;
        gestorPedido[que] = Date.now();
        gestorEnCurso[que] = true;
        Promise.resolve()
            .then(cargar)
            .catch(function () { /* cada carga ya dice su error */ })
            .then(function () { gestorEnCurso[que] = false; });
    }

    function refrescarGestor(opc) {
        opc = opc || {};
        if (!GESTOR || !appStarted || !gestorYo || !navigator.onLine) return;
        if (document.hidden && !opc.inicio) return;
        const enSalidas = activeTab === "realizados";
        if (opc.volver || (opc.tab && enSalidas)) {   // al volver o al abrir Salidas: ya
            gestorPedido.realizados = 0;
            gestorPedido.salidasPunto = 0;
            gestorPedido.resumen = 0;
        }
        const cada = enSalidas ? GESTOR_CADA_MS.realizados : GESTOR_CADA_MS.realizadosFuera;
        if (puntoGestor === "aeropuerto") {
            pedirGestor("realizados", cada, cargarRealizados);
        } else {
            // v1.34.0: las salidas del punto escogido; las del aeropuerto solo hacen falta en el Mapa (el número de cada bus)
            pedirGestor("salidasPunto", cada, cargarSalidasPunto);
            if (activeTab === "mapa") pedirGestor("realizados", GESTOR_CADA_MS.realizadosFuera, cargarRealizados);
        }
        if (enSalidas) pedirGestor("resumen", GESTOR_CADA_MS.resumen, cargarResumenPuntos);
        if (activeTab === "mapa") {
            pedirGestor("posiciones", GESTOR_CADA_MS.posiciones, cargarPosiciones);
            pedirGestor("filas", GESTOR_CADA_MS.filas, function () { return cargarOcultos().then(cargarInicial); });
            pedirGestor("puntos", GESTOR_CADA_MS.puntos, cargarPuntos);
            pedirGestor("direcciones", GESTOR_CADA_MS.direcciones, function () {
                return Promise.all([cargarResumenDirecciones(), cargarDireccionVehiculos()]);
            });
            pedirGestor("flota", GESTOR_CADA_MS.flota, cargarInternosFlota);
        } else if (activeTab === "listas") {
            pedirGestor("filas", GESTOR_CADA_MS.filasListas, function () { return cargarOcultos().then(cargarInicial); });
        }
    }

    setInterval(function () { refrescarGestor(); }, 5000);

    function initDespachosControles() {
        const btn = document.getElementById("btnRefreshDespachos");
        if (btn) btn.addEventListener("click", cargarDespachos);
        const chk = document.getElementById("filterActivos");
        if (chk) {
            chk.addEventListener("change", function () {
                despachosFiltroActivos = chk.checked;
                renderDespachos();
            });
        }
    }

    function initVuelosControles() {
        const btn = document.getElementById("btnRefreshVuelos");
        if (btn) btn.addEventListener("click", cargarVuelos);
    }

    // ============== Despacho manual ==============
    function parseCsv(text) {
        // Parser CSV mínimo: maneja comillas dobles y comas dentro de comillas.
        const rows = [];
        let i = 0, field = "", row = [], inQuotes = false;
        while (i < text.length) {
            const c = text[i];
            if (inQuotes) {
                if (c === '"') {
                    if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
                    inQuotes = false; i++; continue;
                }
                field += c; i++; continue;
            }
            if (c === '"') { inQuotes = true; i++; continue; }
            if (c === ",") { row.push(field); field = ""; i++; continue; }
            if (c === "\r") { i++; continue; }
            if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
            field += c; i++;
        }
        if (field.length || row.length) { row.push(field); rows.push(row); }
        if (!rows.length) return [];
        const headers = rows.shift().map(function (h) { return h.trim(); });
        return rows
            .filter(function (r) { return r.some(function (v) { return v && v.trim().length; }); })
            .map(function (r) {
                const obj = {};
                headers.forEach(function (h, idx) { obj[h] = (r[idx] || "").trim(); });
                return obj;
            });
    }

    async function cargarConductores() {
        if (GESTOR) return; // v1.30.0: la hoja trae cédulas; los nombres de los turnos llegan de la base
        if (conductoresLoading) return conductoresLoading;
        conductoresLoading = (async function () {
            try {
                const resp = await fetch(cfg.CONDUCTORES_CSV_URL, { cache: "no-store" });
                if (!resp.ok) throw new Error("HTTP " + resp.status);
                const text = await resp.text();
                const filas = parseCsv(text);
                conductores = filas
                    .filter(function (c) {
                        return c.dr_id && c.nombre &&
                            (c.status || "").toUpperCase() === "ENABLED";
                    })
                    .sort(function (a, b) { return a.nombre.localeCompare(b.nombre, "es"); });
            } catch (err) {
                console.warn("Error cargando conductores:", err);
                conductores = [];
            } finally {
                conductoresLoading = null;
            }
        })();
        return conductoresLoading;
    }

    async function cargarVehiculos() {
        if (GESTOR) return; // v1.30.0: solo hace falta para despachar
        if (vehiculosLoading) return vehiculosLoading;
        vehiculosLoading = (async function () {
            try {
                const { data, error } = await client
                    .from(cfg.TABLA_VEHICULOS)
                    .select('"ID","INTERNO","Placa"')
                    .order("INTERNO", { ascending: true });
                if (error) throw error;
                vehiculos = (data || [])
                    .filter(function (v) { return v && v.ID; })
                    .map(function (v) {
                        return { mid: v.ID, interno: v.INTERNO, placa: v.Placa };
                    });
                renderMap();
            } catch (err) {
                console.warn("Error cargando vehículos:", err);
                vehiculos = [];
            } finally {
                vehiculosLoading = null;
            }
        })();
        return vehiculosLoading;
    }

    function normalizar(s) {
        return String(s == null ? "" : s)
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .trim();
    }

    function buscarVehiculoPorInterno(val) {
        const v = normalizar(val);
        if (!v) return null;
        return vehiculos.find(function (x) {
            return normalizar(x.interno) === v;
        }) || null;
    }

    // ===== ¿El bus ya está en la lista de espera? (v1.28.1) =====
    // El despacho manual es para el bus que NO está en la lista (no lo vio el
    // GPS, se varó...). Si ya está, se despacha desde la lista con "Asignar",
    // para respetar el turno: aquí se avisa y no se deja enviar.
    // Excepción: el de la lista que no trae conductor en Sonar. "Asignar" no lo
    // puede despachar (no hay a quién asignarle el viaje) y lo manda aquí; se
    // avisa igual, pero sí se deja.
    let enviandoManual = false;

    function soloNumeroBus(v) {
        // "0742", "742 " y "742" son el mismo bus.
        return String(v == null ? "" : v).replace(/[^0-9A-Za-z]/g, "").toUpperCase().replace(/^0+(?=.)/, "");
    }

    function filaDelBus(interno, mid) {
        const n = soloNumeroBus(interno);
        return rows.find(function (r) {
            return (mid && r.vehicle_id && String(r.vehicle_id) === String(mid)) ||
                (n && soloNumeroBus(r.interno) === n);
        }) || null;
    }

    function conductorDeFila(row) {
        const d = String((row && row.driver_id) || "").trim();
        return d === "0" ? "" : d;
    }

    function turnoEnLista(row) {
        // El mismo número que se ve en la tabla: dentro de su itinerario.
        const it = row.itinerario || "Sin itinerario";
        const grupo = rows.filter(function (r) { return (r.itinerario || "Sin itinerario") === it; }).sort(ordenFila);
        return "turno " + (grupo.indexOf(row) + 1) + " de " + it;
    }

    // v1.40.0: desde el centro comercial / Almacentro, la lista de espera de allá (la de este archivo es la del aeropuerto)
    function filaCcDelBus(interno) {
        if (!manualOpcionesActuales || !interno) return null;
        const cc = window.CentroComercial;
        return cc && cc.enLista ? cc.enLista(interno) : null;
    }

    function avisarSiEstaEnLista() {
        const caja = document.getElementById("manualEnLista");
        const enviar = document.getElementById("manualSubmit");
        if (!caja || !enviar) return null;
        const v = buscarVehiculoPorInterno(document.getElementById("manualInterno").value.trim());
        const cc = v ? filaCcDelBus(v.interno) : null;
        if (cc) {
            const b = escapeHtml(cc.interno);
            if (cc.conductor) {
                caja.className = "ya-en-lista bloquea";
                caja.innerHTML = `<strong>El ${b} ya está en la lista de espera</strong> (${escapeHtml(cc.donde)}).<br>` +
                    "Se despacha desde la lista, para respetar el turno; allí también puede escoger otro itinerario de subida." +
                    '<button type="button" class="btn btn-primary" id="manualIrLista">Despacharlo desde la lista</button>';
                if (!enviandoManual) enviar.disabled = true;
            } else {
                caja.className = "ya-en-lista deja";
                caja.innerHTML = `<strong>El ${b} está en la lista de espera</strong> (${escapeHtml(cc.donde)}).<br>` +
                    "No trae conductor en Sonar, por eso se despacha aquí: escoja quién va manejando.";
                if (!enviandoManual) enviar.disabled = false;
            }
            caja.hidden = false;
            return null;
        }
        const row = v ? filaDelBus(v.interno, v.mid) : null;
        if (!row) {
            caja.hidden = true;
            caja.innerHTML = "";
            if (!enviandoManual) enviar.disabled = false;
            return null;
        }
        const bus = escapeHtml(row.interno || v.interno);
        const donde = escapeHtml(turnoEnLista(row)) +
            (row.llegada_aeropuerto ? ", llegó a las " + escapeHtml(formatHora(row.llegada_aeropuerto)) : "");
        if (conductorDeFila(row)) {
            caja.className = "ya-en-lista bloquea";
            caja.innerHTML = `<strong>El ${bus} ya está en la lista de espera</strong> (${donde}).<br>` +
                "Se despacha desde la lista, para respetar el turno. Por el despacho manual no se puede." +
                '<button type="button" class="btn btn-primary" id="manualIrLista">Despacharlo desde la lista</button>';
            if (!enviandoManual) enviar.disabled = true;
        } else {
            caja.className = "ya-en-lista deja";
            caja.innerHTML = `<strong>El ${bus} está en la lista de espera</strong> (${donde}).<br>` +
                "No trae conductor en Sonar, por eso se despacha aquí: escoja quién va manejando.";
            if (!enviandoManual) enviar.disabled = false;
        }
        caja.hidden = false;
        return row;
    }

    function refrescarAvisoManual() {
        const m = document.getElementById("manualModal");
        if (m && !m.hidden) avisarSiEstaEnLista();
    }

    function buscarConductorPorNombre(val) {
        const v = normalizar(val);
        if (!v) return null;
        return conductores.find(function (c) {
            return normalizar(c.nombre) === v;
        }) || null;
    }

    // ===== Combobox genérico (input + dropdown filtrable) =====
    function setupCombobox(opts) {
        // opts: { input, list, getItems, getValue, matches(item, q), renderItem(item), onSelect(item) }
        const input = opts.input;
        const list = opts.list;
        let activeIndex = -1;
        let resultados = [];

        function abrir() {
            const q = input.value;
            const items = opts.getItems();
            resultados = q.trim()
                ? items.filter(function (it) { return opts.matches(it, q); })
                : items.slice(0, 100);
            renderLista();
            list.hidden = false;
        }

        function cerrar() {
            list.hidden = true;
            activeIndex = -1;
        }

        function renderLista() {
            if (!resultados.length) {
                list.innerHTML = '<div class="combobox-empty">Sin resultados</div>';
                return;
            }
            list.innerHTML = resultados.slice(0, 50).map(function (it, idx) {
                const html = opts.renderItem(it);
                return `<div class="combobox-item${idx === activeIndex ? " active" : ""}" role="option" data-idx="${idx}">${html}</div>`;
            }).join("");
        }

        function seleccionar(idx) {
            const it = resultados[idx];
            if (!it) return;
            input.value = opts.getValue(it);
            cerrar();
            if (opts.onSelect) opts.onSelect(it);
        }

        input.addEventListener("focus", abrir);
        input.addEventListener("input", function () {
            activeIndex = -1;
            abrir();
            if (opts.onChange) opts.onChange();
        });
        input.addEventListener("keydown", function (ev) {
            if (list.hidden) {
                if (ev.key === "ArrowDown" || ev.key === "Enter") { abrir(); ev.preventDefault(); }
                return;
            }
            if (ev.key === "ArrowDown") {
                activeIndex = Math.min(resultados.length - 1, activeIndex + 1);
                renderLista();
                ev.preventDefault();
            } else if (ev.key === "ArrowUp") {
                activeIndex = Math.max(0, activeIndex - 1);
                renderLista();
                ev.preventDefault();
            } else if (ev.key === "Enter") {
                if (activeIndex >= 0) {
                    seleccionar(activeIndex);
                    ev.preventDefault();
                }
            } else if (ev.key === "Escape") {
                cerrar();
            }
        });
        // Click en un item del dropdown
        list.addEventListener("mousedown", function (ev) {
            const el = ev.target.closest(".combobox-item");
            if (!el) return;
            ev.preventDefault(); // evita perder el foco antes del click
            const idx = parseInt(el.dataset.idx, 10);
            if (Number.isFinite(idx)) seleccionar(idx);
        });
        // Cerrar al hacer clic fuera
        document.addEventListener("mousedown", function (ev) {
            if (!list.hidden && !input.parentElement.contains(ev.target)) cerrar();
        });

        return { abrir, cerrar };
    }

    function extraerBase(email) {
        if (!email) return "";
        const m = String(email).match(/BASE\s*\d+/i);
        return m ? m[0].toUpperCase().replace(/\s+/, " ") : "";
    }

    // v1.41.1 (17-dic-2026): la base del conductor. Antes salía SOLO del correo de la hoja de Sonar (base2@...) y la
    // mitad de los conductores no la tiene ahí (195 de 397): la casilla "Base" del despacho manual quedaba vacía. Ahora,
    // como en la pestaña del centro comercial: primero la de la programación del día (CombuAsigna: programacion_turnos,
    // por la cédula; la de hoy, o la de ayer si el turno empezó ayer) y, si no está programado, la del correo.
    const BASES_PROG_MS = 5 * 60000;
    let basesProg = null;            // cédula sin ceros adelante -> "BASE 2"
    let basesProgEn = 0, basesProgFallo = 0, basesProgPidiendo = null;

    function fechaColombia(dias) {   // la fecha de Colombia (UTC-5, sin horario de verano), corrida tantos días
        return new Date(Date.now() - 5 * 3600000 + (dias || 0) * 86400000).toISOString().slice(0, 10);
    }

    function textoBaseProg(x) {
        const s = String(x || "").trim().toUpperCase().replace(/\s+/g, " ");
        if (/^\d+$/.test(s)) return "BASE " + s;          // "3" -> "BASE 3"
        return s.replace(/^BASE ?(\d+)$/, "BASE $1");     // "BASE3" -> "BASE 3"
    }

    function cargarBasesProg() {
        if (GESTOR) return Promise.resolve(null);
        if (basesProg && Date.now() - basesProgEn < BASES_PROG_MS) return Promise.resolve(basesProg);
        if (basesProgPidiendo) return basesProgPidiendo;
        if (Date.now() - basesProgFallo < 60000) return Promise.resolve(basesProg);   // falló hace poco: no insistir
        basesProgPidiendo = (async function () {
            try {
                const { data, error } = await client.from(cfg.TABLA_PROGRAMACION_TURNOS || "programacion_turnos")
                    .select("dni,base,fecha")
                    .gte("fecha", fechaColombia(-1)).lte("fecha", fechaColombia(0))
                    .order("fecha", { ascending: false })
                    .limit(3000);
                if (error) throw error;
                const m = {};
                (data || []).forEach(function (r) {
                    const k = claveCedula(r.dni), b = textoBaseProg(r.base);
                    if (k && b && !m[k]) m[k] = b;      // la más nueva (hoy antes que ayer)
                });
                basesProg = m;
                basesProgEn = Date.now();
            } catch (e) {
                basesProgFallo = Date.now();
                console.warn("Bases de la programación:", e && e.message);
            } finally {
                basesProgPidiendo = null;
            }
            return basesProg;
        })();
        return basesProgPidiendo;
    }

    function baseDelConductor(c) {
        if (!c) return "";
        const k = claveCedula(c.cedula);
        return (k && basesProg && basesProg[k]) || textoBaseProg(extraerBase(c.email));   // "BASE3" -> "BASE 3"
    }

    function actualizarCamposVehiculo() {
        const inputInterno = document.getElementById("manualInterno");
        const inputMid = document.getElementById("manualMid");
        const v = buscarVehiculoPorInterno(inputInterno.value);
        inputMid.value = v ? v.mid : "";
        avisarSiEstaEnLista();
        conductorDelBusEnManual(v);   // v1.35.0
    }

    function actualizarCamposConductor() {
        const inputCond = document.getElementById("manualConductor");
        const inputDrvId = document.getElementById("manualDriverId");
        const inputBase = document.getElementById("manualBase");
        const c = buscarConductorPorNombre(inputCond.value);
        inputDrvId.value = c ? c.dr_id : "";
        inputBase.value = c ? baseDelConductor(c) : "";   // v1.41.1: la de la programación del día (o la del correo)
        // v1.41.1: si la programación todavía no se ha leído (o ya está vieja), se lee y se vuelve a poner, si sigue el mismo
        if (c && (!basesProg || Date.now() - basesProgEn >= BASES_PROG_MS)) {
            cargarBasesProg().then(function () {
                if (buscarConductorPorNombre(inputCond.value) === c) inputBase.value = baseDelConductor(c);
            });
        }
    }

    function abrirManualModal(opciones) {
        if (GESTOR) return; // v1.30.0: los gestores no despachan
        const modal = document.getElementById("manualModal");
        const selItin = document.getElementById("manualItin");
        const deCc = opciones && Array.isArray(opciones.itins) ? opciones : null;   // v1.37.0: viene del centro comercial
        manualOpcionesActuales = deCc;
        // v1.40.0: desde el centro comercial / Almacentro el título y una nota lo dicen (solo itinerarios de subida)
        document.getElementById("manualTitle").textContent = deCc ? "Despacho manual de subida" : "Despacho manual";
        const nota = document.getElementById("manualDe");
        if (nota) { nota.textContent = (deCc && deCc.nota) || ""; nota.hidden = !(deCc && deCc.nota); }

        // Itinerarios permitidos para despacho manual
        const PERMITIDOS = ["4501", "4503", "4507"];
        const itins = deCc ? deCc.itins : (cfg.ITINERARIOS || []).filter(function (i) { return PERMITIDOS.includes(i.id); });
        manualItinsActuales = itins;
        selItin.innerHTML = '<option value="">Selecciona itinerario...</option>' +
            itins.map(function (i) {
                // v1.40.0: desde el centro comercial, solo el nombre (sin el grupo)
                return deCc ? `<option value="${escapeHtml(i.id)}">${escapeHtml(i.etiqueta || i.nombre)}</option>`
                    : `<option value="${escapeHtml(i.id)}">${escapeHtml(i.nombre)} (${escapeHtml(i.grupo)})</option>`;
            }).join("");

        document.getElementById("manualInterno").value = "";
        document.getElementById("manualMid").value = "";
        document.getElementById("manualBase").value = "";
        document.getElementById("manualConductor").value = "";
        document.getElementById("manualDriverId").value = "";
        manualBioSeq++;
        manualBioAuto = "";
        manualBioInterno = "";
        pintarNotaBio(document.getElementById("manualBio"), null);
        cargarBasesProg();   // v1.41.1: la base de cada conductor según la programación del día
        document.getElementById("manualObs").value = (deCc && deCc.obs) || "";
        if (deCc && deCc.elegido) selItin.value = deCc.elegido;
        document.getElementById("manualError").hidden = true;
        const cajaLista = document.getElementById("manualEnLista");
        if (cajaLista) { cajaLista.hidden = true; cajaLista.innerHTML = ""; }
        document.getElementById("manualSubmit").disabled = false;

        const aviso = [];
        if (!vehiculos.length) aviso.push("Sin vehículos cargados");
        if (!conductores.length) aviso.push("Sin conductores cargados");
        if (aviso.length) {
            const err = document.getElementById("manualError");
            err.textContent = aviso.join(" · ") + " — revisa la conexión / RLS";
            err.hidden = false;
        }

        modal.hidden = false;
        setTimeout(function () { document.getElementById("manualInterno").focus(); }, 50);
    }

    function cerrarManualModal() {
        document.getElementById("manualModal").hidden = true;
    }

    async function submitManual(ev) {
        ev.preventDefault();
        const submitBtn = document.getElementById("manualSubmit");
        const errorBox = document.getElementById("manualError");

        // Vehículo (resuelto por interno)
        const internoVal = document.getElementById("manualInterno").value.trim();
        const v = buscarVehiculoPorInterno(internoVal);
        const mId = v ? v.mid : "";
        const interno = v ? String(v.interno || "") : internoVal;
        const placa = v ? String(v.placa || "") : "";

        // Conductor (resuelto por nombre)
        const condVal = document.getElementById("manualConductor").value.trim();
        const c = buscarConductorPorNombre(condVal);
        const drvId = c ? c.dr_id : "";
        const driverNombre = c ? c.nombre : condVal;

        const itinerary = document.getElementById("manualItin").value;
        const observaciones = document.getElementById("manualObs").value.trim();

        if (!mId) { errorBox.textContent = "Selecciona un interno válido de la lista (MID requerido)."; errorBox.hidden = false; return; }
        // v1.40.0: desde el centro comercial / Almacentro, el bus de esa lista con conductor se despacha desde la lista
        const enCc = filaCcDelBus(interno);
        if (enCc && enCc.conductor) {
            avisarSiEstaEnLista();
            errorBox.textContent = "El " + enCc.interno + " ya está en la lista de espera (" + enCc.donde + "): despáchelo desde la lista.";
            errorBox.hidden = false;
            return;
        }
        const enLista = filaDelBus(interno, mId);
        if (enLista && conductorDeFila(enLista)) {
            avisarSiEstaEnLista();
            errorBox.textContent = "El " + (enLista.interno || interno) + " ya está en la lista de espera (" +
                turnoEnLista(enLista) + "): despáchelo desde la lista.";
            errorBox.hidden = false;
            return;
        }
        if (!drvId) { errorBox.textContent = "Selecciona un conductor válido de la lista (Driver ID requerido)."; errorBox.hidden = false; return; }
        if (!itinerary) { errorBox.textContent = "Selecciona un itinerario."; errorBox.hidden = false; return; }

        const itinObj = (manualItinsActuales || []).find(function (i) { return i.id === itinerary; }) ||
            (cfg.ITINERARIOS || []).find(function (i) { return i.id === itinerary; });

        const detalleHtml = `
            <div><strong>Bus:</strong> ${escapeHtml(interno || mId)}${placa ? ` <span class="placa-tag">${escapeHtml(placa)}</span>` : ""}</div>
            <div><strong>Conductor:</strong> ${escapeHtml(driverNombre)} (${escapeHtml(drvId)})</div>
            <div><strong>Itinerario:</strong> ${escapeHtml(itinObj?.nombre || itinerary)}</div>
            ${observaciones ? `<div><strong>Observación:</strong> ${escapeHtml(observaciones)}</div>` : ""}
            ${enLista ? `<div><strong>En la lista:</strong> ${escapeHtml(turnoEnLista(enLista))} (sin conductor en Sonar)</div>` : ""}
            ${enCc && !enLista ? `<div><strong>En la lista:</strong> ${escapeHtml(enCc.donde)} (sin conductor en Sonar)</div>` : ""}
        `;
        const ok = await mostrarConfirmacion({
            titulo: "Confirmar despacho manual",
            mensaje: "Se enviará la orden a Sonar y quedará registrada en Despachos realizados.",
            detalle: detalleHtml,
            textoConfirmar: "Sí, despachar",
            textoCancelar: "Revisar",
            tipo: "info",
        });
        if (!ok) return;

        errorBox.hidden = true;
        submitBtn.disabled = true;
        submitBtn.textContent = "Enviando...";
        enviandoManual = true;

        try {
            const resp = await fetch(cfg.SONAR_DISPATCH_URL, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    apikey: cfg.SUPABASE_ANON_KEY,
                    Authorization: "Bearer " + cfg.SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({ mId, itinerary, drvId, observaciones }),
            });
            const data = await resp.json().catch(function () { return {}; });
            if (!resp.ok || data.success === false) {
                throw new Error(data.message || data.error || ("HTTP " + resp.status));
            }

            const regId = data?.data?.regId || "";
            if (regId) {
                try {
                    const { error } = await client.from(cfg.TABLA_REALIZADOS).insert({
                        reg_id: regId,
                        vehicle_id: mId,
                        interno: interno || mId,
                        placa: placa,
                        itinerario_id: itinerary,
                        itinerario: itinObj?.nombre || "",
                        driver_id: drvId,
                        observaciones: observaciones,
                        pasajeros: 0,
                        created_by: currentUser?.id || null,
                    });
                    if (error) console.warn("Insert despachos_realizados (manual) falló:", error);
                } catch (e) {
                    console.warn("No se pudo guardar el despacho manual local:", e);
                }
            }

            cerrarManualModal();
            showToast("ok", `Despacho manual asignado${regId ? " · regId: " + regId : ""}`);
            if (window.CentroComercial && window.CentroComercial.despachado) window.CentroComercial.despachado();
        } catch (err) {
            errorBox.textContent = "Error: " + (err.message || String(err));
            errorBox.hidden = false;
        } finally {
            enviandoManual = false;
            submitBtn.disabled = false;
            submitBtn.textContent = "Enviar despacho";
        }
    }

    function initManualModal() {
        const modal = document.getElementById("manualModal");
        if (!modal) return;
        modal.querySelectorAll("[data-close]").forEach(function (btn) {
            btn.addEventListener("click", cerrarManualModal);
        });
        modal.addEventListener("click", function (ev) {
            if (ev.target === modal) cerrarManualModal();
        });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !modal.hidden) cerrarManualModal();
        });
        document.getElementById("manualForm").addEventListener("submit", submitManual);
        const cajaLista = document.getElementById("manualEnLista");
        if (cajaLista) {
            cajaLista.addEventListener("click", function (ev) {
                if (!ev.target.closest("#manualIrLista")) return;
                const v = buscarVehiculoPorInterno(document.getElementById("manualInterno").value.trim());
                // v1.40.0: si es de la lista del centro comercial / Almacentro, se despacha allá (turno y salto), con el
                // itinerario que ya había escogido aquí
                const cc = v ? filaCcDelBus(v.interno) : null;
                if (cc && window.CentroComercial && window.CentroComercial.despacharBus) {
                    const it = document.getElementById("manualItin").value;
                    cerrarManualModal();
                    window.CentroComercial.despacharBus(cc.interno, it);
                    return;
                }
                const row = v ? filaDelBus(v.interno, v.mid) : null;
                cerrarManualModal();
                if (row) openAssignModal(row);
            });
        }

        // Combobox de vehículos: filtra por interno o placa
        const inputInterno = document.getElementById("manualInterno");
        const listInterno = inputInterno.parentElement.querySelector(".combobox-list");
        setupCombobox({
            input: inputInterno,
            list: listInterno,
            getItems: function () { return vehiculos; },
            getValue: function (v) { return v.interno != null ? String(v.interno) : ""; },
            matches: function (v, q) {
                const n = normalizar(q);
                return normalizar(v.interno).includes(n) ||
                    normalizar(v.placa).includes(n) ||
                    normalizar(v.mid).includes(n);
            },
            renderItem: function (v) {
                return `<span class="combobox-item-title">${escapeHtml(v.interno || "")}</span>` +
                    `<span class="combobox-item-meta">${escapeHtml(v.placa || "")} · MID ${escapeHtml(v.mid)}</span>`;
            },
            onSelect: actualizarCamposVehiculo,
            onChange: actualizarCamposVehiculo,
        });

        // Combobox de conductores: filtra por nombre o cédula
        const inputCond = document.getElementById("manualConductor");
        const listCond = inputCond.parentElement.querySelector(".combobox-list");
        setupCombobox({
            input: inputCond,
            list: listCond,
            getItems: function () { return conductores; },
            getValue: function (c) { return c.nombre || ""; },
            matches: function (c, q) {
                const n = normalizar(q);
                return normalizar(c.nombre).includes(n) ||
                    normalizar(c.cedula).includes(n) ||
                    normalizar(c.dr_id).includes(n);
            },
            renderItem: function (c) {
                const base = baseDelConductor(c);   // v1.41.1
                const meta = [c.cedula ? "Cédula " + c.cedula : "", base, "ID " + c.dr_id].filter(Boolean).join(" · ");
                return `<span class="combobox-item-title">${escapeHtml(c.nombre)}</span>` +
                    `<span class="combobox-item-meta">${escapeHtml(meta)}</span>`;
            },
            onSelect: actualizarCamposConductor,
            onChange: actualizarCamposConductor,
        });

        const btn = document.getElementById("btnManualDispatch");
        if (btn) {
            btn.addEventListener("click", async function () {
                const tareas = [];
                if (!vehiculos.length) tareas.push(cargarVehiculos());
                if (!conductores.length) tareas.push(cargarConductores());
                if (tareas.length) await Promise.all(tareas);
                abrirManualModal();
            });
        }
    }

    // ============== v1.30.0: versión de los GESTORES (gestores.html) ==============
    // Entran con la cédula (como en la app del Personal) y sin sesión. Ven el mapa, las listas, los vuelos, la subida y
    // los turnos igual que el despachador, pero no despachan, no cancelan ni ocultan. En Realizados solo salen las
    // salidas del aeropuerto de hoy, para colocar los pasajeros de cada vuelo en el bus en que se fueron, y arriba se
    // avisa qué buses salieron sin pasajeros anotados. Lo anotado va a la misma hoja de la app del Personal.
    const RPC_GESTOR_DATOS = "aeropuerto_gestor_datos";
    const RPC_GESTOR_TABLERO = "vuelos_gestor_tablero";
    const RPC_GESTOR_ANOTAR = "vuelos_gestor_anotar";
    const RPC_GESTOR_QUITAR = "vuelos_gestor_quitar";
    const RPC_GESTOR_PASAJEROS = "aeropuerto_gestor_pasajeros";   // v1.31.0: los pasajeros de una salida, sin vuelo
    // v1.34.0: los gestores ponen pasajeros también en las SUBIDAS al aeropuerto de Terminal del Norte, Exposiciones y
    // CC San Diego / Almacentro. En Salidas se escoge el punto (queda guardado en el celular). Lo del aeropuerto es igual.
    const PUNTOS_GESTOR = [
        { id: "aeropuerto", nombre: "Aeropuerto", corto: "Aeropuerto", desde: "del aeropuerto",
          itins: ["4501", "4503", "4507", "4413", "3385"] },
        { id: "terminal", nombre: "Terminal del Norte", corto: "Terminal del Norte", desde: "de Terminal del Norte",
          itins: ["4500"] },
        { id: "exposiciones", nombre: "Exposiciones", corto: "Exposiciones", desde: "de Exposiciones",
          itins: ["4502"] },
        { id: "ccsandiego", nombre: "CC San Diego / Almacentro", corto: "CC San Diego / Almacentro",
          desde: "de CC San Diego / Almacentro", itins: ["4504", "4505"] },
    ];
    // Los nombres de Sonar de las subidas (config.js no los tiene todos) y a dónde van: al aeropuerto.
    const NOMBRE_ITIN_SUBIDA = {
        "4500": "Terminalnorte-autopista-aeropuerto", "4502": "Nutibara-exposiciones-tunel-aeropuerto",
        "4504": "ccsandiego-tunel-aeropuerto", "4505": "Almacentro-Tunel-Aeropuerto",
    };
    const LS_PUNTO = "aero_gestor_punto";
    let puntoGestor = leerPuntoGestor();
    let salidasPunto = [];           // las salidas de hoy del punto escogido (si no es el aeropuerto)
    let salidasPuntoDe = "";         // de qué punto son
    let resumenPuntos = null;        // { punto: { salidas, faltan } } para los botones de arriba

    function leerPuntoGestor() {
        try {
            const v = localStorage.getItem(LS_PUNTO);
            return PUNTOS_GESTOR.some(function (p) { return p.id === v; }) ? v : "aeropuerto";
        } catch (_) { return "aeropuerto"; }
    }
    function puntoActual() {
        return PUNTOS_GESTOR.find(function (p) { return p.id === puntoGestor; }) || PUNTOS_GESTOR[0];
    }
    // ¿Ya llegó la lista del punto que se está viendo?
    function listoPunto() {
        return puntoGestor === "aeropuerto" ? realizadosListo : salidasPuntoDe === puntoGestor;
    }
    // Una salida por su id, sea del aeropuerto o del punto escogido.
    function buscarSalida(id) {
        return realizados.find(function (x) { return String(x.id) === String(id); }) ||
            salidasPunto.find(function (x) { return String(x.id) === String(id); }) || null;
    }
    const AVISO_FALTAN_MS = 2 * 60 * 60 * 1000;      // el aviso de arriba: lo que salió en las últimas 2 horas
    const VUELO_ANTES_MS = 150 * 60 * 1000;          // vuelos para un bus: aterrizaron hasta 2 h 30 antes de que saliera...
    const VUELO_DESPUES_MS = 10 * 60 * 1000;         // ...o hasta 10 min después (la hora del tablero no es exacta)
    const SALE_TRAS_ATERRIZAR_MS = 25 * 60 * 1000;   // la gente sale unos 25 min después de aterrizar
    const CUPO_BUS = 19;
    const LS_MOTIVO_SALIDA = "aero_gestor_motivo";
    let tableroGestor = null;        // lo de vuelos_gestor_tablero: vuelos del día y lo anotado
    let tableroGestorEn = 0;
    let tableroGestorCargando = null;
    let tableroGestorError = "";     // v1.30.1: por qué no llegó lo anotado (se muestra y se reintenta solo)
    let tableroReintento = null;
    let tableroEspera = 5000;
    let gestorRealizadosTimer = null;
    let pasSalida = null;            // la salida que se está llenando en la ventana
    let realizadosListo = false;     // v1.31.0: ya llegó la lista de salidas una vez

    // Para el despachador lee la tabla con su sesión; para el gestor, la función de la base con su cédula.
    async function consultar(que, consulta) {
        if (GESTOR) return leerGestor(que);
        const { data, error } = await consulta();
        if (error) throw error;
        return data;
    }

    async function leerGestor(que) {
        if (!gestorYo) throw new Error("Escriba su cédula");
        const { data, error } = await client.rpc(RPC_GESTOR_DATOS, { p_dni: gestorYo.dni, p_que: que });
        if (error) throw error;
        if (data && (data.no_es || data.no_gestor)) {
            sacarGestor("Su cédula ya no está habilitada para esta app.");
            throw new Error("Cédula no habilitada");
        }
        if (!data || !data.ok) throw new Error((data && data.error) || "La base no respondió");
        return data.filas || [];
    }

    // Los vuelos del día y lo anotado (el mismo tablero de la app del Personal). Si falla, se queda con lo último.
    function cargarTableroGestor(forzar) {
        if (!GESTOR || !gestorYo) return Promise.resolve(null);
        if (!forzar && tableroGestor && Date.now() - tableroGestorEn < 20000) return Promise.resolve(tableroGestor);
        if (tableroGestorCargando) return tableroGestorCargando;
        tableroGestorCargando = (async function () {
            try {
                const { data, error } = await client.rpc(RPC_GESTOR_TABLERO, { p_dni: gestorYo.dni });
                if (error) throw error;
                if (data && (data.no_es || data.no_gestor)) {
                    sacarGestor("Su cédula ya no está habilitada para esta app.");
                    return null;
                }
                if (!data || !data.ok) throw new Error("El tablero no respondió");
                tableroGestor = data;
                tableroGestorEn = Date.now();
                tableroGestorError = "";
                tableroEspera = 5000;
                renderRealizados();
                return data;
            } catch (err) {
                console.warn("Tablero de los gestores:", err);
                // v1.30.1: se reintenta solo, pronto (5 s, 10, 20... hasta 60), y se dice qué pasó
                tableroGestorError = mensajeError(err);
                if (!tableroReintento) {
                    tableroReintento = setTimeout(function () {
                        tableroReintento = null;
                        if (navigator.onLine) cargarTableroGestor(true);
                    }, tableroEspera);
                    tableroEspera = Math.min(tableroEspera * 2, 60000);
                }
                if (!tableroGestor) renderRealizados();
                return tableroGestor;
            } finally {
                tableroGestorCargando = null;
            }
        })();
        return tableroGestorCargando;
    }

    // El día de la operación va de 2:30 a 2:30.
    function inicioDiaOperativo() {
        const d = new Date();
        const ini = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 2, 30, 0, 0);
        if (d < ini) ini.setDate(ini.getDate() - 1);
        return ini.getTime();
    }

    function horaCorta(t) {
        const d = new Date(t);
        return isNaN(d.getTime()) ? "" : d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
    }

    function esBajadaAeropuerto(r) {
        return ITINERARIOS_BAJAN.has(String(r.itinerario_id || "")) || NOMBRES_BAJAN.has(normalizarItinerario(r.itinerario));
    }

    // Un "CANCELADO" que llega más de 1 hora después del despacho no es un cancelado: el despachador solo puede cancelar
    // en la primera hora; después es el cierre del viaje (el 12-nov, los 82 así de las bajadas habían llegado a su
    // destino). Para decir si el bus salió, solo cuenta el cancelado de verdad.
    function canceladoDeVerdad(r) {
        if (r.estado !== "CANCELADO") return false;
        const c = new Date(r.cancelled_at).getTime();
        const s = new Date(r.created_at).getTime();
        if (isNaN(c) || isNaN(s)) return true;
        return c - s <= CANCEL_WINDOW_MS;
    }

    function destinoDe(r) {
        const id = String(r.itinerario_id || "");
        if (NOMBRE_ITIN_SUBIDA[id]) return "Aeropuerto";   // v1.34.0: las subidas de los otros puntos van al aeropuerto
        return DESTINO_BAJADA[id] || r.itinerario || "";
    }

    // v1.31.1: el itinerario con el nombre que ve el despachador (el de config.js) y su número de Sonar
    function itinerarioDe(r) {
        const id = String(r.itinerario_id || "");
        const it = (cfg.ITINERARIOS || []).find(function (i) { return i.id === id; });
        return { id: id, nombre: (it && it.nombre) || NOMBRE_ITIN_SUBIDA[id] || r.itinerario || id };
    }

    // Las salidas de hoy del punto escogido (no canceladas de verdad), la más nueva primero. v1.34.0: el aeropuerto
    // (sus bajadas, de "realizados") o la subida de Terminal del Norte, Exposiciones o CC San Diego / Almacentro.
    function salidasDeHoy() {
        const desde = inicioDiaOperativo();
        const p = puntoActual();
        const aero = p.id === "aeropuerto";
        const fuente = aero ? realizados : (salidasPuntoDe === p.id ? salidasPunto : []);
        return fuente.filter(function (r) {
            const s = new Date(r.created_at).getTime();
            const delPunto = aero ? esBajadaAeropuerto(r) : p.itins.indexOf(String(r.itinerario_id || "")) >= 0;
            return delPunto && !canceladoDeVerdad(r) && !isNaN(s) && s >= desde;
        }).sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
    }

    // v1.34.0: las salidas de hoy del punto escogido (Terminal del Norte, Exposiciones o CC San Diego / Almacentro)
    async function cargarSalidasPunto() {
        const p = puntoActual();
        if (p.id === "aeropuerto") return cargarRealizados();
        try {
            const filas = await leerGestor("salidas_" + p.id);
            if (puntoGestor !== p.id) return;   // mientras tanto escogió otro punto
            salidasPunto = Array.isArray(filas) ? filas : [];
            salidasPuntoDe = p.id;
            setConnection("ok");
            if (pendientes.length && !enviando) enviarPendientes();   // volvió la señal
            renderRealizados();
        } catch (err) {
            console.warn("Error cargando las salidas de " + p.nombre + ":", err);
            setConnection(navigator.onLine ? "err" : "offline");
            if (salidasPuntoDe === p.id) return;   // una falla suelta no borra la lista que ya se ve
            const box = document.getElementById("realizadosBox");
            if (box && puntoGestor === p.id) box.innerHTML = `<div class="loading">Error: ${escapeHtml(mensajeError(err))}</div>`;
        }
    }

    // v1.34.0: cuántas salidas lleva hoy cada punto y cuántas siguen sin pasajeros (los botones de arriba)
    async function cargarResumenPuntos() {
        try {
            const r = await leerGestor("resumen");
            resumenPuntos = r && !Array.isArray(r) && typeof r === "object" ? r : {};
            pintarPuntos();
        } catch (err) {
            console.warn("Resumen de los puntos:", err);   // los botones siguen sin la cuenta
        }
    }

    // Los botones de arriba: el punto donde está el gestor y cuántas le faltan a cada uno.
    function pintarPuntos() {
        const box = document.getElementById("puntosGestor");
        if (!box) return;
        const actual = puntoActual();
        box.innerHTML = PUNTOS_GESTOR.map(function (p) {
            const r = resumenPuntos && resumenPuntos[p.id];
            let faltan = r ? Number(r.faltan) || 0 : null;
            let salidas = r ? Number(r.salidas) || 0 : null;
            if (p.id === actual.id && listoPunto()) {   // el punto abierto: con la lista que se ve (y lo pendiente)
                const s = salidasDeHoy();
                salidas = s.length;
                faltan = s.filter(function (x) { return !vistaPasajeros(x).puesto; }).length;
            }
            const cuenta = faltan === null || !salidas ? ""
                : faltan > 0 ? `<span class="pg-punto-n pg-punto-falta" title="${faltan} sin pasajeros">${faltan}</span>`
                : '<span class="pg-punto-n pg-punto-ok" title="Todas con pasajeros">✓</span>';
            const activo = p.id === actual.id;
            return `<button type="button" role="tab" class="pg-punto${activo ? " activo" : ""}" data-punto="${p.id}" ` +
                `aria-selected="${activo ? "true" : "false"}">${escapeHtml(p.corto)}${cuenta}</button>`;
        }).join("");
    }

    function cambiarPunto(id) {
        if (id === puntoGestor || !PUNTOS_GESTOR.some(function (p) { return p.id === id; })) return;
        puntoGestor = id;
        try { localStorage.setItem(LS_PUNTO, id); } catch (_) { /* queda solo mientras esté abierta */ }
        realizadosPage = 1;
        if (id !== "aeropuerto" && salidasPuntoDe !== id) { salidasPunto = []; salidasPuntoDe = ""; }
        renderRealizados();
        refrescarGestor({ tab: true });
    }

    // v1.31.0 (sin vuelos): una salida ya tiene pasajeros si un gestor los puso (aunque sea 0: "salió vacío") o si la
    // casilla del despacho tiene más de 0 (la pudo llenar el despachador en su Realizados).
    function pasajerosPuestos(r) {
        return !!r.gestor || (Number(r.pasajeros) || 0) > 0;
    }

    function renderRealizadosGestor() {
        const box = document.getElementById("realizadosBox");
        const subtitle = document.getElementById("realizadosSubtitle");
        const badge = document.getElementById("tabRealizadosBadge");
        const pager = document.getElementById("realizadosPager");
        const pagerInfo = document.getElementById("pagerInfo");
        const pagerPrev = document.getElementById("pagerPrev");
        const pagerNext = document.getElementById("pagerNext");
        const salidas = salidasDeHoy();
        const faltan = salidas.filter(function (r) { return !vistaPasajeros(r).puesto; });   // v1.33.0: lo pendiente cuenta
        const totalPas = salidas.reduce(function (s, r) { return s + vistaPasajeros(r).n; }, 0);
        const punto = puntoActual();     // v1.34.0
        const listo = listoPunto();
        pintarAvisoFaltan(listo ? faltan : []);
        pintarPuntos();
        const titulo = document.getElementById("realizadosTitulo");
        if (titulo) titulo.textContent = "Salidas " + punto.desde;

        if (badge) {
            badge.textContent = String(faltan.length);
            badge.classList.toggle("tab-badge-falta", faltan.length > 0);
            badge.title = faltan.length + " sin pasajeros";
        }
        if (subtitle) {
            subtitle.textContent = listo
                ? `Hoy ${salidas.length === 1 ? "salió 1 bus" : "salieron " + salidas.length + " buses"} ${punto.desde} · ` +
                  `${totalPas} pasajero${totalPas === 1 ? "" : "s"} · faltan ${faltan.length}`
                : "Cargando las salidas...";
        }

        const q = (realizadosSearch || "").toLowerCase().trim();
        let visibles = realizadosFiltroActivos ? faltan : salidas;   // el filtro aquí es "Solo los que faltan"
        if (q) {
            visibles = visibles.filter(function (r) {
                return realizadoMatchesSearch(r, q) || destinoDe(r).toLowerCase().includes(q) ||
                    itinerarioDe(r).nombre.toLowerCase().includes(q) ||
                    String(r.gestor || "").toLowerCase().includes(q);
            });
        }
        if (!visibles.length) {
            const txt = q ? "No hay resultados para su búsqueda"
                : !listo ? "Cargando las salidas " + punto.desde + "..."
                : realizadosFiltroActivos ? "No falta ningún bus: todos tienen los pasajeros puestos"
                : "Hoy no ha salido ningún bus " + punto.desde;
            box.innerHTML = `<div class="loading">${escapeHtml(txt)}</div>`;
            if (pager) pager.hidden = true;
            return;
        }

        const totalPaginas = Math.max(1, Math.ceil(visibles.length / REALIZADOS_PAGE_SIZE));
        if (realizadosPage > totalPaginas) realizadosPage = totalPaginas;
        if (realizadosPage < 1) realizadosPage = 1;
        const inicio = (realizadosPage - 1) * REALIZADOS_PAGE_SIZE;
        const paginaItems = visibles.slice(inicio, inicio + REALIZADOS_PAGE_SIZE);
        if (pager) {
            pager.hidden = totalPaginas <= 1;
            if (pagerInfo) pagerInfo.textContent = `Página ${realizadosPage} de ${totalPaginas} · ${visibles.length} salidas`;
            if (pagerPrev) pagerPrev.disabled = realizadosPage <= 1;
            if (pagerNext) pagerNext.disabled = realizadosPage >= totalPaginas;
        }

        const filas = paginaItems.map(function (r) {
            const v = vistaPasajeros(r);   // v1.33.0: con lo pendiente de mandar
            const puesto = v.puesto;
            const n = v.n;
            const quien = v.gestor ? `<span class="pg-quien">${escapeHtml(v.gestor)}</span>` : "";
            const itin = itinerarioDe(r);
            const dest = destinoDe(r);
            const pend = v.pendiente
                ? `<span class="pg-pend" title="Guardado en este celular; se envía solo cuando haya señal">${enviando ? "Enviando..." : "Pendiente de enviar"}</span>`
                : "";
            const celda = !puesto ? '<span class="pg-falta">Faltan pasajeros</span>'
                : n ? `<span class="pg-ok"><b>${n}</b> pasajero${n === 1 ? "" : "s"}</span>${pend || quien}`
                : `<span class="pg-ok pg-vacio">Salió vacío</span>${pend || quien}`;
            return `
                <tr class="${puesto ? "" : "pg-fila-falta"}">
                    <td class="hora">${escapeHtml(horaCorta(r.created_at))}</td>
                    <td class="hace">${escapeHtml(humanizeAge(r.created_at))}</td>
                    <td class="interno">${escapeHtml(r.interno || "")}<span class="pg-itin-movil">${escapeHtml(itin.nombre)}</span></td>
                    <td class="pg-itin"><span class="pg-itin-nombre">${escapeHtml(itin.nombre)}</span><span class="pg-itin-sub">${escapeHtml(itin.id)}${dest ? " · va a " + escapeHtml(dest) : ""}</span></td>
                    <td class="pg-celda">${celda}</td>
                    <td class="pg-accion"><button type="button" class="btn-colocar${puesto ? " btn-colocar-mas" : ""}" data-colocar="${escapeHtml(r.id)}">${puesto ? "Cambiar" : "Colocar"}</button></td>
                </tr>
            `;
        }).join("");
        box.innerHTML = `
            <table class="arrivals pg-tabla">
                <thead>
                    <tr><th>Salió</th><th>Hace</th><th>Bus</th><th>Itinerario</th><th>Pasajeros</th><th></th></tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        `;
        box.querySelectorAll("[data-colocar]").forEach(function (b) {
            b.addEventListener("click", function () { abrirColocar(b.getAttribute("data-colocar")); });
        });
    }

    function pintarAvisoFaltan(faltan) {
        const aviso = document.getElementById("avisoFaltan");
        if (!aviso) return;
        const desde = Date.now() - AVISO_FALTAN_MS;
        const recientes = (faltan || []).filter(function (r) { return new Date(r.created_at).getTime() >= desde; });
        aviso.hidden = !recientes.length;
        if (!recientes.length) return;
        const lista = recientes.slice(0, 4).map(function (r) {
            return `<span class="af-bus"><b>${escapeHtml(r.interno || "")}</b> ${escapeHtml(horaCorta(r.created_at))}</span>`;
        }).join(" ") + (recientes.length > 4 ? ` <span class="af-mas">y ${recientes.length - 4} más</span>` : "");
        aviso.querySelector(".af-txt").innerHTML =
            `<strong>Faltan pasajeros por colocar:</strong> ` +
            `${recientes.length === 1 ? "1 bus salió" : recientes.length + " buses salieron"} ${puntoActual().desde} sin anotar ` +
            `en las últimas 2 horas. ${lista}`;
    }

    // ---- La ventana "Colocar pasajeros" (v1.31.0: sin vuelos, solo el número) ----
    function abrirColocar(id) {
        const r = buscarSalida(id);   // v1.34.0: del aeropuerto o del punto escogido
        if (!r) return;
        pasSalida = r;
        const num = document.getElementById("pasNum");
        const v = vistaPasajeros(r);   // v1.33.0: si hay un número pendiente, ese
        num.value = String(v.puesto ? v.n : 1);
        document.getElementById("pasError").hidden = true;
        pintarColocar();
        document.getElementById("pasModal").hidden = false;
        setTimeout(function () { try { num.focus(); num.select(); } catch (_) {} }, 60);
    }

    function cerrarColocar() {
        document.getElementById("pasModal").hidden = true;
        pasSalida = null;
    }

    function pintarColocar() {
        const r = pasSalida;
        if (!r) return;
        document.getElementById("pasBus").innerHTML =
            `Bus <b>${escapeHtml(r.interno || "")}</b> · salió a las ${escapeHtml(horaCorta(r.created_at))}` +
            (destinoDe(r) ? ` a <b>${escapeHtml(destinoDe(r))}</b>` : "") +
            `<span class="pas-itin">Itinerario ${escapeHtml(itinerarioDe(r).id)} · ${escapeHtml(itinerarioDe(r).nombre)}</span>`;
        const n = Number(r.pasajeros) || 0;
        document.getElementById("pasYa").innerHTML = pasajerosPuestos(r)
            ? `Ya tiene <b>${n ? n + " pasajero" + (n === 1 ? "" : "s") : "0 (salió vacío)"}</b>` +
              (r.gestor ? ` · los puso ${escapeHtml(r.gestor)}` : "") + ". Si lo cambia, queda el número nuevo."
            : "Todavía no tiene pasajeros.";
        document.getElementById("pasCupo").textContent = "De 0 a " + CUPO_BUS + ". Si el bus salió vacío, ponga 0.";
    }

    function cambiarNumPasajeros(delta) {
        document.getElementById("pasError").hidden = true;
        const num = document.getElementById("pasNum");
        let n = (parseInt(num.value, 10) || 0) + delta;
        if (n < 0) n = 0;
        if (n > CUPO_BUS) n = CUPO_BUS;
        num.value = String(n);
    }

    function mensajeError(e) {
        const m = (e && (e.message || e.msg)) || String(e);
        if (/statement timeout|57014/i.test(m)) return "la base de datos tardó mucho en responder";
        return /fetch|network|Failed|Load failed/i.test(m) ? "No hubo conexión: no se guardó. Intente otra vez." : m;
    }

    // ---- v1.33.0: los pasajeros se guardan aunque la señal falle ----
    // Al tocar Guardar el número queda guardado en el celular ("pendiente") y se manda enseguida. Si no sale (sin señal,
    // o tarda más de 15 s) se vuelve a mandar solo: a los 10 s, 20, 40... hasta cada 2 min, y también apenas vuelve la
    // señal o se vuelve a la app. Poner los pasajeros de una salida es "dejar este número": mandarlo dos veces no hace
    // daño, así que reintentar es seguro. Los pendientes sobreviven si se cierra la app.
    const LS_PENDIENTES = "aero_gestor_pendientes";
    const ENVIO_LIMITE_MS = 15000;
    let pendientes = leerPendientes();
    let enviando = false;
    let envioTimer = null;
    let envioEspera = 10000;

    function leerPendientes() {
        try {
            const l = JSON.parse(localStorage.getItem(LS_PENDIENTES) || "[]");
            return Array.isArray(l) ? l.filter(function (p) { return p && p.despacho != null && p.dni; }) : [];
        } catch (_) { return []; }
    }
    function guardarPendientes() {
        try { localStorage.setItem(LS_PENDIENTES, JSON.stringify(pendientes)); } catch (_) { /* queda en memoria */ }
    }
    function pendienteDe(id) {
        return pendientes.find(function (p) { return String(p.despacho) === String(id); }) || null;
    }
    function quitarPendiente(p) {
        pendientes = pendientes.filter(function (x) { return x !== p; });
        guardarPendientes();
    }

    // Lo que se muestra de una salida: si hay un número pendiente de mandar, ese.
    function vistaPasajeros(r) {
        const p = pendienteDe(r.id);
        if (p) return { puesto: true, n: Number(p.pasajeros) || 0, gestor: p.nombre || "Usted", pendiente: true };
        return { puesto: pasajerosPuestos(r), n: Number(r.pasajeros) || 0, gestor: r.gestor, pendiente: false };
    }

    function programarEnvio() {
        if (envioTimer || !pendientes.length) return;
        envioTimer = setTimeout(function () { envioTimer = null; enviarPendientes(); }, envioEspera);
        envioEspera = Math.min(envioEspera * 2, 120000);
    }

    // Un intento. "ok" | "red" (sin señal / tardó / la base no contestó: se reintenta) | "rechazado" | "fuera"
    async function enviarUno(p) {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const t = ctrl ? setTimeout(function () { ctrl.abort(); }, ENVIO_LIMITE_MS) : null;
        try {
            let q = client.rpc(RPC_GESTOR_PASAJEROS, {
                p_dni: p.dni,
                p_despacho: p.despacho,
                p_pasajeros: Number(p.pasajeros),
                p_dispositivo: "app aeropuerto gestores " + (cfg.APP_VERSION || ""),
            });
            if (ctrl && q.abortSignal) q = q.abortSignal(ctrl.signal);
            const res = await q;
            if (res.error) {
                const st = Number(res.status) || 0;
                const m = String(res.error.message || "");
                if (!st || st >= 500 || st === 408 || st === 429 || /fetch|network|abort|timeout|57014/i.test(m)) {
                    return { estado: "red" };
                }
                return { estado: "rechazado", mensaje: mensajeError(res.error) };
            }
            const data = res.data;
            if (data && (data.no_es || data.no_gestor)) return { estado: "fuera" };
            if (!data || !data.ok) return { estado: "rechazado", mensaje: (data && data.error) || "la base no lo aceptó" };
            return { estado: "ok" };
        } catch (_) {
            return { estado: "red" };
        } finally {
            if (t) clearTimeout(t);
        }
    }

    // Manda todo lo pendiente, en orden. Devuelve cómo le fue a cada uno: { despacho: "ok" | "red" | ... }
    async function enviarPendientes() {
        const resultado = {};
        if (!GESTOR || enviando || !pendientes.length) return resultado;
        if (envioTimer) { clearTimeout(envioTimer); envioTimer = null; }
        if (!navigator.onLine) {
            pendientes.forEach(function (p) { resultado[p.despacho] = "red"; });
            programarEnvio();
            pintarPendientes();
            return resultado;
        }
        enviando = true;
        pintarPendientes();
        let sinSenal = false;
        let algunoOk = false;
        let salir = null;
        try {
            for (const p of pendientes.slice()) {
                const r = await enviarUno(p);
                if (pendienteDe(p.despacho) !== p) continue;   // mientras tanto le pusieron otro número: va en la próxima
                resultado[p.despacho] = r.estado;
                if (r.estado === "ok") {
                    quitarPendiente(p);
                    algunoOk = true;
                    const s = buscarSalida(p.despacho);   // v1.34.0
                    if (s) { s.pasajeros = Number(p.pasajeros); s.gestor = p.nombre || "Usted"; }
                } else if (r.estado === "rechazado") {
                    quitarPendiente(p);
                    showToast("err", `No se pudo poner los pasajeros del bus ${p.interno || ""}: ${r.mensaje}`);
                } else if (r.estado === "fuera") {
                    quitarPendiente(p);
                    salir = "Su cédula ya no está habilitada para esta app.";
                } else {
                    sinSenal = true;
                    break;      // sin señal: los demás esperan al próximo intento
                }
            }
        } finally {
            enviando = false;
        }
        if (sinSenal) programarEnvio(); else envioEspera = 10000;
        pintarPendientes();
        renderRealizados();
        if (salir) { sacarGestor(salir); return resultado; }
        if (algunoOk) { if (puntoGestor === "aeropuerto") cargarRealizados(); else cargarSalidasPunto(); }   // v1.34.0
        return resultado;
    }

    // El aviso de arriba: cuántos buses tienen pasajeros sin mandar todavía.
    function pintarPendientes() {
        const aviso = document.getElementById("avisoPendientes");
        if (!aviso) return;
        aviso.hidden = !pendientes.length;
        if (!pendientes.length) return;
        const buses = pendientes.slice(0, 4).map(function (p) {
            return `<span class="ap-bus"><b>${escapeHtml(p.interno || "")}</b> ${Number(p.pasajeros) || 0}</span>`;
        }).join(" ") + (pendientes.length > 4 ? ` <span class="af-mas">y ${pendientes.length - 4} más</span>` : "");
        aviso.querySelector(".ap-txt").innerHTML = enviando
            ? `<strong>Enviando...</strong> ${buses}`
            : `<strong>Sin señal: ${pendientes.length === 1 ? "1 bus" : pendientes.length + " buses"} con pasajeros sin enviar.</strong> ` +
              `Quedaron guardados en este celular y se envían solos cuando vuelva la señal. ${buses}`;
        const btn = document.getElementById("avisoPendientesEnviar");
        if (btn) btn.disabled = enviando;
    }

    async function guardarColocar() {
        const r = pasSalida;
        const err = document.getElementById("pasError");
        const btn = document.getElementById("pasGuardar");
        err.hidden = true;
        if (!r || btn.disabled) return;
        const texto = String(document.getElementById("pasNum").value || "").trim();
        const n = /^[0-9]{1,2}$/.test(texto) ? parseInt(texto, 10) : NaN;
        if (!Number.isFinite(n) || n < 0 || n > CUPO_BUS) {
            err.textContent = "Escriba cuántos pasajeros (de 0 a " + CUPO_BUS + ").";
            err.hidden = false;
            return;
        }
        // v1.33.0: el número queda guardado en el celular desde ya; si no sale, se manda solo después
        const p = { despacho: r.id, pasajeros: n, interno: r.interno || "", dni: gestorYo.dni,
                    nombre: gestorYo.nombre || "Usted", puesto_en: Date.now() };
        pendientes = pendientes.filter(function (x) { return String(x.despacho) !== String(r.id); }).concat([p]);
        guardarPendientes();
        const bus = r.interno;
        btn.disabled = true;
        btn.textContent = "Guardando...";
        // Con la ventana abierta se intenta una vez (máximo 15 s): si la base no lo acepta, el motivo sale aquí mismo.
        const res = navigator.onLine ? await enviarUno(p) : { estado: "red" };
        btn.textContent = "Guardar";
        btn.disabled = false;
        if (res.estado === "rechazado") {
            if (pendienteDe(r.id) === p) quitarPendiente(p);
            err.textContent = res.mensaje;
            err.hidden = false;
            renderRealizados();
            return;
        }
        if (res.estado === "fuera") {
            if (pendienteDe(r.id) === p) quitarPendiente(p);
            sacarGestor("Su cédula ya no está habilitada para esta app.");
            return;
        }
        if (pasSalida === r) cerrarColocar();
        if (res.estado === "ok") {
            if (pendienteDe(r.id) === p) quitarPendiente(p);
            r.pasajeros = n;
            r.gestor = p.nombre;
            showToast("ok", n ? `Listo: ${n} pasajero${n === 1 ? "" : "s"} en el bus ${bus}` : `Listo: el bus ${bus} salió vacío`);
            renderRealizados();
            pintarPendientes();
            if (puntoGestor === "aeropuerto") cargarRealizados(); else cargarSalidasPunto();   // v1.34.0
            gestorPedido.resumen = 0;
            if (pendientes.length) enviarPendientes();   // había otros esperando: también salen
            return;
        }
        // Sin señal: queda pendiente en el celular y se manda solo
        showToast("err", `Sin señal: los pasajeros del bus ${bus} quedaron guardados en el celular y se envían solos.`);
        renderRealizados();
        pintarPendientes();
        programarEnvio();
    }


    // ---- v1.32.0: el Excel de un día (una fila por cada salida del aeropuerto, y un resumen por itinerario) ----
    const RPC_GESTOR_DIA = "gestores_pasajeros_dia";          // v1.34.0: los 4 puntos (SQL v22.7)
    const RPC_GESTOR_DIA_AEROPUERTO = "aeropuerto_gestor_dia";  // el de antes (solo el aeropuerto), por si falta la nueva
    const EXCEL_DESDE = "2026-11-12";      // desde ese día los gestores ponen los pasajeros en la casilla del despacho
    const EXCEL_DIAS_ATRAS = 92;           // lo mismo que deja la base

    function ymdLocal(d) {
        return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }
    function diaOperativoHoy() {
        return ymdLocal(new Date(inicioDiaOperativo()));
    }
    function diaMenos(ymd, n) {
        const p = ymd.split("-").map(Number);
        return ymdLocal(new Date(p[0], p[1] - 1, p[2] - n));
    }
    function diaBonito(ymd) {
        const p = String(ymd || "").split("-");
        return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(ymd || "");
    }

    function abrirExcel() {
        const hoy = diaOperativoHoy();
        const atras = diaMenos(hoy, EXCEL_DIAS_ATRAS);
        const min = EXCEL_DESDE > atras ? EXCEL_DESDE : atras;
        const f = document.getElementById("excelFecha");
        f.max = hoy;
        f.min = min;
        if (!f.value || f.value > hoy || f.value < min) f.value = hoy;
        document.getElementById("excelError").hidden = true;
        pintarAtajosExcel();
        document.getElementById("excelModal").hidden = false;
    }

    function cerrarExcel() {
        document.getElementById("excelModal").hidden = true;
    }

    function pintarAtajosExcel() {
        const f = document.getElementById("excelFecha");
        const hoy = diaOperativoHoy();
        document.querySelectorAll("[data-excel-dia]").forEach(function (b) {
            const dia = b.getAttribute("data-excel-dia") === "hoy" ? hoy : diaMenos(hoy, 1);
            b.classList.toggle("activo", f.value === dia);
            b.disabled = dia < f.min;
        });
        const sub = document.getElementById("excelDia");
        if (sub) {
            sub.textContent = /^\d{4}-\d{2}-\d{2}$/.test(f.value)
                ? `Desde el ${diaBonito(f.value)} a las 2:30 a. m. hasta el ${diaBonito(diaMenos(f.value, -1))} a las 2:30 a. m.`
                : "";
        }
    }

    // v1.34.0: el punto de una salida (el que manda la base o el de su itinerario)
    function puntoDeSalida(r) {
        const id = String(r.itinerario_id || "");
        return PUNTOS_GESTOR.find(function (p) { return p.id === r.punto; }) ||
            PUNTOS_GESTOR.find(function (p) { return p.itins.indexOf(id) >= 0; }) || null;
    }

    function libroPasajeros(dia, filas) {
        const X = window.XlsxSimple;
        const salidas = filas.slice().sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });
        const numero = function (v) { return /^\d+$/.test(String(v || "")) ? Number(v) : (v || ""); };
        const nombrePunto = function (r) { const p = puntoDeSalida(r); return p ? p.nombre : ""; };
        const datos = salidas.map(function (r) {
            const puesto = pasajerosPuestos(r);
            const n = Number(r.pasajeros) || 0;
            const itin = itinerarioDe(r);
            return [
                X.serialDia(dia), X.serialHora(r.created_at), nombrePunto(r), numero(r.interno), r.placa || "",
                numero(itin.id), itin.nombre, destinoDe(r), puesto ? n : null,
                !puesto ? "Falta" : (n ? "Con pasajeros" : "Salió vacío"),
                r.gestor || "", r.anotado_en ? X.serialFechaHora(r.anotado_en) : null, Number(r.cambios) || null,
            ];
        });

        // el resumen: por punto (en el orden de los botones) y dentro, por itinerario
        const orden = [];
        PUNTOS_GESTOR.forEach(function (p) { p.itins.forEach(function (id) { orden.push(id); }); });
        const grupos = {};
        salidas.forEach(function (r) {
            const id = String(r.itinerario_id || "");
            (grupos[id] = grupos[id] || []).push(r);
        });
        const pos = function (id) { return orden.indexOf(id) < 0 ? 99 : orden.indexOf(id); };
        const ids = Object.keys(grupos).sort(function (a, b) { return pos(a) - pos(b); });
        const t = { salidas: 0, con: 0, vacio: 0, faltan: 0, pasajeros: 0 };
        const resumen = ids.map(function (id) {
            const g = grupos[id];
            const con = g.filter(function (r) { return pasajerosPuestos(r) && Number(r.pasajeros) > 0; }).length;
            const vacio = g.filter(function (r) { return pasajerosPuestos(r) && !(Number(r.pasajeros) > 0); }).length;
            const pas = g.reduce(function (s, r) { return s + (pasajerosPuestos(r) ? Number(r.pasajeros) || 0 : 0); }, 0);
            t.salidas += g.length; t.con += con; t.vacio += vacio; t.faltan += g.length - con - vacio; t.pasajeros += pas;
            const itin = itinerarioDe(g[0]);
            return [nombrePunto(g[0]), numero(itin.id), itin.nombre, destinoDe(g[0]), g.length, con, vacio,
                    g.length - con - vacio, pas, con + vacio ? pas / (con + vacio) : null];
        });
        const total = ["Total", "", "", "", t.salidas, t.con, t.vacio, t.faltan, t.pasajeros,
                       t.con + t.vacio ? t.pasajeros / (t.con + t.vacio) : null];

        return X.libro({
            titulo: "Pasajeros de los gestores " + diaBonito(dia),
            hojas: [
                {
                    nombre: "Salidas",
                    columnas: [
                        { titulo: "Día", ancho: 11, tipo: "fecha" },
                        { titulo: "Hora de salida", ancho: 15, tipo: "hora" },
                        { titulo: "Punto", ancho: 25, tipo: "texto" },
                        { titulo: "Bus", ancho: 7, tipo: "entero" },
                        { titulo: "Placa", ancho: 10, tipo: "texto" },
                        { titulo: "Itinerario", ancho: 11, tipo: "entero" },
                        { titulo: "Nombre del itinerario", ancho: 40, tipo: "texto" },
                        { titulo: "Va a", ancho: 16, tipo: "texto" },
                        { titulo: "Pasajeros", ancho: 11, tipo: "entero" },
                        { titulo: "Estado", ancho: 15, tipo: "texto" },
                        { titulo: "Puesto por", ancho: 13, tipo: "texto" },
                        { titulo: "Anotado", ancho: 17, tipo: "fechahora" },
                        { titulo: "Veces anotado", ancho: 15, tipo: "entero" },
                    ],
                    filas: datos,
                },
                {
                    nombre: "Resumen",
                    columnas: [
                        { titulo: "Punto", ancho: 25, tipo: "texto" },
                        { titulo: "Itinerario", ancho: 11, tipo: "entero" },
                        { titulo: "Nombre del itinerario", ancho: 40, tipo: "texto" },
                        { titulo: "Va a", ancho: 16, tipo: "texto" },
                        { titulo: "Salidas", ancho: 10, tipo: "entero" },
                        { titulo: "Con pasajeros", ancho: 15, tipo: "entero" },
                        { titulo: "Salieron vacías", ancho: 16, tipo: "entero" },
                        { titulo: "Faltan", ancho: 9, tipo: "entero" },
                        { titulo: "Pasajeros", ancho: 11, tipo: "entero" },
                        { titulo: "Promedio por bus", ancho: 17, tipo: "decimal" },
                    ],
                    filas: resumen,
                    total: total,
                },
            ],
        });
    }

    function bajarArchivo(blob, nombre) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = nombre;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 15000);
    }

    async function descargarExcel() {
        const err = document.getElementById("excelError");
        const btn = document.getElementById("excelDescargar");
        const f = document.getElementById("excelFecha");
        err.hidden = true;
        const dia = f.value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia > f.max || dia < f.min) {
            err.textContent = `Escoja un día entre el ${diaBonito(f.min)} y hoy.`;
            err.hidden = false;
            return;
        }
        if (!navigator.onLine) {
            err.textContent = "Sin internet: no se puede descargar. Intente cuando vuelva la señal.";
            err.hidden = false;
            return;
        }
        btn.disabled = true;
        btn.textContent = "Preparando...";
        try {
            let { data, error } = await client.rpc(RPC_GESTOR_DIA, { p_dni: gestorYo.dni, p_fecha: dia });
            // v1.34.0: si la base todavía no tiene la función de los 4 puntos, sale el de antes (solo el aeropuerto)
            if (error && /PGRST202|Could not find the function/i.test(String(error.code || "") + " " + String(error.message || ""))) {
                ({ data, error } = await client.rpc(RPC_GESTOR_DIA_AEROPUERTO, { p_dni: gestorYo.dni, p_fecha: dia }));
            }
            if (error) throw error;
            if (data && (data.no_es || data.no_gestor)) {
                cerrarExcel();
                sacarGestor("Su cédula ya no está habilitada para esta app.");
                return;
            }
            if (!data || !data.ok) throw new Error((data && data.error) || "La base no respondió");
            const filas = (data.filas || []).filter(function (r) { return !canceladoDeVerdad(r); });
            if (!filas.length) {
                err.textContent = `El ${diaBonito(dia)} no salió ningún bus.`;
                err.hidden = false;
                return;
            }
            bajarArchivo(libroPasajeros(dia, filas), `Pasajeros gestores ${dia}.xlsx`);
            cerrarExcel();
            showToast("ok", `Listo: el Excel del ${diaBonito(dia)} con ${filas.length} salida${filas.length === 1 ? "" : "s"}`);
        } catch (e) {
            const m = (e && (e.message || e.msg)) || String(e);
            err.textContent = /fetch|network|Failed|Load failed/i.test(m) ? "No hubo conexión. Intente otra vez."
                : /statement timeout|57014/i.test(m) ? "La base de datos tardó mucho en responder. Intente otra vez." : m;
            err.hidden = false;
        } finally {
            btn.disabled = false;
            btn.textContent = "Descargar";
        }
    }

    function initExcel() {
        const modal = document.getElementById("excelModal");
        const btn = document.getElementById("btnExcel");
        if (!modal || !btn) return;
        const f = document.getElementById("excelFecha");
        btn.addEventListener("click", abrirExcel);
        modal.querySelectorAll("[data-close]").forEach(function (b) { b.addEventListener("click", cerrarExcel); });
        modal.addEventListener("click", function (ev) { if (ev.target === modal) cerrarExcel(); });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !modal.hidden) cerrarExcel();
        });
        document.getElementById("excelDescargar").addEventListener("click", descargarExcel);
        f.addEventListener("change", function () {
            document.getElementById("excelError").hidden = true;
            pintarAtajosExcel();
        });
        f.addEventListener("input", pintarAtajosExcel);
        modal.querySelectorAll("[data-excel-dia]").forEach(function (b) {
            b.addEventListener("click", function () {
                const hoy = diaOperativoHoy();
                f.value = b.getAttribute("data-excel-dia") === "hoy" ? hoy : diaMenos(hoy, 1);
                document.getElementById("excelError").hidden = true;
                pintarAtajosExcel();
            });
        });
    }

    function initGestor() {
        initExcel();
        const modal = document.getElementById("pasModal");
        modal.querySelectorAll("[data-close]").forEach(function (b) { b.addEventListener("click", cerrarColocar); });
        modal.addEventListener("click", function (ev) { if (ev.target === modal) cerrarColocar(); });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !modal.hidden && document.getElementById("confirmModal").hidden) cerrarColocar();
        });
        document.getElementById("pasMenos").addEventListener("click", function () { cambiarNumPasajeros(-1); });
        document.getElementById("pasMas").addEventListener("click", function () { cambiarNumPasajeros(1); });
        document.getElementById("pasGuardar").addEventListener("click", guardarColocar);
        document.getElementById("pasNum").addEventListener("input", function () {
            document.getElementById("pasError").hidden = true;
        });
        document.getElementById("pasNum").addEventListener("keydown", function (ev) {
            if (ev.key === "Enter") { ev.preventDefault(); guardarColocar(); }
        });
        document.getElementById("avisoFaltanVer").addEventListener("click", function () {
            const chk = document.getElementById("filterRealizadosActivos");
            if (chk) chk.checked = true;
            realizadosFiltroActivos = true;
            realizadosPage = 1;
            setActiveTab("realizados");
            // v1.34.1: en el celular la pestaña se desliza: se baja hasta los buses para que se vean de una vez
            if (window.matchMedia && window.matchMedia("(max-width: 560px)").matches) {
                setTimeout(function () {
                    const box = document.getElementById("realizadosBox");
                    if (box && box.scrollIntoView) box.scrollIntoView({ block: "start", behavior: "smooth" });
                }, 350);
            }
        });
        // v1.33.0: al volver a la app ya no se pide aquí (lo hace refrescarGestor con lo pendiente)
        const btnEnviar = document.getElementById("avisoPendientesEnviar");
        if (btnEnviar) btnEnviar.addEventListener("click", function () { envioEspera = 10000; enviarPendientes(); });
        // v1.34.0: los botones de los puntos
        const boxPuntos = document.getElementById("puntosGestor");
        if (boxPuntos) boxPuntos.addEventListener("click", function (ev) {
            const b = ev.target.closest("[data-punto]");
            if (b) cambiarPunto(b.getAttribute("data-punto"));
        });
        pintarPuntos();
        pintarPendientes();
    }

    // ---- Instalar en el celular (v1.30.0) ----
    // Android/Chrome avisa que se puede instalar (beforeinstallprompt): se guarda ese aviso y se lanza con el botón.
    // En el iPhone el navegador no lo ofrece: el botón explica cómo. En Android, si en 4 s no llegó el aviso (por ejemplo,
    // abierta desde WhatsApp), también. Ya instalada, no sale. "Ahora no" lo calla 3 días.
    let avisoInstalar = null;
    const LS_INSTALAR_NO = "aero_gestor_instalar_no";

    function enModoApp() {
        return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
    }
    function esIphone() {
        return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    }
    function esAndroid() {
        return /android/i.test(navigator.userAgent);
    }

    function initInstalar() {
        const banner = document.getElementById("instalarBanner");
        const ayuda = document.getElementById("instalarAyuda");
        const btn = document.getElementById("btnInstalar");
        if (!banner || !ayuda || !btn) return;
        let noHasta = 0;
        try { noHasta = Number(localStorage.getItem(LS_INSTALAR_NO) || 0); } catch (_) {}
        function mostrar(texto) {
            btn.textContent = texto;
            if (!enModoApp() && Date.now() > noHasta) banner.hidden = false;
        }
        function abrirAyuda() {
            document.getElementById("iaIphone").hidden = esAndroid();
            document.getElementById("iaAndroid").hidden = esIphone();
            ayuda.hidden = false;
        }
        window.addEventListener("beforeinstallprompt", function (ev) {
            ev.preventDefault();
            avisoInstalar = ev;
            mostrar("Instalar");
        });
        window.addEventListener("appinstalled", function () {
            banner.hidden = true;
            avisoInstalar = null;
        });
        if (esIphone()) {
            mostrar("Ver cómo");
        } else if (esAndroid()) {
            setTimeout(function () { if (!avisoInstalar) mostrar("Ver cómo"); }, 4000);
        }
        btn.addEventListener("click", function () {
            if (avisoInstalar) {
                const ev = avisoInstalar;
                avisoInstalar = null;
                ev.prompt();
                Promise.resolve(ev.userChoice).then(function (c) {
                    if (c && c.outcome === "accepted") banner.hidden = true;
                    else mostrar("Ver cómo");
                }).catch(function () {});
            } else {
                abrirAyuda();
            }
        });
        document.getElementById("instalarCerrar").addEventListener("click", function () {
            banner.hidden = true;
            try { localStorage.setItem(LS_INSTALAR_NO, String(Date.now() + 3 * 24 * 60 * 60 * 1000)); } catch (_) {}
        });
        ayuda.querySelectorAll("[data-close]").forEach(function (b) {
            b.addEventListener("click", function () { ayuda.hidden = true; });
        });
        ayuda.addEventListener("click", function (ev) { if (ev.target === ayuda) ayuda.hidden = true; });
    }

    // ---- Entrar con la cédula ----
    function initAuthGestor() {
        initInstalar();
        const form = document.getElementById("loginForm");
        const errorBox = document.getElementById("loginError");
        const submitBtn = document.getElementById("loginSubmit");
        const btnLogout = document.getElementById("btnLogout");

        form.addEventListener("submit", async function (ev) {
            ev.preventDefault();
            errorBox.hidden = true;
            const dni = String(document.getElementById("loginCedula").value || "").replace(/\D/g, "");
            if (dni.length < 5) {
                errorBox.textContent = "Escriba su cédula, solo los números.";
                errorBox.hidden = false;
                return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = "Entrando...";
            try {
                const { data, error } = await client.rpc(RPC_GESTOR_DATOS, { p_dni: dni, p_que: "yo" });
                if (error) throw error;
                if (data && data.no_es) throw new Error("Esa cédula no aparece activa en la empresa. Revise el número.");
                if (data && data.no_gestor) {
                    throw new Error("Esta app es solo para los gestores. Si usted es gestor y no lo deja entrar, avísele a control.");
                }
                if (!data || !data.ok) throw new Error("No se pudo entrar. Intente otra vez.");
                gestorYo = { dni: dni, nombre: data.nombre || "", cargo: data.cargo || "" };
                try { localStorage.setItem(LS_GESTOR, JSON.stringify(gestorYo)); } catch (_) {}
                entrarGestor();
            } catch (err) {
                errorBox.textContent = mensajeError(err);
                errorBox.hidden = false;
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = "Entrar";
            }
        });

        btnLogout.addEventListener("click", async function () {
            const ok = await mostrarConfirmacion({
                titulo: "Salir",
                mensaje: "La app vuelve a pedir la cédula. Lo que ya anotó queda guardado." + (pendientes.length
                    ? " Hay " + pendientes.length + " sin enviar por falta de señal: se envían solos cuando vuelva a entrar."
                    : ""),
                textoConfirmar: "Salir",
                textoCancelar: "Seguir",
                tipo: "warn",
            });
            if (ok) sacarGestor("");
        });

        let guardado = null;
        try { guardado = JSON.parse(localStorage.getItem(LS_GESTOR) || "null"); } catch (_) {}
        if (guardado && guardado.dni) {
            gestorYo = guardado;
            entrarGestor();
        } else {
            document.getElementById("loginScreen").hidden = false;
            let motivo = "";
            try { motivo = sessionStorage.getItem(LS_MOTIVO_SALIDA) || ""; sessionStorage.removeItem(LS_MOTIVO_SALIDA); } catch (_) {}
            if (motivo) { errorBox.textContent = motivo; errorBox.hidden = false; }
        }
    }

    function entrarGestor() {
        document.getElementById("loginScreen").hidden = true;
        const btnLogout = document.getElementById("btnLogout");
        btnLogout.hidden = false;
        btnLogout.title = "Salir" + (gestorYo.nombre ? " (" + gestorYo.nombre + ")" : "");
        const sub = document.querySelector(".topbar .subtitle");
        if (sub) sub.textContent = "Gestores" + (gestorYo.nombre ? " · Hola, " + gestorYo.nombre : "");
        if (!appStarted) startApp();
    }

    // Olvida la cédula y vuelve a empezar (así se detiene todo: mapa, tiempos y lo que llega en vivo).
    function sacarGestor(motivo) {
        try { localStorage.removeItem(LS_GESTOR); } catch (_) {}
        try { if (motivo) sessionStorage.setItem(LS_MOTIVO_SALIDA, motivo); } catch (_) {}
        gestorYo = null;
        location.reload();
    }

    // ============== AUTH ==============
    function initAuth() {
        if (GESTOR) { initAuthGestor(); return; } // v1.30.0: con la cédula
        const form = document.getElementById("loginForm");
        const errorBox = document.getElementById("loginError");
        const submitBtn = document.getElementById("loginSubmit");
        const btnLogout = document.getElementById("btnLogout");

        if (form) {
            form.addEventListener("submit", async function (ev) {
                ev.preventDefault();
                errorBox.hidden = true;
                submitBtn.disabled = true;
                submitBtn.textContent = "Entrando...";
                const email = document.getElementById("loginEmail").value.trim();
                const password = document.getElementById("loginPass").value;
                console.log("[LOGIN] Intentando con:", email);
                try {
                    const { data, error } = await client.auth.signInWithPassword({ email, password });
                    console.log("[LOGIN] Respuesta:", { user: data?.user?.email, error });
                    if (error) throw error;
                    if (!data?.user) throw new Error("Sin usuario en la respuesta");
                    // Forzar transición a la app sin esperar onAuthStateChange
                    currentUser = data.user;
                    actualizarUiAuth();
                    if (!appStarted) startApp();
                    console.log("[LOGIN] App iniciada");
                } catch (err) {
                    console.error("[LOGIN] Error:", err);
                    // Mostrar el mensaje real de Supabase para diagnosticar
                    const msg = err?.message || String(err);
                    errorBox.textContent = msg;
                    errorBox.hidden = false;
                } finally {
                    submitBtn.disabled = false;
                    submitBtn.textContent = "Entrar";
                }
            });
        }

        if (btnLogout) {
            btnLogout.addEventListener("click", async function () {
                const ok = await mostrarConfirmacion({
                    titulo: "Cerrar sesión",
                    mensaje: "Volverás a la pantalla de inicio de sesión. Tu trabajo en curso se guardó automáticamente.",
                    detalle: currentUser?.email
                        ? `<div><strong>Usuario:</strong> ${escapeHtml(currentUser.email)}</div>`
                        : "",
                    textoConfirmar: "Cerrar sesión",
                    textoCancelar: "Seguir trabajando",
                    tipo: "warn",
                });
                if (!ok) return;
                await client.auth.signOut();
            });
        }

        // Detectar cambios de sesión (login, logout, refresh)
        client.auth.onAuthStateChange(function (event, session) {
            console.log("[AUTH] Evento:", event, "user:", session?.user?.email);
            currentUser = session?.user || null;
            actualizarUiAuth();
            if (currentUser && !appStarted) startApp();
            if (!currentUser) detenerRealizadosRealtime();
        });

        // Verificar sesión actual al cargar
        client.auth.getSession().then(function (res) {
            currentUser = res.data?.session?.user || null;
            actualizarUiAuth();
            if (currentUser) startApp();
        });
    }

    function actualizarUiAuth() {
        const loginScreen = document.getElementById("loginScreen");
        const btnLogout = document.getElementById("btnLogout");
        const btnManual = document.getElementById("btnManualDispatch");
        if (currentUser) {
            loginScreen.hidden = true;
            btnLogout.hidden = false;
            btnLogout.title = `Cerrar sesión (${currentUser.email})`;
            if (btnManual) btnManual.hidden = false;
        } else {
            loginScreen.hidden = false;
            btnLogout.hidden = true;
            if (btnManual) btnManual.hidden = true;
        }
    }

    function startApp() {
        if (appStarted) return;
        appStarted = true;
        initTabs();
        initMap();
        initMapaControles();
        if (GESTOR) {
            initGestor(); // v1.30.0: sin despachar; colocar pasajeros
        } else {
            initModal();
            initManualModal();
            initDespachosControles();
            initCambiosLista();   // v1.36.0: sacar / añadir buses a la lista, con el motivo
        }
        initRealizadosControles();
        initVuelosControles();
        initTurnosControles();
        if (GESTOR) {   // v1.33.0: solo lo de la pestaña en que está, y lo pendiente de antes
            refrescarGestor({ inicio: true });
            enviarPendientes();
            if (!navigator.onLine) setConnection("offline");
        } else if (navigator.onLine) {
            cargarOcultos().then(cargarInicial); // ocultos primero, para no parpadear un bus ya oculto
            cargarPosiciones();
            suscribirRealtime();
            suscribirRealizadosRealtime();
            cargarRealizados();
            cargarVehiculos();
            cargarConductores();
            cargarResumenDirecciones();
            cargarDireccionVehiculos();
            cargarPuntos();
            cargarInternosFlota();
            if (!GESTOR) cargarTurnos(); // v1.30.0: el gestor no tiene la pestaña Turnos
        } else {
            setConnection("offline");
        }
    }

    initAuth();
})();
