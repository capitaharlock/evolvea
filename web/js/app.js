// Alpine root. 3 tabs: home, camera, weight. Settings detrás del ⚙.

import { cache, cycLocalDB } from '/js/db.js';
import { makeApi, getToken, setToken, clearToken } from '/js/api.js';
import { registerSW } from '/js/push.js';
import { cyclingApi, haversineKm, hrZonePosition, hrZoneStatus, defaultHrZones } from '/js/cycling.js';
import { detectGap, reconstructGap, findGaps, reconstructSessionGaps, GAP_THRESHOLD_SEC } from '/js/gap-recovery.js';
import { bleHr } from '/js/ble-hr.js';

const API_BASE = 'https://evolvea-api.rjj.workers.dev';

const api = makeApi(API_BASE);

// Día lógico empieza a las 03:00.
// ============= ALTERNATIVAS DE EJERCICIO =============
// Substituciones razonables sin alterar el JSON del programa.
// Por exercise_key específico; si no hay match, se usan las genéricas por tipo.
const EX_ALTERNATIVES = {
  // Pierna
  'goblet-squat': [
    { name: 'Squat con kettlebell', sets: 4, reps: '12', weight_initial_kg: 20, rest_sec: 90 },
    { name: 'Sentadilla trasera barra', sets: 4, reps: '10', weight_initial_kg: 40, rest_sec: 120 },
    { name: 'Sentadilla búlgara mancuernas', sets: 3, reps: '10 cada pierna', weight_initial_kg: 12, rest_sec: 75 },
  ],
  'leg-press': [
    { name: 'Sentadilla hack', sets: 4, reps: '12', weight_initial_kg: 80, rest_sec: 90 },
    { name: 'Sentadilla con barra', sets: 4, reps: '8-10', weight_initial_kg: 50, rest_sec: 120 },
  ],
  'rdl-db': [
    { name: 'Peso muerto rumano barra', sets: 4, reps: '10', weight_initial_kg: 50, rest_sec: 90 },
    { name: 'Peso muerto kettlebell', sets: 4, reps: '12', weight_initial_kg: 24, rest_sec: 75 },
  ],
  'walking-lunges': [
    { name: 'Step-ups en banco', sets: 3, reps: '12 cada lado', weight_initial_kg: 12, rest_sec: 75 },
    { name: 'Lunges estáticos mancuernas', sets: 3, reps: '12 cada lado', weight_initial_kg: 12, rest_sec: 60 },
  ],
  'leg-curl-seat': [
    { name: 'Curl femoral tumbado', sets: 3, reps: '12', weight_initial_kg: 35, rest_sec: 60 },
    { name: 'Buenos días con barra', sets: 3, reps: '10', weight_initial_kg: 30, rest_sec: 75 },
  ],
  // Pecho/hombro
  'db-bench': [
    { name: 'Press banca barra', sets: 4, reps: '8', weight_initial_kg: 50, rest_sec: 90 },
    { name: 'Press pectoral máquina', sets: 4, reps: '10-12', weight_initial_kg: 50, rest_sec: 75 },
  ],
  'incline-db': [
    { name: 'Press inclinado barra', sets: 3, reps: '8-10', weight_initial_kg: 40, rest_sec: 90 },
    { name: 'Press inclinado máquina', sets: 3, reps: '10-12', weight_initial_kg: 40, rest_sec: 75 },
  ],
  'machine-chest': [
    { name: 'Aperturas mancuernas', sets: 3, reps: '12', weight_initial_kg: 10, rest_sec: 60 },
    { name: 'Cruce de poleas', sets: 3, reps: '12-15', weight_initial_kg: 12, rest_sec: 60 },
  ],
  'db-shoulder-press': [
    { name: 'Press militar barra', sets: 4, reps: '8', weight_initial_kg: 30, rest_sec: 90 },
    { name: 'Press hombro máquina', sets: 4, reps: '10-12', weight_initial_kg: 35, rest_sec: 75 },
  ],
  'rope-pushdown': [
    { name: 'Press francés mancuernas', sets: 3, reps: '12', weight_initial_kg: 12, rest_sec: 60 },
    { name: 'Fondos en banco', sets: 3, reps: '12-15', rest_sec: 60 },
  ],
  // Espalda
  'lat-pulldown': [
    { name: 'Dominadas asistidas', sets: 4, reps: '8', rest_sec: 90 },
    { name: 'Jalón agarre supino', sets: 4, reps: '10', weight_initial_kg: 50, rest_sec: 90 },
    { name: 'Pull-up neutro', sets: 4, reps: '6-8', rest_sec: 90 },
  ],
  'seated-row': [
    { name: 'Remo barra', sets: 4, reps: '10', weight_initial_kg: 40, rest_sec: 90 },
    { name: 'Remo T máquina', sets: 4, reps: '10', weight_initial_kg: 40, rest_sec: 75 },
  ],
  'chest-supported-row': [
    { name: 'Remo mancuerna a una mano', sets: 3, reps: '12 cada lado', weight_initial_kg: 22, rest_sec: 75 },
    { name: 'Pendlay row barra', sets: 3, reps: '8', weight_initial_kg: 40, rest_sec: 90 },
  ],
  'pullup-assisted': [
    { name: 'Jalón agarre cerrado', sets: 3, reps: '10', weight_initial_kg: 50, rest_sec: 75 },
    { name: 'Remo invertido (TRX)', sets: 3, reps: '12', rest_sec: 60 },
  ],
  'db-curl': [
    { name: 'Curl barra Z', sets: 3, reps: '10', weight_initial_kg: 20, rest_sec: 60 },
    { name: 'Curl predicador máquina', sets: 3, reps: '12', weight_initial_kg: 20, rest_sec: 60 },
  ],
  'farmer-carry': [
    { name: 'Caminata trapecio kettlebells', sets: 3, reps: '40 m', weight_initial_kg: 24, rest_sec: 75 },
    { name: 'Encogimientos mancuernas', sets: 3, reps: '15', weight_initial_kg: 24, rest_sec: 60 },
  ],
  // Full body
  'thrusters': [
    { name: 'Push press mancuernas', sets: 4, reps: '10', weight_initial_kg: 14, rest_sec: 75 },
    { name: 'Wall ball', sets: 4, reps: '15', weight_initial_kg: 9, rest_sec: 60 },
  ],
  'kb-swing': [
    { name: 'Swing mancuerna', sets: 4, reps: '15', weight_initial_kg: 16, rest_sec: 60 },
    { name: 'Hip thrust kettlebell', sets: 4, reps: '12', weight_initial_kg: 24, rest_sec: 60 },
  ],
  'pushups': [
    { name: 'Press pectoral máquina', sets: 4, reps: '12', weight_initial_kg: 40, rest_sec: 60 },
    { name: 'Flexiones inclinadas (banco)', sets: 4, reps: '15', rest_sec: 60 },
  ],
  'ring-rows': [
    { name: 'Remo TRX', sets: 4, reps: '12', rest_sec: 60 },
    { name: 'Remo mancuernas pecho apoyado', sets: 4, reps: '12', weight_initial_kg: 16, rest_sec: 60 },
  ],
  'sled-push': [
    { name: 'Sentadilla con salto', sets: 6, reps: '10', rest_sec: 60 },
    { name: 'Step-ups peso', sets: 6, reps: '10 cada lado', weight_initial_kg: 12, rest_sec: 60 },
  ],
  // Upper heavy
  'db-bench-heavy': [
    { name: 'Press banca barra pesado', sets: 5, reps: '5', weight_initial_kg: 60, rest_sec: 120 },
    { name: 'Floor press mancuernas', sets: 5, reps: '6', weight_initial_kg: 22, rest_sec: 120 },
  ],
  'weighted-pulldown': [
    { name: 'Dominadas lastradas', sets: 5, reps: '6', rest_sec: 120 },
    { name: 'Jalón agarre cerrado pesado', sets: 5, reps: '8', weight_initial_kg: 65, rest_sec: 105 },
  ],
  'shoulder-press': [
    { name: 'Press militar barra', sets: 4, reps: '8', weight_initial_kg: 30, rest_sec: 90 },
    { name: 'Arnold press', sets: 4, reps: '8', weight_initial_kg: 16, rest_sec: 90 },
  ],
  'cable-row': [
    { name: 'Remo barra T', sets: 4, reps: '8', weight_initial_kg: 50, rest_sec: 90 },
    { name: 'Pendlay row', sets: 4, reps: '8', weight_initial_kg: 50, rest_sec: 90 },
  ],
  'db-shrugs': [
    { name: 'Encogimientos barra', sets: 4, reps: '12', weight_initial_kg: 60, rest_sec: 60 },
    { name: 'Encogimientos máquina', sets: 4, reps: '12', weight_initial_kg: 50, rest_sec: 60 },
  ],
  'hammer-curl': [
    { name: 'Curl supino mancuernas', sets: 3, reps: '10', weight_initial_kg: 12, rest_sec: 60 },
    { name: 'Curl polea', sets: 3, reps: '12', weight_initial_kg: 18, rest_sec: 60 },
  ],
  'plank': [
    { name: 'Hollow hold', sets: 3, reps: '30s', rest_sec: 30 },
    { name: 'Dead bug', sets: 3, reps: '10 cada lado', rest_sec: 30 },
  ],
};

// Genéricas para bloques cardio o transition (no van por exercise_key)
const CARDIO_ALTERNATIVES = [
  { name: 'Calentamiento bici', duration_sec: 300, cue: '5/10 RPE' },
  { name: 'Calentamiento remo', duration_sec: 300, cue: 'técnica suave' },
  { name: 'Salto comba', duration_sec: 180, cue: 'ritmo constante' },
  { name: 'Air bike', duration_sec: 300, cue: '6/10 RPE' },
  { name: 'Burpees suaves', duration_sec: 120, cue: 'moderado' },
  { name: 'Cinta caminar inclinada', duration_sec: 360, cue: '12% inclinación' },
];

function logicalDayStartISO() {
  const d = new Date();
  if (d.getHours() < 3) d.setDate(d.getDate() - 1);
  d.setHours(3, 0, 0, 0);
  return d.toISOString();
}

function appComponent() {
  return {
    appVersion: (typeof window !== 'undefined' && window.APP_VERSION) || { version: 'dev', builtAt: new Date().toISOString() },
    serverVersion: null, // última versión publicada (para "Acerca de"); se rellena al iniciar
    view: 'home',
    loaded: false,
    // Auth multiusuario. Nadie está obligado a registrarse: sin token se crea un
    // invitado. mode: 'login' | 'register' (claim). showLogin controla la vista.
    auth: { user: null, mode: 'register', email: '', password: '', displayName: '', error: '', busy: false },
    // Banner superior único (M10). Prioridad: update > register.
    bannerDismissed: false,           // register snooze en runtime (además del localStorage 24h)
    update: { available: false, latest: null },
    // Tick reactivo cada segundo (ver init). Permite que los getters dependientes
    // del reloj (banner de actividad activa en Home) se actualicen sin tener que
    // mantener intervalos por componente.
    nowMs: Date.now(),

    // Settings — navegación por secciones (sidebar desktop / dropdown mobile)
    settingsSection: 'profile',
    settingsSections: [
      { key: 'profile',     icon: '👤', label: 'Perfil' },
      { key: 'goals',       icon: '🎯', label: 'Objetivos' },
      { key: 'permissions', icon: '🔒', label: 'Permisos' },
      { key: 'gym',         icon: '🏋️', label: 'Gimnasio' },
      { key: 'ai',      icon: '🤖', label: 'IA / Modelos' },
      { key: 'garmin',  icon: '⌚', label: 'Garmin' },
      { key: 'ble',     icon: '♥',  label: 'Pulsera BLE' },
      { key: 'manual',  icon: '✏️', label: 'Manual' },
      { key: 'about',   icon: 'ℹ️', label: 'Acerca de' },
    ],
    modelCatalog: {
      text: [
        { id: 'anthropic/claude-sonnet-4.6',     label: 'Claude Sonnet 4.6',  tag: 'estándar' },
        { id: 'anthropic/claude-opus-4-7',       label: 'Claude Opus 4.7',    tag: 'premium (caro)' },
        { id: 'anthropic/claude-haiku-4.5',      label: 'Claude Haiku 4.5',   tag: 'rápido + barato' },
        { id: 'deepseek/deepseek-chat',          label: 'DeepSeek Chat',      tag: 'económico' },
        { id: 'deepseek/deepseek-chat-v3.1',     label: 'DeepSeek V3.1',      tag: 'económico' },
        { id: 'openai/gpt-5.4-mini',             label: 'GPT-5.4 mini',       tag: 'económico' },
        { id: 'openai/gpt-5.4-2026-03-05',       label: 'GPT-5.4',            tag: 'estándar' },
        { id: 'openai/gpt-5.5-2026-04-23',       label: 'GPT-5.5',            tag: 'premium (caro)' },
      ],
      vision: [
        { id: 'openai/gpt-5.4-mini',             label: 'GPT-5.4 mini',       tag: 'económico (default)' },
        { id: 'openai/gpt-4o-mini',              label: 'GPT-4o mini',        tag: 'visión probada' },
        { id: 'openai/gpt-5.4-2026-03-05',       label: 'GPT-5.4',            tag: 'estándar' },
        { id: 'anthropic/claude-sonnet-4.6',     label: 'Claude Sonnet 4.6',  tag: 'estándar · soporta visión' },
        { id: 'anthropic/claude-opus-4-7',       label: 'Claude Opus 4.7',    tag: 'premium (caro)' },
      ],
    },
    showHomeDetails: false,
    refreshing: false,
    pull: { active: false, dy: 0 },
    profile: {},
    todayMeals: [],
    todayWorkouts: [],
    days: [],
    targets: { calories: 2800, protein_g: 160 },
    syncing: false,
    manualBurn: null,
    weightInput: null,
    weightHistory: [],
    weightHistoryOpen: false,
    weightEditing: null, // { id, weight_kg, measured_at }
    exerciseImages: null, // { url_template, exercises: { key: { id } } } — lazy
    exerciseImagesLoading: false,
    textInput: '',
    cam: { state: 'idle', busy: false, error: '', preview: null, analyzing: false, saving: false, result: null, _stream: null },
    coach: {
      photos: [], contextText: '', loading: false, error: '',
      recommendation: '', recommendationHtml: '',
      view: 'shoot',          // 'shoot' | 'result'
      streamOk: false,
      _stream: null,
    },
    nutEval: { latest: null, history: [], loading: false, loaded: false },
    audio: { supported: false, recording: false, error: '', _rec: null },

    gym: {
      subview: 'onboarding',
      programs: [],
      active: null,
      programJson: null,
      programName: '',
      sessions: [],
      // Calendar
      calMonth: new Date().toISOString().slice(0, 7),
      calendarLabel: '',
      calendarCells: [],
      // Estado muscular calculado en backend (array de { muscle, label, building_score, opportunity_score, ... })
      muscleState: [],
      muscleStateLoading: false,
      // Modo de visualización: 'opportunity' (qué entrenar ya) | 'building' (construyendo/perdiendo)
      muscleViewMode: 'opportunity',
      // Hoy toca
      todayDayKey: '',
      todayDayName: '',
      todayPhase: '',
      nextLabel: '',
      // Preview
      estimatedMin: 0,
      exerciseCount: 0,
      // Sesión activa
      sessionId: null,
      dayName: '',
      blocks: [],
      blockIndex: 0,
      block: null,
      totalBlocks: 0,
      progress: 0,
      // Sets de la sesión actual (cargados al reanudar o tras cada save)
      sessionSets: [],
      // Detección de sesión activa al abrir
      activeSession: null, // {id, day_key, started_at, status}
      // Ajustar entreno de hoy con instrucciones libres
      adjustInstruction: '',
      adjustLoading: false,
      // Registrar entreno manual (voz/texto)
      manualOpen: false,
      manualText: '',
      manualLoading: false,
      manualRecording: false,
      _manualRec: null,
      // Alternativa LLM (1 por petición, con memoria de rechazadas por bloque)
      altModalOpen: false,
      altLoading: false,
      altCurrent: null, // {name, sets, reps, weight_initial_kg, rest_sec, why} | {name, duration_sec, cue, why}
      altRejectedByBlock: {}, // { blockIndex: [name, name...] }
      // Pesos del último entreno por exercise_key
      lastWeights: {},
      // Plan PT (LLM): array {date, type, day_key, reason}
      ptPlan: [],
      ptLoading: false,
      // Día seleccionado en el calendario
      selectedDay: null, // {date, type, day_key, reason, isPast, isToday, isFuture, sessionData?}
      // Resumen sesión pasada
      summary: null, // {session, sets[], events[], origin}
      // Set tracker (gym)
      setIndex: 0,
      currentReps: null,
      currentWeight: null,
      // Timer (gym)
      timerLeft: 0,
      timerEndsAt: 0,
      paused: false,
      resting: false,
      _timerHandle: null,
      _elapsedHandle: null,
      _startedMs: 0,
      elapsedFmt: '0:00',
      blink: false,
      // Lock anti-doble-tap durante una acción de sesión (HECHO, saltar, etc.).
      // El botón se bloquea hasta que la acción acaba (incluyendo network).
      _busy: false,
      // Editor del resumen
      editOpen: false,
      editText: '',
      editRecording: false,
      editLoading: false,
      editError: '',
      editSummary: '',
      _editRec: null,
    },

    // Sub-vista del Sport tab: 'menu' | 'gym' | 'cycling'
    sportSub: 'menu',
    // Detección viewport
    isDesktop: false,

    // Web Bluetooth HR (Bluefy iOS / Chrome Android)
    ble: {
      supported: false,
      connected: false,
      bpm: null,
      device: null,
      error: '',
      lastTs: 0,
    },

    // Cycling — todo aislado en su propio namespace
    cyc: {
      sub: 'menu', // 'menu' | 'rodar' | 'history' | 'detail' | 'segments'
      ridePane: 'control', // 'control' | 'map' | 'ghost'
      active: null,
      sessionId: null,
      hr: null,
      speed: null,
      avgSpeed: null,
      maxSpeed: 0,
      distance: 0,
      elapsedSec: 0,
      elapsedFmt: '0:00',
      lastTs: null,
      points: [],
      lastLat: null,
      lastLng: null,
      hrZoneMin: null,
      hrZoneMax: null,
      zoneStatus: 'idle',
      zonePosition: 0,
      outOfZoneSec: 0,
      // Extras de LiveTrack
      cadence: null,
      power: null,
      calories: null,
      altitude: null,
      _liveHandle: null,
      _elapsedHandle: null,
      _startMs: null,
      _map: null,
      _polyline: null,
      _marker: null,
      _gpsHandle: null,
      _lastSavedMs: 0,
      mapZoomLevel: 'mid',
      _autoFollow: true,
      sessions: [],
      detail: null,
      defaultZones: null,
      // Pausa: tiempo y distancia dejan de acumular
      paused: false,
      _pausedAccumMs: 0,
      _pauseStartMs: null,
      // Buffer GPS para suavizado (rolling 6s)
      _gpsBuffer: [],
      // Countdown + warmup
      countdown: null,        // 5..0 mientras se calibra GPS antes del ride
      _warmupUntilMs: 0,      // timestamp hasta el cual descartamos lecturas (post-countdown)
      _lastDisplayedSpeed: 0, // velocidad suavizada con filtro exponencial
      // Gap recovery (lectura blackout)
      reconstructing: false,
      reconstructMsg: '',
      _lastAcceptedTs: null,
      _lastAcceptedLat: null,
      _lastAcceptedLng: null,
      // Segmentos
      segments: [],
      segEdit: {
        name: '', start: null, end: null,
        distance_m: null, ele_gain_m: null,
        pathPts: null,      // trazado real (tramo de la ruta) [[lat,lng],...] → se guarda como polyline
        editSegId: null,    // si != null, estamos rehaciendo el trazado de un segmento existente
        ride: null, saving: false,
        markingMode: null,  // 'start' | 'end' | null
        _map: null, _markerStart: null, _markerEnd: null, _ro: null,
      },
      lastSegment: null,
      lastRanking: [],
      // ── Ghost mode v103 ──
      // Distinguimos:
      //   nearbySegments → segmentos con start a <1km del usuario (para mapa, no selector)
      //   insideSegments → segmentos en los que el usuario está DENTRO (start visitado,
      //                    end no alcanzado). Pueden ser varios simultáneos. Pueblan el selector.
      //   approachSeg    → el más cercano de nearby que aún no es inside (alerta de aproximación)
      //   activeSeg      → el segmento actualmente seleccionado en el panel (mirror de insideSegments[selectedSegId])
      activeSeg: null,
      approachSeg: null,
      approachDistM: null,
      nearbySegments: [],
      insideSegments: [],      // [{ id, name, distance_m, start_lat, ..., _enteredMs }]
      selectedSegId: null,
      segGhost: null,          // { segment, attempts, pr_polyline } cacheado por selectedSegId
      ghostElapsedFmt: '',
      ghostDeltaSec: null,
      ghostDistInSeg: 0,
      ghostBlinkOn: false,
      ghostMapVisible: false, // mapa oculto por defecto, se muestra con botón
      segPickerOpen: false,   // selector de tramo táctil desplegado (ROW 1 del pane ghost)
      endPrompt: null,        // overlay fin de ruta: null | 'main' | 'confirmDiscard'
      _abandonedSegIds: [],   // tramos anulados por desvío en la ruta actual
      segDetail: null,        // ficha de segmento abierta (objeto segmento)
      segAttempts: [],        // intentos del segmento abierto (cronológico)
    },
    camTab: 'capture', // 'capture' | 'coach' | 'evaluation'
    nutDetailsOpen: false, // abre la lista de comidas a pantalla completa (overlay)
    // Tras registrar una comida, mostramos un resumen de "últimos registros"
    // durante 2 min y luego se oculta solo.
    recent: { visible: false, _timer: null },
    coachInline: { result: '', html: '', loading: false, error: '' },
    // Refinamiento inline de una comida: { id, text, eaten_at, saving, error }
    mealEdit: null,
    mealEditMicHandle: null,
    // Readiness para arrancar ruta: { computed_at, muscle, nutrition, weather }
    cycReadiness: null,
    cycReadinessLoading: false,
    cycReadinessError: '',
    // Permisos: estado consultado vía navigator.permissions / probes ligeros
    permsState: {
      gps: 'unknown',       // unknown | granted | prompt | denied | unsupported
      cam: 'unknown',
      mic: 'unknown',
      notif: 'unknown',
      ble: 'unknown',
      wakeLock: 'unknown',
      push: 'unknown',
    },
    permsChecking: false,
    expandedMeal: null,
    garmin: { email: '', password: '' },
    gymEquip: {
      dumbbells: false, barbells: false, squat_rack: false, adjustable_bench: false,
      leg_machines: false, cables: false, cardio: false, functional: false, pullup_bar: false,
    },
    mealDetail: null,
    _daily: null,

    async init() {
      try {
        registerSW().catch(() => {});
        // Si la app pierde la sesión (401 mid-sesión), volvemos a login (no auto-invitado
        // para no cambiar de cuenta en silencio ni hacer bucles).
        window.addEventListener('auth:unauthorized', () => {
          this.auth.user = null;
          this.view = 'login';
        });
        // Multiusuario sin fricción: valida el token o crea un invitado. Nadie
        // está obligado a registrarse para entrar.
        const ok = await this._ensureSession();
        if (!ok) {
          this.view = 'login';   // solo si ni siquiera se pudo crear invitado (offline)
          this.loaded = true;
          return;
        }
        try { await api.health(); } catch {}
        this.loadExerciseImages().catch(() => {});
        await this.loadAll();
        this.loaded = true;
        // Chequeo de versión (1/día) + recordatorio de registro a invitados.
        this.checkVersion().catch(() => {});
        // Versión publicada para mostrarla en Ajustes → Acerca de (sin throttle).
        api.version().then(({ version }) => { if (version) this.serverVersion = version; }).catch(() => {});
        // Tick global cada segundo. Lo usan los getters reactivos de tiempo
        // transcurrido (banner de actividad activa en Home, etc.). Coste irrisorio.
        this.nowMs = Date.now();
        setInterval(() => { this.nowMs = Date.now(); }, 1000);
        setInterval(() => {
          if (this.view !== 'home') return;
          if (document.visibilityState !== 'visible') return;  // battery: skip si oculta
          this.loadToday();
        }, 30000);
        this.audio.supported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
        // Viewport reactivo: ≥960px → layout desktop (2 columnas, features extra)
        const mq = window.matchMedia('(min-width: 960px)');
        this.isDesktop = mq.matches;
        try { mq.addEventListener('change', (e) => { this.isDesktop = e.matches; }); }
        catch { mq.addListener?.((e) => { this.isDesktop = e.matches; }); }
        this._initPullToRefresh();
        this.$watch('view', (v) => {
          try {
            if (v !== 'camera' && this.cam._stream) this._stopStream();
            if (v !== 'camera' && this.cam.state === 'streaming') this.cam.state = this.cam.preview ? 'preview' : 'idle';
            if (v !== 'coach' && this.coach._stream) this._stopCoachStream();
            if (v !== 'sport') this._destroyCyclingMap();
            if (v !== 'sport') this._destroyRideDetailMap();
            if (v !== 'sport') this._destroySegEditMap();
            if (v === 'camera') {
              this.loadToday().then(() => {
                if (this.hasPendingMeals) this._startMealPolling();
              }).catch(() => {});
            }
            // Si nos vamos de nutricion con micro activo, lo paramos
            if (v !== 'camera' && this.audio.recording) this.stopMic();
          } catch (e) { console.warn('view watch', e); }
          this._syncHashFromState();
        });
        // Pausa el refresh de home si la pestaña/PWA está oculta (battery saver)
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && this.view === 'home') {
            this.loadToday().catch(() => {});
          }
        });
        // Hash routing — bind URL ↔ estado
        this._installHashRouter();
        // Onboarding de permisos: pantalla en el primer arranque
        if (!localStorage.getItem('permissionsAsked')) {
          this.view = 'onboarding';
        }
        // Web Bluetooth: detección de soporte (Bluefy iOS, Chrome desktop/Android)
        this.ble.supported = bleHr.isSupported();
        // Sync trackpoints cycling pendientes (best-effort)
        setTimeout(() => { this._syncPendingTrackpoints?.().catch(() => {}); }, 4000);
      } catch (e) {
        console.error('init crashed', e);
        this.loaded = true;
      }
    },

    // ── AUTH (multiusuario + invitados) ──
    get isGuest() { return !!this.auth.user?.is_guest; },
    // Valida el token actual contra /api/auth/me. Devuelve true si hay sesión.
    async _checkSession() {
      if (!getToken()) return false;
      try {
        this.auth.user = await api.me();
        return true;
      } catch {
        clearToken();
        return false;
      }
    },
    // Garantiza una sesión: usa el token válido o crea un invitado anónimo.
    async _ensureSession() {
      if (await this._checkSession()) return true;
      clearToken();
      try {
        const res = await api.guest();
        setToken(res.token);
        this.auth.user = res.user;
        return true;
      } catch { return false; }
    },
    async _afterAuth(res) {
      // Tras login: guarda token nuevo, recarga datos de esa cuenta y entra.
      setToken(res.token);
      this.auth.user = res.user;
      this.auth.password = ''; this.auth.error = '';
      this.loaded = false;
      try { await api.health(); } catch {}
      this.loadExerciseImages().catch(() => {});
      await this.loadAll();
      this.loaded = true;
      this.view = localStorage.getItem('permissionsAsked') ? 'home' : 'onboarding';
    },
    async doLogin() {
      const email = (this.auth.email || '').trim();
      const pw = this.auth.password || '';
      if (!email || !pw) { this.auth.error = 'Email y contraseña'; return; }
      this.auth.busy = true; this.auth.error = '';
      try {
        const res = await api.login(email, pw);
        await this._afterAuth(res);
      } catch (e) {
        this.auth.error = e.message || 'No se pudo iniciar sesión';
      } finally { this.auth.busy = false; }
    },
    // Registro = claim: el invitado actual fija email+password conservando sus datos.
    // (Si por algún motivo no hubiera invitado, cae a signup.)
    async doRegister() {
      const email = (this.auth.email || '').trim();
      const pw = this.auth.password || '';
      if (!email || pw.length < 8) { this.auth.error = 'Email válido y contraseña ≥ 8 caracteres'; return; }
      this.auth.busy = true; this.auth.error = '';
      try {
        if (this.isGuest) {
          const { user } = await api.claim(email, pw, (this.auth.displayName || '').trim() || undefined);
          this.auth.user = user;             // mismo token/sesión, ahora cuenta real
        } else {
          await this._afterAuth(await api.signup(email, pw, (this.auth.displayName || '').trim() || undefined));
        }
        this.auth.password = '';
        this.view = 'home';
      } catch (e) {
        this.auth.error = e.message || 'No se pudo registrar';
      } finally { this.auth.busy = false; }
    },
    async doLogout() {
      if (this.isGuest && !confirm('Tu cuenta es temporal (sin registrar). Si cierras sesión perderás el acceso a estos datos. ¿Continuar?')) return;
      try { await api.logout(); } catch {}
      clearToken();
      this.auth.user = null;
      this.auth.email = ''; this.auth.password = '';
      this.auth.mode = 'login';
      this.view = 'login';
    },
    // Desde la pantalla de login: continuar sin cuenta (crea invitado).
    async continueAsGuest() {
      this.auth.busy = true; this.auth.error = '';
      const ok = await this._ensureSession();
      this.auth.busy = false;
      if (ok) { this.loaded = false; await this.loadAll(); this.loaded = true; this.view = localStorage.getItem('permissionsAsked') ? 'home' : 'onboarding'; }
      else this.auth.error = 'Sin conexión';
    },

    // ── VERSIÓN / BANNER (M10 + M11) ──
    // Comprueba 1/día si la versión del servidor difiere de la nuestra → update.
    async checkVersion() {
      const KEY = 'lastVersionCheck';
      const last = Number(localStorage.getItem(KEY) || 0);
      if (Date.now() - last < 20 * 3600 * 1000) return;  // throttle ~1/día
      try {
        const { version } = await api.version();
        localStorage.setItem(KEY, String(Date.now()));
        if (version && version !== this.appVersion.version) {
          this.update.available = true; this.update.latest = version;
        }
      } catch {}
    },
    applyUpdate() {
      // Network-first SW: una recarga baja el código nuevo. Forzamos update del SW.
      try { navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {}); } catch {}
      location.reload();
    },
    // Banner único con prioridad: actualización > registro.
    get activeBanner() {
      if (this.update.available) return 'update';
      if (this.isGuest && !this.bannerDismissed && this._guestReminderDue()) return 'register';
      return null;
    },
    _guestReminderDue() {
      const snooze = Number(localStorage.getItem('guestReminderSnooze') || 0);
      return Date.now() - snooze > 24 * 3600 * 1000;  // re-aparece cada 24h
    },
    snoozeRegister() {
      localStorage.setItem('guestReminderSnooze', String(Date.now()));
      this.bannerDismissed = true;
    },
    openRegister() {
      this.auth.mode = 'register'; this.auth.error = ''; this.auth.email = ''; this.auth.password = '';
      this.view = 'login';
    },

    // ── ROUTER (hash-based) ──
    _installHashRouter() {
      // Watchers: cambios de estado → URL
      this.$watch('sportSub', () => this._syncHashFromState());
      this.$watch('cyc.sub', () => this._syncHashFromState());
      this.$watch('gym.subview', () => this._syncHashFromState());
      // Eventos del browser (back/forward, F5)
      window.addEventListener('hashchange', () => this._applyHashToState());
      // Lectura inicial
      this._applyHashToState();
    },

    _syncHashFromState() {
      if (this._routerLocked) return;
      const target = this._hashFromState();
      const current = (location.hash || '').replace(/^#/, '');
      if (current !== target) {
        // replaceState para no llenar el history con cada cambio de subview
        history.replaceState(null, '', '#' + target);
      }
    },

    _hashFromState() {
      const v = this.view;
      if (v === 'onboarding') return '';
      if (v === 'home') return '/';
      if (v === 'camera') return '/nutricion';
      if (v === 'coach') return '/coach';
      if (v === 'weight') return '/peso';
      if (v === 'stats') return '/stats';
      if (v === 'settings') return '/ajustes';
      if (v === 'sport') {
        const ss = this.sportSub;
        if (ss === 'gym') {
          const sub = this.gym?.subview;
          if (sub === 'planner') return '/sport/gym/planner';
          if (sub === 'config') return '/sport/gym/config';
          return '/sport/gym';
        }
        if (ss === 'cycling') {
          const sub = this.cyc?.sub;
          if (sub === 'history') return '/sport/bike/history';
          if (sub === 'segments') return '/sport/bike/segments';
          return '/sport/bike';
        }
        return '/sport';
      }
      return '/';
    },

    _applyHashToState() {
      const raw = (location.hash || '').replace(/^#/, '') || '/';
      const parts = raw.split('/').filter(Boolean); // p.ej. ['sport', 'bike', 'segments']
      this._routerLocked = true;
      try {
        const p0 = parts[0];
        if (!p0 || p0 === '') {
          if (this.view !== 'onboarding') this.view = 'home';
        } else if (p0 === 'nutricion') {
          this.view = 'camera';
        } else if (p0 === 'coach') {
          this.view = 'coach';
          this.openCoach?.();
        } else if (p0 === 'peso') {
          this.view = 'weight';
        } else if (p0 === 'stats') {
          this.view = 'stats';
        } else if (p0 === 'ajustes') {
          this.view = 'settings';
        } else if (p0 === 'sport') {
          this.view = 'sport';
          const p1 = parts[1];
          if (p1 === 'gym') {
            this.sportSub = 'gym';
            const p2 = parts[2];
            this.loadGym?.().catch(() => {});
            if (p2 === 'planner') this.gym.subview = 'planner';
            else if (p2 === 'config') this.gym.subview = 'config';
          } else if (p1 === 'bike') {
            this.sportSub = 'cycling';
            const p2 = parts[2];
            this.loadCycling?.().catch(() => {});
            if (p2 === 'history') { this.cyc.sub = 'history'; this.loadCyclingHistory?.().catch(() => {}); }
            else if (p2 === 'segments') { this.cyc.sub = 'segments'; this.openSegmentsView?.(); }
            else this.cyc.sub = 'menu';
          } else {
            this.sportSub = 'menu';
            this.loadGym?.().catch(() => {});
          }
        }
      } finally {
        // Damos un tick para que Alpine se asiente antes de re-habilitar el sync
        setTimeout(() => { this._routerLocked = false; }, 50);
      }
    },

    // ── ONBOARDING (permisos) ──
    onboarding: {
      gps: 'pending', cam: 'pending', mic: 'pending', notif: 'pending',
      requesting: false,
    },
    // Lista de permisos todavía sin resolver. `prompt` también cuenta porque el
    // navegador no lo concedió: el usuario lo dejó a medias.
    get onboardingPending() {
      const keys = ['gps','cam','mic','notif'];
      return keys.filter((k) => this.onboarding[k] === 'pending' || this.onboarding[k] === 'prompt');
    },
    get onboardingAllResolved() { return this.onboardingPending.length === 0; },
    get onboardingAnyResolved() {
      const keys = ['gps','cam','mic','notif'];
      return keys.some((k) => this.onboarding[k] !== 'pending');
    },
    permLabel(kind) {
      return { gps: 'la ubicación', cam: 'la cámara', mic: 'el micrófono', notif: 'las notificaciones' }[kind] || 'el permiso';
    },
    async _requestPermission(kind) {
      if (kind === 'gps') {
        return new Promise((resolve) => {
          if (!navigator.geolocation) { this.onboarding.gps = 'unsupported'; return resolve(); }
          navigator.geolocation.getCurrentPosition(
            () => { this.onboarding.gps = 'granted'; resolve(); },
            (e) => { this.onboarding.gps = e.code === 1 ? 'denied' : 'error'; resolve(); },
            { timeout: 10000 },
          );
        });
      }
      if (kind === 'cam') {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          s.getTracks().forEach((t) => t.stop());
          this.onboarding.cam = 'granted';
        } catch { this.onboarding.cam = 'denied'; }
        return;
      }
      if (kind === 'mic') {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true });
          s.getTracks().forEach((t) => t.stop());
          this.onboarding.mic = 'granted';
        } catch { this.onboarding.mic = 'denied'; }
        return;
      }
      if (kind === 'notif') {
        try {
          if (!('Notification' in window)) { this.onboarding.notif = 'unsupported'; return; }
          const r = await Notification.requestPermission();
          this.onboarding.notif = r === 'granted' ? 'granted' : (r === 'denied' ? 'denied' : 'prompt');
        } catch { this.onboarding.notif = 'error'; }
      }
    },
    // Pide solo los permisos todavía pendientes. Si ya está todo resuelto, no hace nada.
    async requestAllPermissions() {
      const pending = this.onboardingPending;
      if (pending.length === 0) return;
      this.onboarding.requesting = true;
      for (const kind of pending) {
        await this._requestPermission(kind);
      }
      this.onboarding.requesting = false;
    },
    // Re-intenta un solo permiso (cuando el usuario pulsa la fila). Si el navegador
    // ya lo tiene `denied` no abrirá prompt (limitación del navegador), pero al menos
    // damos feedback.
    async retryPermission(kind) {
      if (this.onboarding.requesting) return;
      this.onboarding.requesting = true;
      const before = this.onboarding[kind];
      await this._requestPermission(kind);
      // Si el navegador devuelve denied otra vez, avisar al usuario con un toast
      if (before === 'denied' && this.onboarding[kind] === 'denied') {
        this.toast?.(`${this.permLabel(kind)}: actívalo en Ajustes del navegador / sistema.`);
      }
      this.onboarding.requesting = false;
    },
    finishOnboarding() {
      try { localStorage.setItem('permissionsAsked', '1'); } catch {}
      this.view = 'home';
    },

    // ── Actividad activa cruzando vistas (Home banner) ──
    // Detecta si hay sesión de gym o ruta de bici en curso, calcula el tiempo
    // transcurrido en vivo (basado en `started_at` del servidor, no en intervalos
    // locales — así sobrevive a recargas y a moverse por la app).
    get hasActiveActivity() {
      return !!(this.gym?.activeSession || this.cyc?.sessionId);
    },
    _elapsedFromIso(iso) {
      if (!iso) return null;
      const start = new Date(iso.includes('Z') || iso.includes('+') ? iso : iso + 'Z').getTime();
      if (!Number.isFinite(start)) return null;
      const sec = Math.max(0, Math.round(((this.nowMs || Date.now()) - start) / 1000));
      return this.formatSec(sec);
    },
    get activeGymElapsed() {
      return this._elapsedFromIso(this.gym?.activeSession?.started_at);
    },
    get activeCyclingElapsed() {
      // Si el timer local está corriendo, su formato ya es preciso.
      if (this.cyc?.elapsedFmt && this.cyc?.elapsedSec > 0) return this.cyc.elapsedFmt;
      return this._elapsedFromIso(this.cyc?.active?.started_at);
    },
    resumeGymFromHome() {
      this.view = 'sport';
      this.sportSub = 'gym';
      this.loadGym?.().then(() => {
        if (this.gym.activeSession) this.resumeActiveSession();
      }).catch(() => {});
    },
    resumeCyclingFromHome() {
      this.view = 'sport';
      this.sportSub = 'cycling';
      this.cyc.sub = 'rodar';
      // El timer + GPS deberían seguir corriendo desde cyclingStart().
      // Forzar re-init del mapa cuando el usuario llega.
      this.$nextTick(() => this._initCyclingMap?.());
    },

    // Navegación por el tab bar inferior. SIEMPRE va al inicio de la sección,
    // descartando cualquier subview activo (gym/cycling/coach/etc).
    // El estado de sesiones activas (gym session, cycling session) NO se toca:
    // los timers y el GPS siguen corriendo en background.
    goToTab(name) {
      if (name === 'home') {
        this.view = 'home';
      } else if (name === 'camera') {
        this.view = 'camera';
        this.camTab = 'capture';
      } else if (name === 'sport') {
        this.view = 'sport';
        this.sportSub = 'menu';
        // gym.subview y cyc.sub se quedan como estén — si vuelve a entrar al
        // gym/cycling desde el menú, retoma donde estaba.
        this.loadGym?.().catch(() => {});
      } else if (name === 'weight') {
        this.view = 'weight';
        this.loadStats?.().catch(() => {});
      }
    },

    haptic(kind = 'light') {
      // navigator.vibrate funciona en Android. iOS Safari ignora silenciosamente.
      if (!navigator.vibrate) return;
      if (kind === 'light') navigator.vibrate(10);
      else if (kind === 'medium') navigator.vibrate(25);
      else if (kind === 'success') navigator.vibrate([12, 40, 12]);
      else if (kind === 'error') navigator.vibrate([30, 60, 30]);
    },

    _initPullToRefresh() {
      let startY = null;
      let scrolling = false;
      const threshold = 80;
      document.addEventListener('touchstart', (e) => {
        if (window.scrollY > 0 || this.view !== 'home') return;
        startY = e.touches[0].clientY;
        scrolling = false;
      }, { passive: true });

      document.addEventListener('touchmove', (e) => {
        if (startY == null) return;
        const dy = e.touches[0].clientY - startY;
        if (dy > 5 && window.scrollY === 0 && !scrolling) {
          this.pull.active = true;
          this.pull.dy = Math.min(threshold * 1.5, dy * 0.5);
        }
        if (dy < 0) scrolling = true;
      }, { passive: true });

      document.addEventListener('touchend', async () => {
        if (!this.pull.active) { startY = null; return; }
        const triggered = this.pull.dy >= threshold * 0.7;
        this.pull.active = false;
        this.pull.dy = 0;
        startY = null;
        if (triggered) {
          this.haptic('medium');
          this.refreshing = true;
          try {
            await api.syncGarmin().catch(() => {});
            await this.loadAll();
            this.haptic('success');
          } finally {
            this.refreshing = false;
          }
        }
      });
    },

    toggleMic() {
      if (this.audio.recording) { this.stopMic(); return; }
      this.startMic();
    },

    stopMic() {
      // Safari iOS a veces ignora stop(); abort() funciona mejor.
      this.audio._userStopped = true;  // Bandera para que onend no reinicie
      const r = this.audio._rec;
      if (r) {
        try { r.onresult = null; r.onend = null; r.onerror = null; } catch {}
        try { r.abort(); } catch {}
        try { r.stop(); } catch {}
      }
      if (this.audio._timer) { clearTimeout(this.audio._timer); this.audio._timer = null; }
      this.audio._rec = null;
      this.audio.recording = false;
    },

    startMic() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { this.audio.error = 'Dictado no disponible'; return; }
      this.audio.error = '';
      const r = new SR();
      r.lang = 'es-ES';
      r.interimResults = true;
      r.continuous = true;          // No se detiene en cada pausa
      r.maxAlternatives = 1;
      // Persistimos el texto final acumulado en this.audio._finalBase
      // para no perder lo dictado en reinicios automáticos.
      this.audio._finalBase = this.textInput || '';
      r.onresult = (e) => {
        let interim = '';
        let finalChunk = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalChunk += t + ' ';
          else interim += t;
        }
        if (finalChunk) {
          this.audio._finalBase = (this.audio._finalBase + ' ' + finalChunk).trim();
        }
        this.textInput = (this.audio._finalBase + ' ' + interim).trim();
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return; // Ignora silencios
        this.audio.error = 'Audio: ' + (e.error || 'error');
      };
      // Auto-reinicio: si el motor de Speech finaliza solo (Safari lo hace pasados
      // unos segundos de silencio) y el usuario aún no ha pulsado stop, reiniciamos.
      r.onend = () => {
        if (this.audio._userStopped) {
          this.audio.recording = false;
          this.audio._rec = null;
          return;
        }
        try { r.start(); } catch (e) {
          // Si el reinicio falla (algunos engines lockean por throttle), espera 200ms
          setTimeout(() => { try { r.start(); } catch {} }, 200);
        }
      };
      this.audio._rec = r;
      this.audio._userStopped = false;
      this.audio.recording = true;
      try { r.start(); }
      catch (e) { this.audio.error = e.message; this.stopMic(); }
    },

    async loadAll() {
      await Promise.all([this.loadProfile(), this.loadToday(), this.loadStats(), this.loadHomeGym()]);
      this.computeTargets();
    },
    // Carga ligera para que el dashboard tenga "hoy te toca" + racha sin abrir gym
    async loadNutritionEval() {
      if (this.nutEval.loaded) return; // primer load lazy
      try {
        const r = await api.nutritionEvaluations(8);
        this.nutEval.history = r.evaluations || [];
        this.nutEval.latest = this.nutEval.history[0] || null;
        this.nutEval.loaded = true;
      } catch (e) { console.warn('nutEval load', e); }
    },

    async runNutritionEvaluation() {
      this.nutEval.loading = true;
      try {
        const r = await api.nutritionEvaluate(7);
        // Refresca histórico
        const list = await api.nutritionEvaluations(8);
        this.nutEval.history = list.evaluations || [];
        this.nutEval.latest = this.nutEval.history[0] || r;
        this.toast('Evaluación lista');
        this.haptic('success');
      } catch (e) {
        alert('No se pudo evaluar: ' + (e?.message || e));
      } finally {
        this.nutEval.loading = false;
      }
    },

    scoreClass(score) {
      if (score == null) return '';
      if (score >= 80) return 'score-good';
      if (score >= 60) return 'score-ok';
      return 'score-bad';
    },

    async loadHomeGym() {
      try {
        const [g, plan] = await Promise.all([
          api.gymActive().catch(() => ({ sessions: [] })),
          api.ptPlan(7).catch(() => ({ plan: [] })),
        ]);
        this.gym.sessions = g.sessions || [];
        this.gym.ptPlan = plan.plan || [];
        const todayStr = new Date().toISOString().slice(0, 10);
        this.gym.activeSession = (g.sessions || []).find(
          (s) => s.status === 'active' && (s.started_at || '').slice(0, 10) === todayStr,
        ) || null;
      } catch (e) { console.warn('home gym', e); }
    },
    async loadProfile() {
      try { this.profile = await api.getProfile(); cache.set('profile', this.profile); }
      catch { this.profile = (await cache.get('profile')) || {}; }
      // Hydrate gymEquip from profile.gym_equipment (JSON string)
      try {
        if (this.profile.gym_equipment) {
          const parsed = JSON.parse(this.profile.gym_equipment);
          this.gymEquip = { ...this.gymEquip, ...parsed };
        }
      } catch {}
    },
    async loadToday() {
      try {
        const t = await api.today();
        this.todayMeals = t.meals || [];
        this.todayWorkouts = t.workouts || [];
        this._daily = t.daily;
      } catch (e) { console.warn('today', e); }
    },
    async loadStats() {
      try {
        const r = await api.stats(30);
        this.days = r.days || [];
        // Recalcula targets usando media real de quemado (si hay datos) por encima
        // de lo que devuelve el servidor (que sólo conoce el formulario BMR).
        this.computeTargets();
      } catch (e) { console.warn('stats', e); }
    },

    // Media de kcal quemadas por día sobre días completos con datos (excluye hoy).
    // Usa los últimos 14 días disponibles, mínimo 3 para considerar fiable.
    // null si no hay suficientes datos → caemos al cálculo BMR formula.
    get realAvgBurn() {
      const days = (this.days || []).slice(0, -1); // excluye HOY (último)
      const withData = days.filter((d) => (d.kcal_burned || 0) > 0);
      // Tomamos los últimos 14 días con datos
      const tail = withData.slice(-14);
      if (tail.length < 3) return null;
      const sum = tail.reduce((a, d) => a + d.kcal_burned, 0);
      return Math.round(sum / tail.length);
    },
    get realAvgBurnDays() {
      const days = (this.days || []).slice(0, -1);
      return days.filter((d) => (d.kcal_burned || 0) > 0).slice(-14).length;
    },

    computeTargets() {
      const w = Number(this.profile.weight_kg) || 75;
      const h = Number(this.profile.height_cm) || 175;
      const age = Number(this.profile.age) || 30;
      const ppk = Number(this.profile.protein_per_kg) || 2.0;
      const pct = (Number(this.profile.surplus_pct) || 15) / 100;
      const goal = this.profile.goal || 'gain';
      // TDEE: si tenemos ≥3 días reales con kcal_burned, usamos esa media (refleja
      // tu actividad real). Si no, fallback a BMR × 1.55 (Mifflin-St Jeor).
      const realBurn = this.realAvgBurn;
      const tdee = realBurn != null
        ? realBurn
        : Math.round((10 * w + 6.25 * h - 5 * age + 5) * 1.55);
      const factor = goal === 'lose' ? (1 - pct) : goal === 'maintain' ? 1 : (1 + pct);
      const target = Math.round(tdee * factor);
      this.targets = {
        calories: this.profile.target_calories || target,
        protein_g: this.profile.target_protein_g || Math.round(w * ppk),
        _tdee_source: realBurn != null ? 'real' : 'formula',
        _tdee_value: tdee,
      };
    },
    // ¿Cuántos gramos de proteína faltan para llegar al target? Negativo si superado.
    get proteinDeficit() {
      const t = this.targets.protein_g || 0;
      const got = Math.round(this.stats.protein_g || 0);
      return Math.max(0, t - got);
    },
    get proteinPerKgLeft() {
      const w = Number(this.profile.weight_kg) || 75;
      if (!w) return null;
      return Math.round((this.proteinDeficit / w) * 10) / 10;
    },

    // ──── Goal-aware home card ────
    get goalKey() { return this.profile.goal || 'gain'; },
    get goalLabel() {
      return { gain: 'Ganar masa', lose: 'Perder grasa', maintain: 'Mantener' }[this.goalKey] || 'Ganar masa';
    },
    // Mantén goalIcon como string (legacy) por si se usa en algún lugar suelto,
    // pero la UI principal usa SVGs renderizados directamente en index.html.
    get goalIcon() {
      return { gain: '📈', lose: '📉', maintain: '⚖️' }[this.goalKey] || '📈';
    },
    // Diferencia ingesta − objetivo. >0 = pasado del target, <0 = faltan.
    get goalDelta() { return Math.round((this.stats.kcal_in || 0) - (this.targets.calories || 0)); },
    // Estado: 'on' dentro de ±5% del target, 'low' faltan, 'over' pasado.
    get goalStatus() {
      const t = this.targets.calories || 0;
      if (!t) return 'low';
      const d = this.goalDelta;
      const tol = Math.max(80, t * 0.05);
      if (Math.abs(d) <= tol) return 'on';
      return d > 0 ? 'over' : 'low';
    },
    get goalDeltaSign() {
      const d = this.goalDelta;
      return d > 0 ? '+' : (d < 0 ? '−' : '');
    },

    // Calidad nutricional del día: media ponderada por kcal de health_score (1-5).
    // null si no hay ninguna comida puntuada.
    get todayHealthAvg() {
      const meals = this.realMeals.filter((m) => Number.isFinite(Number(m.health_score)));
      if (!meals.length) return null;
      let w = 0, s = 0;
      for (const m of meals) {
        const weight = Math.max(1, Number(m.calories) || 1);
        w += weight;
        s += weight * Number(m.health_score);
      }
      return w > 0 ? s / w : null;
    },
    // Posición 0-100% para el marcador en la barra rojo→verde (1=0%, 5=100%).
    get todayHealthPct() {
      const v = this.todayHealthAvg;
      if (v == null) return null;
      return Math.max(0, Math.min(100, ((v - 1) / 4) * 100));
    },
    get todayHealthLabel() {
      const v = this.todayHealthAvg;
      if (v == null) return 'Aún sin datos';
      if (v >= 4.0) return 'Calidad alta';
      if (v >= 3.0) return 'Calidad media';
      if (v >= 2.0) return 'Calidad baja';
      return 'Muy baja';
    },
    healthPctForMeal(m) {
      const hs = Number(m?.health_score);
      if (!Number.isFinite(hs)) return null;
      return Math.max(0, Math.min(100, ((hs - 1) / 4) * 100));
    },
    // Color sólido para la barra de progreso kcal del día.
    // El ANCHO indica % kcal sobre objetivo; el COLOR indica calidad media (1-5).
    // Así una misma barra te dice "cuánto has comido" y "qué tan bien comes".
    get todayHealthColor() {
      const v = this.todayHealthAvg;
      if (v == null) return '#7a8896'; // sin datos → gris neutro
      if (v >= 4.0) return '#22c55e';  // verde
      if (v >= 3.0) return '#facc15';  // amarillo
      if (v >= 2.0) return '#ff8a3d';  // naranja
      return '#ef4444';                // rojo
    },
    pct(a, b) { if (!a || !b) return 0; return Math.min(100, Math.round((a / b) * 100)); },
    formatSleep(min) { if (!min) return '–'; const h = Math.floor(min / 60); const m = min % 60; return `${h}h${String(m).padStart(2,'0')}`; },

    get greeting() {
      const h = new Date().getHours();
      const name = this.profile.display_name ? `, ${this.profile.display_name.split(' ')[0]}` : '';
      if (h < 6) return `Buenas noches${name}`;
      if (h < 13) return `Buenos días${name}`;
      if (h < 21) return `Buenas tardes${name}`;
      return `Buenas noches${name}`;
    },
    get todayLong() {
      return new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
    },
    get hasFreshGarmin() {
      if (!this.profile.garmin_last_sync_at) return false;
      const min = (Date.now() - new Date(this.profile.garmin_last_sync_at).getTime()) / 60000;
      return min < 60;
    },
    formatTime(iso) { if (!iso) return ''; return new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); },
    mealKcalPct(m) { return Math.min(100, Math.round((m.calories / (this.targets.calories / 3)) * 100)); },
    ratingForMeal(m) {
      // Criterio: health_score 1-5 puntuado por el LLM por calidad nutricional del alimento.
      // 4-5 verde · 3 amarillo · 1-2 rojo. Si no hay score, sin color (la UI oculta la barra).
      const hs = Number(m?.health_score);
      if (!Number.isFinite(hs)) return '';
      if (hs >= 4) return 'green';
      if (hs >= 3) return 'yellow';
      return 'red';
    },

    get pendingMeals() { return (this.todayMeals || []).filter((m) => m.status === 'pending'); },
    get pendingCount() { return this.pendingMeals.length; },
    get hasPendingMeals() { return this.pendingCount > 0; },
    get realMeals() { return (this.todayMeals || []).filter((m) => m.status !== 'pending'); },
    get todayMealsReversed() {
      return [...this.todayMeals].sort((a, b) => new Date(b.eaten_at) - new Date(a.eaten_at));
    },

    get stats() {
      const sum = (k) => this.realMeals.reduce((a, m) => a + (Number(m[k]) || 0), 0);
      return {
        kcal_in: sum('calories'),
        protein_g: sum('protein_g'),
        carbs_g: sum('carbs_g'),
        fat_g: sum('fat_g'),
        kcal_burned: this._daily?.calories_burned || 0,
        steps: this._daily?.steps,
        intensity_minutes: this._daily?.intensity_minutes,
      };
    },

    // Media gasto Garmin últimos 7 días (solo días con datos reales)
    get avgBurnedRecent() {
      const real = this.days.filter((d) => d.kcal_burned > 0);
      if (real.length === 0) return null;
      const last7 = real.slice(-7);
      return last7.reduce((a, d) => a + d.kcal_burned, 0) / last7.length;
    },

    // Superávit REAL (ingesta − gasto Garmin). Solo válido si hay datos.
    get realSurplus() {
      if (!this.stats.kcal_burned) return 0;
      return this.stats.kcal_in - this.stats.kcal_burned;
    },
    get realSurplusHint() {
      const w = Number(this.profile.weight_kg) || 75;
      const target = Math.round(w * 0.5); // ~3500 kcal/semana = 500 día → ajustar a w
      const targetDay = Math.round((Number(this.profile.surplus_pct) || 15) * (this.stats.kcal_burned || 0) / 100);
      const s = this.realSurplus;
      if (s < 0) return `Déficit. Para ganar masa necesitas +${targetDay} kcal sobre el gasto.`;
      if (s < targetDay * 0.5) return `Aún por debajo del superávit objetivo (~+${targetDay}).`;
      if (s < targetDay * 1.5) return `En zona de superávit lean (objetivo ~+${targetDay}).`;
      return `Superávit alto (>+${targetDay}). Riesgo de ganar grasa.`;
    },

    // Recuperación basada en horas de sueño
    get recoveryLabel() {
      const m = this.stats.sleep_minutes;
      if (!m) return '';
      const h = m / 60;
      if (h < 6) return 'Pobre';
      if (h < 6.75) return 'Justa';
      if (h < 8.5) return 'Buena';
      return 'Óptima';
    },
    get recoveryClass() {
      const l = this.recoveryLabel;
      return { Pobre: 'red', Justa: 'yellow', Buena: 'green', 'Óptima': 'green' }[l] || '';
    },
    // ── Acumulado nutricional del día (excluye pending y failed sin kcal) ──
    get todayMealsValid() {
      return (this.todayMeals || []).filter((m) => m.status !== 'pending' && (m.calories || 0) > 0);
    },
    get todayTotals() {
      const t = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0 };
      for (const m of this.todayMealsValid) {
        t.calories  += m.calories  || 0;
        t.protein_g += m.protein_g || 0;
        t.carbs_g   += m.carbs_g   || 0;
        t.fat_g     += m.fat_g     || 0;
        t.fiber_g   += m.fiber_g   || 0;
      }
      return t;
    },

    // Componentes objetivo de una dieta saludable. Se marcan por keywords
    // en las descripciones (LLM nos da descripciones razonablemente normalizadas).
    get dietComponentsList() {
      const all = this.todayMealsValid.map((m) => (m.description || '').toLowerCase()).join(' · ');
      const checks = [
        { key: 'veg',    icon: '🥬', label: 'Verdura',         re: /verdur|brócol|brocoli|espinaca|lechuga|tomate|pimiento|zanahoria|calabac|berenjen|coliflor|alcachof|judías verdes|kale|rúcula|champiñ|seta|ensalada|acelga|escarol|crudités|crucífer/ },
        { key: 'leg',    icon: '🫘', label: 'Legumbre',        re: /legumbre|lentej|garbanz|alubia|frijol|judía|haba|soja|tofu|edamame|hummus/ },
        { key: 'prot',   icon: '🍗', label: 'Proteína magra',  re: /pollo|pavo|ternera magra|cerdo magro|huevo|pescado|salmón|atún|merluza|bacalao|sardina|gamba|langostino|requesón|yogur griego|skyr|tofu|seitan|tempeh|jamón cocido|jamón ibérico/ },
        { key: 'fruit',  icon: '🍎', label: 'Fruta',           re: /fruta|manzana|plátano|pera|naranja|fresa|arándano|mango|kiwi|piña|sandía|melón|uva|ciruela|melocotón|nectarin|cereza|granad|higo|paraguay/ },
        { key: 'grain',  icon: '🌾', label: 'Cereal integral', re: /integral|avena|quinoa|trigo sarraceno|cebada|arroz integral|pan integral|copo|espelta|centeno|bulgur/ },
        { key: 'fat',    icon: '🥑', label: 'Grasa buena',     re: /aguacate|aceite de oliva|nuez|nueces|almendra|pistach|semilla|aceituna|avellana|chía|lino|anacard|sésamo|tahini/ },
        { key: 'water',  icon: '💧', label: 'Hidratación',     re: /agua|té|infusión|caldo/ },
      ];
      return checks.map((c) => ({ ...c, present: c.re.test(all) }));
    },

    // Score 0-100 — mix de macros + variedad + balance calórico
    get nutScore() {
      const valid = this.todayMealsValid;
      if (!valid.length) return null;
      const tgt = this.targets || {};
      const T = this.todayTotals;
      // Proteína (35%): % vs target. Cap a 100%.
      const protTgt = tgt.protein_g || 100;
      const protPct = Math.min(1, T.protein_g / protTgt);
      const protScore = protPct * 35;
      // Variedad (40%): cuántos componentes presentes / 7
      const comps = this.dietComponentsList;
      const present = comps.filter((c) => c.present).length;
      const varScore = (present / comps.length) * 40;
      // Balance kcal (25%): cuanto más cerca del target, mejor.
      const calTgt = tgt.calories || 2000;
      const ratio = T.calories / calTgt;
      let calScore;
      if (ratio >= 0.85 && ratio <= 1.10) calScore = 25;
      else if (ratio >= 0.70 && ratio <= 1.20) calScore = 17;
      else if (ratio >= 0.50 && ratio <= 1.35) calScore = 10;
      else calScore = 4;
      // Si todavía no llegamos a 600 kcal del día, capeamos a la baja para no inflar.
      if (T.calories < 600) calScore = Math.min(calScore, 12);
      return Math.round(protScore + varScore + calScore);
    },
    get nutQualityClass() {
      const s = this.nutScore;
      if (s == null) return 'na';
      if (s >= 75) return 'good';
      if (s >= 55) return 'ok';
      return 'low';
    },

    // Histórico de los últimos 7 días (hoy a la derecha)
    get last7Days() {
      const out = [];
      const today = new Date();
      const todayStr = today.toISOString().slice(0, 10);
      for (let i = 6; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        const dateStr = d.toISOString().slice(0, 10);
        const daySessions = (this.gym.sessions || []).filter((s) => s.d === dateStr);
        const gym = daySessions.find((s) => s.kind === 'gym');
        const cyc = daySessions.find((s) => s.kind === 'cycling');
        const planEntry = (this.gym.ptPlan || []).find((p) => p.date === dateStr);
        let label = 'Descanso';
        let cls = 'rest';
        let emoji = '😴';
        if (gym) {
          label = (this.dayTypeLabel('gym', gym.day_key) || 'Gym').replace(/^🏋️\s*/, '');
          cls = 'gym';
          emoji = '🏋️';
        } else if (cyc) {
          label = 'Bici';
          cls = 'cycling';
          emoji = '🚴';
        } else if (dateStr === todayStr && planEntry) {
          // Hoy aún sin sesión: muestra el plan
          label = (this.dayTypeLabel(planEntry.type, planEntry.day_key) || planEntry.type).replace(/^(🏋️|🚴|😴)\s*/, '');
          cls = 'plan-' + planEntry.type;
          emoji = planEntry.type === 'gym' ? '🏋️' : planEntry.type === 'cycling' ? '🚴' : '😴';
        }
        out.push({
          date: dateStr,
          dow: d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', ''),
          day: d.getDate(),
          isToday: dateStr === todayStr,
          label, cls, emoji,
          gym, cyc,
        });
      }
      return out;
    },

    // Plan PT para hoy (lo que toca: gym/cycling/rest)
    // Agrupa los bloques del día por grupo muscular (omitiendo calentamientos/transiciones)
    get previewByMuscleGroup() {
      const blocks = (this.gym?.blocks || []).filter((b) => b && b.type === 'exercise');
      const groups = {};
      const order = ['Pecho','Hombro','Espalda','Bíceps','Tríceps','Cuádriceps','Femoral · glúteo','Pantorrilla','Core','Otro'];
      const groupOf = (name) => {
        const n = (name || '').toLowerCase();
        if (/(plancha|plank|core|abdominal|abs|hollow)/.test(n)) return 'Core';
        if (/(pantorrilla|gemelo|calf|sóleo)/.test(n)) return 'Pantorrilla';
        if (/(femoral|rumano|rdl|hamstring|curl femoral|peso muerto)/.test(n)) return 'Femoral · glúteo';
        if (/(glúteo|hip thrust|puente)/.test(n)) return 'Femoral · glúteo';
        if (/(sentadilla|squat|prensa|leg press|lunge|zancada|pistol|step.?up|bulgarian)/.test(n)) return 'Cuádriceps';
        if (/(bíceps|bicep|curl(?! femoral))/.test(n)) return 'Bíceps';
        if (/(tríceps|tricep|pushdown|francés|skull|katana|press francés|extensión tríceps)/.test(n)) return 'Tríceps';
        if (/(remo|row|pull[- ]?up|jalón|dominada|face[- ]?pull|encogimiento)/.test(n)) return 'Espalda';
        if (/(press hombro|shoulder press|push press|elev(ación|ation) (lateral|frontal)|hombro|deltoides)/.test(n)) return 'Hombro';
        if (/(press|bench|pecho|chest|fly|apertura|floor press)/.test(n)) return 'Pecho';
        return 'Otro';
      };
      for (const b of blocks) {
        const g = groupOf(b.name);
        if (!groups[g]) groups[g] = [];
        groups[g].push(b);
      }
      return order.filter((g) => groups[g]).map((g) => ({ label: g, items: groups[g] }));
    },

    // Dictado por voz para el textarea manual (Web Speech API — Bluefy/Chrome)
    toggleManualMic() {
      if (this.gym.manualRecording) { this._stopManualMic(); return; }
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { alert('Dictado por voz no soportado en este navegador.'); return; }
      const rec = new SR();
      rec.lang = 'es-ES';
      rec.continuous = true;
      rec.interimResults = true;
      let finalText = this.gym.manualText || '';
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += (finalText ? ' ' : '') + t;
          else interim += t;
        }
        this.gym.manualText = (finalText + ' ' + interim).trim();
      };
      rec.onerror = () => this._stopManualMic();
      rec.onend = () => { this.gym.manualRecording = false; };
      rec.start();
      this.gym._manualRec = rec;
      this.gym.manualRecording = true;
    },
    _stopManualMic() {
      try { this.gym._manualRec?.stop(); } catch {}
      this.gym._manualRec = null;
      this.gym.manualRecording = false;
    },

    async submitManualLog() {
      const text = (this.gym.manualText || '').trim();
      if (!text) return;
      this._stopManualMic();
      this.gym.manualLoading = true;
      try {
        const r = await api.gymManualLog({ text });
        this.toast(`Registrado: ${r?.day_key || 'sesión'}`);
        this.gym.manualOpen = false;
        this.gym.manualText = '';
        this.haptic('success');
        await this._refreshCalendar();
        // Auto-recalcula plan en background (sin bloquear UI)
        this._silentRefreshPlan();
      } catch (e) {
        alert('No se pudo registrar: ' + (e?.message || e));
      } finally {
        this.gym.manualLoading = false;
      }
    },

    async _silentRefreshPlan() {
      this.gym.ptLoading = true;
      try {
        const r = await api.ptRefresh();
        if (Array.isArray(r?.plan)) this.gym.ptPlan = r.plan;
      } catch (e) { console.warn('silent plan refresh', e); }
      finally { this.gym.ptLoading = false; }
    },

    openPlanner() {
      this.gym.subview = 'planner';
    },

    async adjustTodayWorkout() {
      const text = (this.gym.adjustInstruction || '').trim();
      if (!text) return;
      this.gym.adjustLoading = true;
      try {
        const r = await api.gymAdjustToday({
          instruction: text,
          day_key: this.gym.todayDayKey,
          current_blocks: this.gym.blocks,
        });
        if (r.blocks && Array.isArray(r.blocks)) {
          this.gym.blocks = r.blocks;
          this.gym.exerciseCount = this.gym.blocks.filter((b) => b.type === 'exercise').length;
          this.gym.estimatedMin = this._estimateDuration(this.gym.blocks);
          this.gym.totalBlocks = this.gym.blocks.length;
        }
        if (r.plan_update) {
          // Refresca plan PT
          this.gym.ptPlan = r.plan_update;
        }
        this.gym.adjustInstruction = '';
        this.toast('Entreno ajustado');
        this.haptic('success');
      } catch (e) {
        alert('No se pudo ajustar: ' + (e?.message || e));
      } finally {
        this.gym.adjustLoading = false;
      }
    },

    get todayPlan() {
      const today = new Date().toISOString().slice(0, 10);
      return (this.gym?.ptPlan || []).find((p) => p.date === today) || null;
    },
    get todayPlanLabel() {
      const p = this.todayPlan;
      if (!p) return '';
      if (p.type === 'gym') return p.day_key ? `Gym · ${p.day_key}` : 'Gym';
      if (p.type === 'cycling') return 'Cycling';
      if (p.type === 'rest') return 'Descanso';
      return p.type;
    },

    // Sparklines: helpers compartidos
    _sparkPath(values, w = 100, h = 28) {
      const arr = (values || []).map((v) => Number(v) || 0);
      if (arr.length < 2) return { path: '', last: arr[arr.length - 1] || 0, max: 0, min: 0 };
      const max = Math.max(...arr);
      const min = Math.min(...arr);
      const range = max - min || 1;
      const pts = arr.map((v, i) => {
        const x = (i / (arr.length - 1)) * w;
        const y = h - ((v - min) / range) * h;
        return [x, y];
      });
      const path = pts.map(([x, y], i) => (i ? `L${x.toFixed(1)} ${y.toFixed(1)}` : `M${x.toFixed(1)} ${y.toFixed(1)}`)).join(' ');
      return { path, last: arr[arr.length - 1], max, min, avg: arr.reduce((s, v) => s + v, 0) / arr.length };
    },
    _sparkBars(values, w = 100, h = 28, gap = 2) {
      const arr = (values || []).map((v) => Number(v) || 0);
      if (!arr.length) return { bars: [], max: 0, avg: 0, last: 0 };
      const max = Math.max(...arr, 1);
      const bw = (w - gap * (arr.length - 1)) / arr.length;
      const bars = arr.map((v, i) => {
        const bh = (v / max) * h;
        return { x: i * (bw + gap), y: h - bh, w: bw, h: bh, v };
      });
      return { bars, max, avg: arr.reduce((s, v) => s + v, 0) / arr.length, last: arr[arr.length - 1] };
    },

    get weightSpark() {
      const pts = (this.days || []).filter((d) => d.weight_kg != null).map((d) => d.weight_kg);
      const r = this._sparkPath(pts);
      const first = pts[0];
      const last = pts[pts.length - 1];
      return { ...r, delta: first != null && last != null ? +(last - first).toFixed(1) : null, count: pts.length };
    },
    get kcalInSpark() {
      const last7 = (this.days || []).slice(-7).map((d) => d.kcal || 0);
      const r = this._sparkBars(last7);
      return { ...r, target: this.targets.calories };
    },
    get kcalBurnedSpark() {
      const last7 = (this.days || []).slice(-7).map((d) => d.kcal_burned || 0);
      return this._sparkBars(last7);
    },
    get weeklyGymSpark() {
      const sessions = this.gym?.sessions || [];
      const buckets = [0, 0, 0, 0]; // últimas 4 semanas
      const now = new Date(); now.setHours(0, 0, 0, 0);
      for (const s of sessions) {
        if (s.status !== 'done' && s.status !== 'partial') continue;
        const d = new Date((s.started_at || '').slice(0, 10));
        const days = Math.floor((now - d) / 86400000);
        if (days < 0 || days >= 28) continue;
        const w = 3 - Math.floor(days / 7);
        if (w >= 0 && w <= 3) buckets[w]++;
      }
      const r = this._sparkBars(buckets);
      return { ...r, last: buckets[3], total: buckets.reduce((a, b) => a + b, 0) };
    },

    get recoveryHint() {
      const m = this.stats.sleep_minutes;
      if (!m) return '';
      const h = m / 60;
      if (h < 6) return 'Hoy entreno ligero. Prioriza técnica.';
      if (h < 6.75) return 'Reduce intensidad si te ves fatigado.';
      if (h < 8.5) return 'Listo para entrenar fuerte.';
      return 'Recuperación óptima. Aprovecha para PRs.';
    },

    // BMR consumido hasta ahora (proporcional a la fracción de día lógico transcurrida)
    get estimatedBmrSoFar() {
      const w = Number(this.profile.weight_kg) || 75;
      const h = Number(this.profile.height_cm) || 175;
      const age = Number(this.profile.age) || 30;
      const bmrDay = 10*w + 6.25*h - 5*age + 5;  // kcal/día en reposo
      // Día lógico empieza a las 03:00. Calcula horas transcurridas.
      const now = new Date();
      const start = new Date(now);
      if (now.getHours() < 3) start.setDate(start.getDate() - 1);
      start.setHours(3, 0, 0, 0);
      const hours = (now - start) / 3600000;
      return Math.max(0, (bmrDay / 24) * hours);
    },

    // Superávit del día = ingerido - gasto total objetivo
    get surplusToday() {
      const w = Number(this.profile.weight_kg) || 75;
      const h = Number(this.profile.height_cm) || 175;
      const age = Number(this.profile.age) || 30;
      const surplus = (Number(this.profile.surplus_pct) || 15) / 100;
      const tdee = (10*w + 6.25*h - 5*age + 5) * 1.55;
      const targetIntake = tdee * (1 + surplus);
      // ingerido - objetivo proporcional a la hora del día
      const now = new Date();
      const start = new Date(now);
      if (now.getHours() < 3) start.setDate(start.getDate() - 1);
      start.setHours(3, 0, 0, 0);
      const hours = (now - start) / 3600000;
      const expected = (targetIntake / 24) * hours;
      return this.stats.kcal_in - expected;
    },
    get surplusHint() {
      const s = this.surplusToday;
      if (Math.abs(s) < 100) return 'En ritmo para ganar masa';
      if (s > 0) return `${Math.round(s)} kcal por delante`;
      return `Te faltan ${Math.round(-s)} kcal para el ritmo`;
    },

    // Estado Garmin para Home
    get garminStatusText() {
      if (this.profile.garmin_last_error) return '⚠ Sync error: ' + this.profile.garmin_last_error.slice(0, 60);
      if (!this.profile.garmin_last_sync_at) return 'Garmin nunca sincronizado';
      const dt = new Date(this.profile.garmin_last_sync_at);
      const min = Math.round((Date.now() - dt.getTime()) / 60000);
      if (min < 1) return 'Garmin · ahora mismo';
      if (min < 60) return `Garmin · hace ${min} min`;
      const h = Math.round(min / 60);
      if (h < 24) return `Garmin · hace ${h}h`;
      return `Garmin · ${dt.toLocaleString('es-ES', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
    },

    // Mantenido por compatibilidad con peso
    get netBalance() { return this.stats.kcal_in - this.stats.kcal_burned - this.targets.calories; },
    get netBalanceHint() {
      const n = this.netBalance;
      if (Math.abs(n) < 100) return 'En objetivo';
      if (n > 0) return `${Math.round(n)} kcal por encima`;
      return `Faltan ${Math.round(-n)} kcal`;
    },

    // Última lectura peso (fecha + hora encima del input)
    get lastWeightMeta() {
      const withW = this.days.filter((d) => d.weight_kg != null);
      if (!withW.length) return '';
      const last = withW[withW.length - 1];
      // body_log tiene timestamp completo, pero days solo trae fecha. Mostramos fecha.
      const dateStr = new Date(last.date).toLocaleDateString('es-ES', {
        weekday: 'short', day: 'numeric', month: 'short',
      });
      return `Último: ${last.weight_kg}kg · ${dateStr}`;
    },


    openMealDetail(m) { this.mealDetail = m; },
    get mealDetailIngredients() {
      try {
        const raw = typeof this.mealDetail?.raw === 'string' ? JSON.parse(this.mealDetail.raw) : this.mealDetail?.raw;
        return raw?.ingredients || [];
      } catch { return []; }
    },

    // --- Cámara live in-place ---
    async openCamera() {
      this.cam.error = '';
      if (!navigator.mediaDevices?.getUserMedia) {
        // Fallback al input file nativo (algún Android viejo)
        this.cam.error = 'Cámara no disponible. Usa galería.';
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        this.cam._stream = stream;
        this.cam.state = 'streaming';
        await this.$nextTick();
        const v = this.$refs.video;
        if (v) {
          v.srcObject = stream;
          v.play().catch(() => {});
        }
      } catch (e) {
        this.cam.error = 'Permiso de cámara denegado o no soportado: ' + (e.message || e.name);
        this.cam.state = 'idle';
      }
    },

    capturePhoto() {
      const v = this.$refs.video;
      if (!v) return;
      const w = v.videoWidth || 1280;
      const h = v.videoHeight || 720;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, w, h);
      this.cam.preview = c.toDataURL('image/jpeg', 0.85);
      this._stopStream();
      this.cam.state = 'preview';
      this.haptic('light');
    },

    _stopStream() {
      if (this.cam._stream) {
        this.cam._stream.getTracks().forEach((t) => t.stop());
        this.cam._stream = null;
      }
    },

    resetCamera() {
      this._stopStream();
      this.cam.state = 'idle';
      this.cam.preview = null;
      this.cam.result = null;
      this.cam.error = '';
    },

    // Fallback galería (input file)
    async onPhoto(ev) {
      const file = ev.target.files?.[0];
      if (!file) return;
      this.cam.error = '';
      this.cam.result = null;
      this.cam.preview = await this._fileToDataUrl(file);
      this.cam.state = 'preview';
      ev.target.value = '';
    },

    async analyze() {
      const hasImage = !!this.cam.preview;
      const hasText = !!this.textInput.trim();
      if (!hasImage && !hasText) return;
      const prevState = this.cam.state;
      this.cam.state = 'analyzing';
      this.cam.analyzing = true;
      this.cam.error = '';
      this.cam.result = null;
      try {
        const out = await api.analyzeMeal({
          image: hasImage ? this.cam.preview : null,
          text: hasText ? this.textInput.trim() : null,
        });
        if (out.error) throw new Error(out.error);
        this.cam.result = out;
        this.cam.state = 'result';
        this.haptic('light');
      } catch (e) {
        this.cam.error = e.message;
        this.cam.state = prevState === 'analyzing' ? (hasImage ? 'preview' : 'idle') : prevState;
      } finally {
        this.cam.analyzing = false;
      }
    },
    _fileToDataUrl(file) {
      return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
      });
    },

    // Flujo nuevo: instant capture. Guarda al instante (status='pending'),
    // backend procesa LLM en background, frontend hace polling para refrescar.
    async captureMeal() {
      const hasImage = !!this.cam.preview;
      const hasText = !!this.textInput.trim();
      if (!hasImage && !hasText) return;
      this.cam.saving = true;
      this.cam.error = '';
      try {
        const pending = await api.captureMeal({
          image: hasImage ? this.cam.preview : null,
          text: hasText ? this.textInput.trim() : null,
        });
        // Añade fila optimista al inicio de la lista
        this.todayMeals = [pending, ...this.todayMeals];
        this.haptic('success');
        this.toast('Guardada · procesando en segundo plano');
        // Reset para grabar la siguiente sin esperar
        this._resetCaptureUI();
        this._startMealPolling();
        this._showRecent();
      } catch (e) {
        this.cam.error = e.message;
      } finally {
        this.cam.saving = false;
      }
    },

    // Muestra el resumen de últimos registros y lo oculta a los 2 minutos.
    _showRecent() {
      this.recent.visible = true;
      if (this.recent._timer) clearTimeout(this.recent._timer);
      this.recent._timer = setTimeout(() => { this.recent.visible = false; }, 120000);
    },

    _resetCaptureUI() {
      this._stopStream();
      // Para el micro siempre al guardar
      if (this.audio.recording) this.stopMic();
      this.cam.preview = null;
      this.cam.result = null;
      this.cam.error = '';
      this.cam.analyzing = false;
      this.cam.state = 'idle';
      this.textInput = '';
      this.audio._finalBase = '';
    },

    // Polling mientras haya comidas pendientes (status=pending)
    _startMealPolling() {
      if (this._mealPollHandle) return;
      this._mealPollHandle = setInterval(async () => {
        const pending = (this.todayMeals || []).some((m) => m.status === 'pending');
        if (!pending) { this._stopMealPolling(); return; }
        await this.loadToday();
      }, 4000);
    },
    _stopMealPolling() {
      if (this._mealPollHandle) { clearInterval(this._mealPollHandle); this._mealPollHandle = null; }
    },

    // ── Coach nutricional (vista full-screen, no persistente) ──
    openCoach() {
      this.view = 'coach';
      this.coach.view = 'shoot';
      this.coach.error = '';
      // Si ya hay un resultado, lo dejamos visible hasta que el usuario pulse "Nueva consulta"
      if (this.coach.recommendation) return;
      // Arranca cámara en segundo plano
      this._startCoachStream();
    },
    closeCoach() {
      this._stopCoachStream();
      this.view = 'home';
    },
    resetCoach() {
      this._stopCoachStream();
      this.coach.photos = [];
      this.coach.contextText = '';
      this.coach.recommendation = '';
      this.coach.recommendationHtml = '';
      this.coach.error = '';
      this.coach.view = 'shoot';
    },
    async _startCoachStream() {
      this.coach.error = '';
      if (!navigator.mediaDevices?.getUserMedia) {
        this.coach.streamOk = false;
        this.coach.error = 'Cámara no disponible. Usa el botón de galería.';
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        this.coach._stream = stream;
        this.coach.streamOk = true;
        await this.$nextTick();
        const v = this.$refs.coachVideo;
        if (v) {
          v.srcObject = stream;
          v.play().catch(() => {});
        }
      } catch (e) {
        this.coach.streamOk = false;
        this.coach.error = 'Permiso de cámara denegado. Puedes subir desde galería.';
      }
    },
    _stopCoachStream() {
      if (this.coach._stream) {
        this.coach._stream.getTracks().forEach((t) => t.stop());
        this.coach._stream = null;
      }
      this.coach.streamOk = false;
    },
    captureCoachPhoto() {
      const v = this.$refs.coachVideo;
      if (!v || !this.coach.streamOk) return;
      if (this.coach.photos.length >= 5) return;
      const w = v.videoWidth || 1280;
      const h = v.videoHeight || 720;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(v, 0, 0, w, h);
      this.coach.photos.push(c.toDataURL('image/jpeg', 0.85));
      this.haptic('light');
    },
    async onCoachPhoto(ev) {
      const file = ev.target.files?.[0];
      if (!file) return;
      ev.target.value = '';
      if (this.coach.photos.length >= 5) return;
      const dataUrl = await this._fileToDataUrl(file);
      this.coach.photos.push(dataUrl);
    },
    // Versión inline del coach (vive dentro de la pestaña "Coach" de Nutrición).
    // Reusa cam.preview + textInput del formulario compartido y muestra el resultado
    // en una card debajo del botón. Si no hay foto, manda solo el texto.
    async askNutritionCoachInline() {
      const hasPhoto = !!this.cam.preview;
      const hasText = !!(this.textInput || '').trim();
      if (!hasPhoto && !hasText) return;
      this.coachInline.loading = true;
      this.coachInline.error = '';
      this.coachInline.result = '';
      this.coachInline.html = '';
      try {
        const r = await api.coachSuggest({
          images: hasPhoto ? [this.cam.preview] : [],
          context_text: this.textInput || null,
        });
        this.coachInline.result = r.recommendation || '';
        this.coachInline.html = this._mdToHtml(this.coachInline.result);
        this.haptic('success');
      } catch (e) {
        this.coachInline.error = e.message;
      } finally {
        this.coachInline.loading = false;
      }
    },
    resetCoachInline() {
      this.coachInline.result = '';
      this.coachInline.html = '';
      this.coachInline.error = '';
      this._resetCaptureUI();
    },
    async askNutritionCoach() {
      if (!this.coach.photos.length) return;
      this._stopCoachStream();
      this.coach.loading = true;
      this.coach.error = '';
      this.coach.recommendation = '';
      this.coach.recommendationHtml = '';
      try {
        const r = await api.coachSuggest({
          images: this.coach.photos,
          context_text: this.coach.contextText || null,
        });
        this.coach.recommendation = r.recommendation || '';
        this.coach.recommendationHtml = this._mdToHtml(this.coach.recommendation);
        this.coach.view = 'result';
        this.haptic('success');
      } catch (e) {
        this.coach.error = e.message;
      } finally {
        this.coach.loading = false;
      }
    },
    get coachContextSummary() {
      const kcalIn = Math.round(this.stats?.kcal_in || 0);
      const kcalOut = Math.round(this.stats?.kcal_burned || 0);
      const target = this.targets?.calories || 0;
      const margin = Math.max(0, target - kcalIn + kcalOut);
      const parts = [];
      if (target) parts.push(`${kcalIn}/${target} kcal`);
      if (kcalOut) parts.push(`${kcalOut} gastadas`);
      if (target) parts.push(`margen ~${margin}`);
      return parts.join(' · ') || 'Hoy sin datos todavía';
    },
    _mdToHtml(s) {
      if (!s) return '';
      // Escape HTML básico
      const esc = String(s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      // Bold y bullets simples
      return esc
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/^\s*[-•]\s+(.*)$/gm, '<li>$1</li>')
        .replace(/(<li>.*<\/li>\n?)+/g, (m) => '<ul>' + m + '</ul>')
        .replace(/\n\n/g, '</p><p>')
        .replace(/^(?!<)/, '<p>').replace(/$(?!>)/, '</p>');
    },

    async retryMeal(id) {
      try {
        await api.retryMeal(id);
        this.toast('Reprocesando…');
        // Marca como pending localmente
        const m = (this.todayMeals || []).find((x) => x.id === id);
        if (m) { m.status = 'pending'; m.description = '⏳ Procesando…'; }
        this._startMealPolling();
      } catch (e) { alert('No se pudo reintentar: ' + e.message); }
    },

    // (Legacy) — mantenido en código por si recuperamos paso de calcular en el futuro.
    async confirmMeal() { /* deprecated; sustituido por captureMeal */ },
    discardMeal() { this._resetCaptureUI(); },

    // Para el histórico expandible
    ingredientsOf(m) {
      try {
        const raw = typeof m.raw === 'string' ? JSON.parse(m.raw) : m.raw;
        return raw?.ingredients || [];
      } catch { return []; }
    },
    notesOf(m) {
      try {
        const raw = typeof m.raw === 'string' ? JSON.parse(m.raw) : m.raw;
        return raw?.notes || '';
      } catch { return ''; }
    },

    async deleteMeal(id) { await api.deleteMeal(id); await this.loadToday(); },

    // ── Refinamiento inline de una comida ──
    // Abre el formulario debajo de la comida con un textarea + mic + datetime.
    openMealEdit(m) {
      // Si ya hay otro abierto, ciérralo primero (limpia mic)
      if (this.mealEdit?.id && this.mealEdit.id !== m.id) this.closeMealEdit();
      // datetime-local quiere formato YYYY-MM-DDTHH:MM (sin segs ni TZ)
      const d = new Date(m.eaten_at);
      const pad = (n) => String(n).padStart(2, '0');
      const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      this.mealEdit = {
        id: m.id,
        text: '',
        eaten_at: local,
        original_eaten_at: local,
        saving: false,
        recording: false,
        error: '',
      };
    },
    closeMealEdit() {
      this._stopMealEditMic();
      this.mealEdit = null;
    },
    async submitMealEdit() {
      const e = this.mealEdit;
      if (!e?.id) return;
      this._stopMealEditMic();
      const text = (e.text || '').trim();
      const changedTime = e.eaten_at && e.eaten_at !== e.original_eaten_at;
      if (!text && !changedTime) { this.closeMealEdit(); return; }
      e.saving = true; e.error = '';
      try {
        // datetime-local "YYYY-MM-DDTHH:MM" → SQLite "YYYY-MM-DD HH:MM:00" (local clock,
        // que es como el LLM y el resto del código interpretan eaten_at en este proyecto)
        const eaten_at = changedTime ? e.eaten_at.replace('T', ' ') + ':00' : undefined;
        await api.refineMeal(e.id, { text: text || undefined, eaten_at });
        // Marca la fila como pending localmente; el polling refrescará los macros
        const m = (this.todayMeals || []).find((x) => x.id === e.id);
        if (m && text) { m.status = 'pending'; m.description = '⏳ Reanalizando…'; }
        this.toast(text ? 'Reanalizando comida…' : 'Hora actualizada');
        this.closeMealEdit();
        if (text) this._startMealPolling();
        else await this.loadToday();
      } catch (err) {
        e.error = err.message;
      } finally {
        if (this.mealEdit) this.mealEdit.saving = false;
      }
    },
    // Dictado de voz dirigido al textarea de edición de comida (independiente del de capture)
    toggleMealEditMic() {
      if (!this.mealEdit) return;
      if (this.mealEdit.recording) { this._stopMealEditMic(); return; }
      this._startMealEditMic();
    },
    _startMealEditMic() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR || !this.mealEdit) return;
      const r = new SR();
      r.lang = 'es-ES';
      r.interimResults = true;
      r.continuous = true;
      r.maxAlternatives = 1;
      let base = this.mealEdit.text || '';
      r.onresult = (e) => {
        let interim = '', finalChunk = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalChunk += t + ' '; else interim += t;
        }
        if (finalChunk) base = (base + ' ' + finalChunk).trim();
        if (this.mealEdit) this.mealEdit.text = (base + ' ' + interim).trim();
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        if (this.mealEdit) this.mealEdit.error = 'Audio: ' + (e.error || 'error');
      };
      r.onend = () => {
        // Auto-reinicio si el usuario no lo detuvo
        if (this.mealEdit?.recording && this.mealEditMicHandle === r) {
          try { r.start(); } catch {}
        }
      };
      try { r.start(); } catch (e) { this.mealEdit.error = e.message; return; }
      this.mealEditMicHandle = r;
      this.mealEdit.recording = true;
    },
    _stopMealEditMic() {
      const r = this.mealEditMicHandle;
      if (r) {
        try { r.onresult = null; r.onend = null; r.onerror = null; } catch {}
        try { r.abort(); } catch {}
        try { r.stop(); } catch {}
      }
      this.mealEditMicHandle = null;
      if (this.mealEdit) this.mealEdit.recording = false;
    },

    async saveBurn() {
      try {
        const today = new Date().toISOString().slice(0, 10);
        await api.upsertDaily({ date: today, calories_burned: this.manualBurn });
        this.manualBurn = null;
        await this.loadToday();
      } catch (e) { alert(e.message); }
    },

    // --- Peso ---
    // Parser tolerante: acepta "75,8" (es-ES) o "75.8". Devuelve number o null.
    parseDecimal(v) {
      if (v == null) return null;
      const s = String(v).trim().replace(',', '.');
      if (!s) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    },
    async saveWeight() {
      const w = this.parseDecimal(this.weightInput);
      if (!w || w <= 0) { this.toast?.('Peso inválido'); return; }
      try {
        await api.addBody({ weight_kg: w });
        this.weightInput = '';
        await Promise.all([this.loadStats(), this.loadProfile(), this.loadWeightHistory()]);
      } catch (e) { alert(e.message); }
    },
    async loadWeightHistory() {
      try {
        const rows = await api.listBody();
        this.weightHistory = (rows || []).filter((r) => r.weight_kg != null);
      } catch (e) { /* silencioso */ }
    },
    toggleWeightHistory() {
      this.weightHistoryOpen = !this.weightHistoryOpen;
      if (this.weightHistoryOpen && !this.weightHistory.length) this.loadWeightHistory();
    },
    startEditWeight(row) {
      this.weightEditing = {
        id: row.id,
        weight_kg: row.weight_kg,
        measured_at: row.measured_at ? row.measured_at.slice(0, 16).replace(' ', 'T') : '',
      };
    },
    cancelEditWeight() { this.weightEditing = null; },
    async saveEditWeight() {
      const e = this.weightEditing;
      if (!e || !e.id) return;
      const w = this.parseDecimal(e.weight_kg);
      if (!w || w <= 0) { alert('Peso inválido'); return; }
      try {
        const patch = { weight_kg: w };
        if (e.measured_at) patch.measured_at = e.measured_at.replace('T', ' ') + ':00';
        await api.editBody(e.id, patch);
        this.weightEditing = null;
        await Promise.all([this.loadStats(), this.loadProfile(), this.loadWeightHistory()]);
      } catch (err) { alert(err.message); }
    },
    async deleteWeightRow(row) {
      if (!confirm(`¿Eliminar registro de ${row.weight_kg}kg del ${new Date(row.measured_at).toLocaleDateString('es-ES')}?`)) return;
      try {
        await api.deleteBody(row.id);
        await Promise.all([this.loadStats(), this.loadProfile(), this.loadWeightHistory()]);
      } catch (err) { alert(err.message); }
    },
    get lastWeight() {
      const withW = this.days.filter((d) => d.weight_kg != null);
      if (!withW.length) return '–';
      const last = withW[withW.length - 1];
      return `${last.weight_kg}kg · ${new Date(last.date).toLocaleDateString('es-ES')}`;
    },
    get weightDelta() {
      const withW = this.days.filter((d) => d.weight_kg != null);
      if (withW.length < 2) return null;
      return withW[withW.length - 1].weight_kg - withW[0].weight_kg;
    },
    get chartSvg() {
      const W = 320, H = 140, PAD = 20;
      const points = this.days.map((d, i) => ({ i, weight: d.weight_kg })).filter((p) => p.weight != null);
      if (!points.length) return `<div class="muted small" style="text-align:center;padding:30px">Sin lecturas aún</div>`;
      const min = Math.min(...points.map((p) => p.weight)) - 0.5;
      const max = Math.max(...points.map((p) => p.weight)) + 0.5;
      const N = this.days.length || 30;
      const xFor = (i) => PAD + (i / Math.max(1, N - 1)) * (W - 2 * PAD);
      const yFor = (w) => H - PAD - ((w - min) / Math.max(0.1, max - min)) * (H - 2 * PAD);
      const linePath = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xFor(p.i).toFixed(1)},${yFor(p.weight).toFixed(1)}`).join(' ');
      // Path cerrado para gradiente bajo la línea
      const firstX = xFor(points[0].i).toFixed(1);
      const lastX = xFor(points[points.length - 1].i).toFixed(1);
      const baseY = (H - PAD).toFixed(1);
      const fillPath = `M${firstX},${baseY} ` + points.map((p) => `L${xFor(p.i).toFixed(1)},${yFor(p.weight).toFixed(1)}`).join(' ') + ` L${lastX},${baseY} Z`;
      const dots = points.map((p) => `<circle cx="${xFor(p.i).toFixed(1)}" cy="${yFor(p.weight).toFixed(1)}" r="3" fill="#ff7a45" stroke="#0b0d10" stroke-width="1.5"/>`).join('');
      const lblMin = `<text x="${PAD}" y="${H - 4}" fill="#8a93a0" font-size="10">${min.toFixed(1)}</text>`;
      const lblMax = `<text x="${PAD}" y="${PAD - 4}" fill="#8a93a0" font-size="10">${max.toFixed(1)}</text>`;
      return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:140px;display:block">
        <defs>
          <linearGradient id="weightGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#ff7a45" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#ff7a45" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <path d="${fillPath}" fill="url(#weightGrad)" stroke="none"/>
        <path d="${linePath}" stroke="#ff7a45" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        ${dots}${lblMin}${lblMax}
      </svg>`;
    },
    // Superávit por día (kcal_in - kcal_burned). Si no hay gasto: usar target.
    // hasMain: solo contamos el día si tiene registradas comida + cena (si no, sería engañoso)
    get daySurplusList() {
      return this.days.map((d) => {
        const ref = d.kcal_burned > 0 ? d.kcal_burned : d.kcal_target;
        const surplus = (d.kcal_in || 0) - ref;
        const real = d.kcal_burned > 0;
        const hasMain = d.has_main_meals !== false && (d.has_main_meals === true || (d.lunch_count > 0 && d.dinner_count > 0));
        return { date: d.date, surplus, real, kcal_in: d.kcal_in, ref, hasMain };
      });
    },
    get surplusAvg7d() {
      const real = this.daySurplusList.filter((d) => d.real && d.hasMain && d.kcal_in > 0).slice(-7);
      if (!real.length) return null;
      return real.reduce((a, d) => a + d.surplus, 0) / real.length;
    },
    get surplusChartSvg() {
      const W = 320, H = 120, PAD = 16;
      const days = this.daySurplusList;
      if (!days.length) return '';
      const max = Math.max(800, ...days.map((d) => Math.abs(d.surplus)));
      const xFor = (i) => PAD + (i / Math.max(1, days.length - 1)) * (W - 2 * PAD);
      const yMid = H / 2;
      const yScale = (H / 2 - PAD) / max;
      const barW = Math.max(2, ((W - 2 * PAD) / days.length) * 0.7);
      const bars = days.map((d, i) => {
        // Sin comida registrada o sin las dos principales (comida+cena) → barra neutra (día incompleto, no engañar)
        if (!d.kcal_in || !d.hasMain) {
          return `<rect x="${(xFor(i) - barW / 2).toFixed(1)}" y="${yMid - 1}" width="${barW.toFixed(1)}" height="2" fill="#2a313b"/>`;
        }
        const h = Math.abs(d.surplus * yScale);
        const y = d.surplus >= 0 ? yMid - h : yMid;
        const color = d.surplus >= 0 ? (d.real ? '#4dd0a8' : 'rgba(77,208,168,0.4)') : (d.real ? '#ff5e5e' : 'rgba(255,94,94,0.4)');
        return `<rect x="${(xFor(i) - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" fill="${color}" rx="1"/>`;
      }).join('');
      const zero = `<line x1="${PAD}" y1="${yMid}" x2="${W - PAD}" y2="${yMid}" stroke="#232a33" stroke-width="1"/>`;
      return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:120px">${zero}${bars}</svg>`;
    },

    get trafficStripHtml() {
      return this.days.map((d) => {
        const cls = d.rating || 'gray';
        const incomplete = d.kcal_in > 0 && d.has_main_meals === false;
        const suffix = incomplete ? '\n(incompleto: falta comida o cena)' : '';
        const tip = `${new Date(d.date).toLocaleDateString('es-ES')}\n${d.kcal_in} kcal / ${d.kcal_target}\nP: ${d.protein_g}g${suffix}`;
        return `<span class="day ${cls}" title="${tip}"></span>`;
      }).join('');
    },

    async saveProfile() {
      try {
        const payload = { ...this.profile, gym_equipment: JSON.stringify(this.gymEquip) };
        await api.saveProfile(payload);
        await this.loadProfile();
        this.computeTargets();
        this.toast('Guardado');
      } catch (e) { alert(e.message); }
    },
    async saveGarmin() {
      try { await api.saveGarminCreds(this.garmin.email, this.garmin.password); this.garmin.password = ''; this.toast('Garmin guardado'); }
      catch (e) { alert(e.message); }
    },
    async syncGarmin() {
      this.syncing = true;
      this.haptic('light');
      try {
        await api.syncGarmin();
        await Promise.all([this.loadProfile(), this.loadToday()]);
        this.haptic('success');
        this.toast('Sincronizado');
      } catch (e) {
        await this.loadProfile();
        this.haptic('error');
        this.toast('⚠ ' + (e.message?.slice(0, 60) || 'Error sync'));
      } finally { this.syncing = false; }
    },

    // ============= GYM =============
    async loadGym() {
      try {
        // Carga el catálogo siempre (por si necesita reseleccionar programa)
        this.loadGymPrograms().catch(() => {});

        const [r, weights, plan] = await Promise.all([
          api.gymActive().catch((e) => { console.warn('active', e); return { active: null, sessions: [] }; }),
          api.gymLastWeights().catch(() => ({})),
          api.ptPlan(7).catch(() => ({ plan: [] })),
        ]);
        this.gym.active = r.active;
        this.gym.sessions = r.sessions || [];
        this.gym.lastWeights = weights || {};
        this.gym.ptPlan = plan.plan || [];

        // Detectar sesión activa abierta (status='active' con started_at de HOY)
        const todayStr = new Date().toISOString().slice(0, 10);
        const open = (r.sessions || []).find((s) =>
          s.status === 'active' && (s.started_at || '').slice(0, 10) === todayStr,
        );
        this.gym.activeSession = open || null;

        if (!r.active) {
          this.gym.subview = 'onboarding';
          return;
        }
        // Hay programa activo: intenta cargar el JSON
        try {
          await this._loadGymProgramJson(r.active.program_key);
        } catch (e) {
          console.warn('program json failed:', e);
          this.toast('Programa no cargó. Reintenta.');
        }
        // Aunque el JSON falle, mostrar el calendario (mejor que vista en blanco)
        this._refreshCalendar();
        this.loadMuscleState().catch(() => {});
        if (this.gym.programJson) this._computeNext();
        this.gym.subview = 'calendar';
      } catch (e) {
        console.error('loadGym crashed', e);
        this.toast('Error gym: ' + (e?.message || e));
        // Si todo falla, al menos no quedar bloqueado
        if (!this.gym.subview || this.gym.subview === 'onboarding') {
          await this.loadGymPrograms();
        }
      }
    },

    async loadGymPrograms() {
      try {
        const r = await api.gymPrograms();
        this.gym.programs = r.programs || [];
      } catch (e) { console.warn(e); }
    },

    async _loadGymProgramJson(key) {
      try {
        const res = await fetch(`/data/programs/${key}.json`);
        if (!res.ok) throw new Error('no se pudo cargar el programa');
        this.gym.programJson = await res.json();
        this.gym.programName = this.gym.programJson.name;
      } catch (e) {
        this.toast('Error programa: ' + e.message);
      }
    },

    async selectProgram(prog) {
      try {
        // Cargar el JSON completo para guardar snapshot v1 server-side
        const res = await fetch(`/data/programs/${prog.key}.json`);
        const programJson = res.ok ? await res.json() : null;
        await api.gymSelect({
          program_key: prog.key,
          program_json: programJson,
          equipment_text: this._equipmentSummary(),
        });
        this.haptic('success');
        this.toast('Programa activado');
        await this.loadGym();
      } catch (e) { alert(e.message); }
    },

    _equipmentSummary() {
      const map = {
        dumbbells: 'mancuernas', barbells: 'barra olímpica',
        squat_rack: 'jaula sentadilla', adjustable_bench: 'banco regulable',
        leg_machines: 'máquinas pierna', cables: 'poleas',
        cardio: 'cardio', functional: 'sala funcional',
        pullup_bar: 'barra dominadas',
      };
      const yes = Object.entries(this.gymEquip || {}).filter(([_, v]) => v).map(([k]) => map[k] || k);
      return yes.length ? yes.join(', ') : null;
    },

    // ============ Personal Trainer ============
    async refreshPtPlan() {
      this.gym.ptLoading = true;
      try {
        const r = await api.ptRefresh();
        this.gym.ptPlan = r.plan || [];
        this._refreshCalendar();
        this.haptic('success');
        this.toast('Plan ajustado a tu histórico');
      } catch (e) {
        alert('No se pudo ajustar: ' + (e.message || e));
      } finally {
        this.gym.ptLoading = false;
      }
    },

    dayTypeLabel(type, key) {
      const dayNames = {
        push: 'Empuje · pecho/hombro/tríceps',
        pull: 'Tirón · espalda/bíceps',
        back: 'Espalda · bíceps',
        legs: 'Pierna',
        fullbody: 'Full body',
        'upper-heavy': 'Upper Heavy',
      };
      if (type === 'gym') return '🏋️ ' + (dayNames[key] || key || 'Gym');
      if (type === 'cycling') return '🚴 Bici';
      if (type === 'rest') return '😴 Descanso';
      return type;
    },

    async openSessionSummary(sessionId, origin = 'calendar') {
      if (!sessionId) return;
      try {
        const data = await api.gymSessionDetail(sessionId);
        this.gym.summary = { ...data, origin };
        this.gym.subview = 'summary';
      } catch (e) {
        alert('No se pudo cargar el resumen: ' + (e?.message || e));
      }
    },

    async deleteSessionFromSummary() {
      const date = this.gym.summary?.session?.started_at?.slice(0, 10);
      if (!date) return;
      if (!confirm(`¿Borrar todos los entrenos del ${date}?\n\nLa IA dejará de tenerlos en cuenta.`)) return;
      try {
        const r = await api.gymDeleteSessionsByDate(date);
        this.toast(`Borrados ${r?.deleted ?? 0} entrenos`);
        const origin = this.gym.summary?.origin || 'calendar';
        this.gym.summary = null;
        this.gym.selectedDay = null;
        this.gym.subview = origin;
        await this._refreshCalendar();
      } catch (e) {
        alert('No se pudo borrar: ' + (e?.message || e));
      }
    },

    closeSessionSummary() {
      const origin = this.gym.summary?.origin || 'calendar';
      this.gym.summary = null;
      this._stopEditMic();
      this.gym.editOpen = false;
      this.gym.editText = '';
      this.gym.editError = '';
      this.gym.editSummary = '';
      // Si lo abrió desde el calendario del menú Sport, volver allí (no a gym list)
      if (origin === 'calendar') {
        this.sportSub = 'menu';
      } else {
        this.gym.subview = origin;
      }
    },

    // ── Editor de sesión grabada ──
    toggleSessionEdit() {
      this.gym.editOpen = !this.gym.editOpen;
      if (!this.gym.editOpen) this._stopEditMic();
    },
    toggleEditMic() {
      if (this.gym.editRecording) { this._stopEditMic(); return; }
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { alert('Dictado por voz no soportado en este navegador.'); return; }
      const rec = new SR();
      rec.lang = 'es-ES';
      rec.continuous = true;
      rec.interimResults = true;
      let finalText = this.gym.editText || '';
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += (finalText ? ' ' : '') + t;
          else interim += t;
        }
        this.gym.editText = (finalText + ' ' + interim).trim();
      };
      rec.onerror = () => this._stopEditMic();
      rec.onend = () => { this.gym.editRecording = false; };
      rec.start();
      this.gym._editRec = rec;
      this.gym.editRecording = true;
    },
    _stopEditMic() {
      try { this.gym._editRec?.stop(); } catch {}
      this.gym._editRec = null;
      this.gym.editRecording = false;
    },
    async applySessionEdit() {
      const text = (this.gym.editText || '').trim();
      const sessionId = this.gym.summary?.session?.id;
      if (!text || !sessionId) return;
      this._stopEditMic();
      this.gym.editLoading = true;
      this.gym.editError = '';
      this.gym.editSummary = '';
      try {
        const r = await api.gymSessionEdit(sessionId, text);
        if (r?.error) {
          this.gym.editError = r.error;
        } else {
          this.gym.editSummary = r?.summary || 'Cambios aplicados';
          this.gym.editText = '';
          // Recargar resumen para ver los cambios
          const data = await api.gymSessionDetail(sessionId);
          const origin = this.gym.summary?.origin || 'calendar';
          this.gym.summary = { ...data, origin };
          this.haptic('success');
        }
      } catch (e) {
        this.gym.editError = e?.message || 'Error aplicando cambios';
      } finally {
        this.gym.editLoading = false;
      }
    },

    formatDuration(sec) {
      if (!sec || sec < 0) return '—';
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      if (m < 60) return `${m}m ${String(s).padStart(2, '0')}s`;
      const h = Math.floor(m / 60);
      return `${h}h ${String(m % 60).padStart(2, '0')}m`;
    },

    summarySetsByExercise() {
      // Agrupa por exercise_key (fallback nombre) en orden de aparición y numera E1, E2, etc.
      const sets = (this.gym.summary?.sets || []).slice().sort((a, b) => {
        const at = a.completed_at || '';
        const bt = b.completed_at || '';
        if (at !== bt) return at < bt ? -1 : 1;
        return (a.set_index ?? 0) - (b.set_index ?? 0);
      });
      const seen = new Map();
      const groups = [];
      for (const s of sets) {
        const key = s.exercise_key || s.exercise_name || 'sin nombre';
        if (!seen.has(key)) {
          seen.set(key, groups.length);
          groups.push({
            index: groups.length + 1,
            label: 'E' + (groups.length + 1),
            name: s.exercise_name || key,
            key,
            sets: [],
          });
        }
        const g = groups[seen.get(key)];
        g.sets.push({
          ...s,
          _label: 'E' + g.index + '.' + (g.sets.length + 1),
          _posInExercise: g.sets.length + 1,
        });
      }
      return groups;
    },

    async deleteSession() {
      const date = this.gym.selectedDay?.date;
      if (!date) return;
      if (!confirm(`¿Borrar todos los entrenos del ${date}?\n\nLa IA dejará de tenerlos en cuenta.`)) return;
      try {
        const r = await api.gymDeleteSessionsByDate(date);
        this.toast(`Borrados ${r?.deleted ?? 0} entrenos`);
        this.gym.selectedDay = null;
        await this._refreshCalendar();
      } catch (e) {
        alert('No se pudo borrar: ' + (e?.message || e));
      }
    },

    selectDay(cell) {
      if (!cell || cell.cls === 'empty' || !cell.k.includes('-')) {
        this.gym.selectedDay = null;
        return;
      }
      const todayStr = new Date().toISOString().slice(0, 10);
      const isPast = cell.k < todayStr;
      const isToday = cell.k === todayStr;
      const planEntry = this.gym.ptPlan.find((p) => p.date === cell.k);
      const daySessions = (this.gym.sessions || []).filter((s) => s.d === cell.k);
      this.gym.selectedDay = {
        date: cell.k,
        isPast, isToday, isFuture: !isPast && !isToday,
        plan: planEntry || null,
        // Backward-compat: primer entry como `session` para fragmentos antiguos
        session: daySessions[0] || null,
        sessions: daySessions,
      };
    },

    // Helpers para renderizar entradas mixtas gym + bici del día seleccionado
    daySessionTitle(s) {
      if (!s) return '';
      if (s.kind === 'cycling') return s._cyc?.name || 'Ruta en bici';
      return this.dayTypeLabel('gym', s.day_key).replace(/^🏋️\s*/, '');
    },
    daySessionMeta(s) {
      if (!s) return '';
      const parts = [];
      if (s.kind === 'cycling') {
        const c = s._cyc || {};
        if (c.started_at) {
          parts.push(new Date(c.started_at + 'Z').toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }));
        }
        if (c.distance_km != null) parts.push(this.formatKm(c.distance_km) + ' km');
        if (c.duration_sec) parts.push(this.formatSec(c.duration_sec));
        if (c.avg_speed_kmh) parts.push((Number(c.avg_speed_kmh).toFixed?.(1) || c.avg_speed_kmh) + ' km/h');
        if (c.avg_hr) parts.push('♥ ' + c.avg_hr);
        if (c.status === 'active') parts.push('en curso');
      } else {
        // gym
        if (s.started_at) {
          parts.push(new Date(s.started_at + 'Z').toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }));
        }
        if (s.exercises_count != null) parts.push(s.exercises_count + ' ejercicios');
        if (s.sets_count != null) parts.push(s.sets_count + ' series');
        if (s.started_at && s.ended_at) {
          const dur = Math.max(0, Math.round((new Date(s.ended_at + 'Z') - new Date(s.started_at + 'Z')) / 1000));
          parts.push(this.formatDuration(dur));
        }
        parts.push(s.status === 'done' ? 'completado' : (s.status || 'activo'));
      }
      return parts.join(' · ');
    },
    openDaySession(s) {
      if (!s || !s.id) return;
      if (s.kind === 'cycling') {
        this.sportSub = 'cycling';
        this.loadCycling?.();
        this.openCyclingDetail(s.id, 'calendar');
      } else {
        this.sportSub = 'gym';
        this.openSessionSummary(s.id, 'calendar');
      }
    },
    async deleteDaySession(s) {
      if (!s || !s.id) return;
      const label = s.kind === 'cycling'
        ? `la ruta de bici (${this.daySessionMeta(s) || s.d})`
        : `el entreno de gym (${this.daySessionMeta(s) || s.d})`;
      if (!confirm(`¿Borrar ${label}?`)) return;
      try {
        if (s.kind === 'cycling') {
          await cyclingApi.deleteSession(s.id);
          this.cyc.sessions = (this.cyc.sessions || []).filter((x) => x.id !== s.id);
        } else {
          await api.gymDeleteSession(s.id);
        }
        this.toast('Borrado');
        this.haptic('medium');
        await this._refreshCalendar();
        // Refrescar el panel del día con la nueva lista
        if (this.gym.selectedDay) {
          const next = (this.gym.sessions || []).filter((x) => x.d === this.gym.selectedDay.date);
          this.gym.selectedDay = { ...this.gym.selectedDay, sessions: next, session: next[0] || null };
          if (next.length === 0 && !this.gym.selectedDay.plan) this.gym.selectedDay = null;
        }
      } catch (e) { alert('No se pudo borrar: ' + (e?.message || e)); }
    },

    // Estado muscular: carga on-demand. Cachea 1h en memoria (no localStorage,
    // queremos que refleje el último entreno tras terminarlo).
    async loadMuscleState({ force = false } = {}) {
      const fresh = this.gym._muscleStateAt && (Date.now() - this.gym._muscleStateAt) < 3600000;
      if (!force && fresh && this.gym.muscleState?.length) return;
      this.gym.muscleStateLoading = true;
      try {
        const r = await api.gymMuscleState();
        this.gym.muscleState = r.muscles || [];
        this.gym._muscleStateAt = Date.now();
      } catch (e) { console.warn('muscleState', e); }
      finally { this.gym.muscleStateLoading = false; }
    },

    // Helpers de presentación
    // Selección de score según modo
    muscleScoreFor(m) {
      if (!m) return 0;
      return this.muscleViewMode === 'opportunity'
        ? (m.opportunity_score ?? 0)
        : (m.building_score ?? m.score ?? 0);
    },
    muscleStateFor(m) {
      if (!m) return '';
      return this.muscleViewMode === 'opportunity'
        ? (m.opportunity_state || '')
        : (m.building_state || m.state || '');
    },
    // Color por score, depende del modo (semánticas opuestas).
    muscleScoreColor(score) {
      if (this.muscleViewMode === 'opportunity') {
        // En "oportunidad": alto = urgente (rojo) · 0 = óptimo (verde) · negativo = fatigado (gris/azul)
        if (score >= 5) return '#ef4444';     // crítico
        if (score >= 4) return '#ff5e5e';     // urgente
        if (score >= 3) return '#ff8a3d';     // naranja
        if (score >= 1) return '#facc15';     // amarillo (cerrándose)
        if (score === 0) return '#22c55e';    // ÓPTIMO
        if (score >= -3) return '#7a8896';    // recuperando (gris)
        return '#3b6da3';                     // fatigado (azul atenuado)
      }
      // Modo "construcción": alto = verde · 0 = gris · bajo = rojo
      if (score >= 3) return '#22c55e';
      if (score >= 1) return '#84cc16';
      if (score === 0) return '#7a8896';
      if (score >= -2) return '#facc15';
      if (score >= -3) return '#ff8a3d';
      return '#ef4444';
    },
    // Etiqueta corta del estado (para tooltips)
    muscleStateLabel(state) {
      return {
        // building
        construyendo: 'Construyendo',
        creciendo: 'Creciendo',
        tocado: 'Tocado',
        standby: 'Standby',
        cayendo: 'Cayendo',
        perdiendo: 'Perdiendo',
        // opportunity
        fatigado: 'Fatigado',
        recuperando: 'Recuperando',
        optimo: 'Óptimo · entrena',
        'ventana-cerrando': 'Ventana cerrándose',
        'entrenar-pronto': 'Entrena pronto',
        urgente: 'Urgente',
        critico: 'Crítico · entrena ya',
        'sin-datos': 'Sin datos',
      }[state] || state;
    },

    async _refreshCalendar() {
      const [gymRes, cycRes] = await Promise.all([
        api.gymCalendar(this.gym.calMonth).catch((e) => { console.warn('gymCal', e); return { sessions: [] }; }),
        cyclingApi.sessions(200).catch((e) => { console.warn('cycCal', e); return { sessions: [] }; }),
      ]);
      const gymSessions = (gymRes.sessions || []).map((s) => ({ ...s, kind: 'gym' }));
      // Normaliza cycling sessions a misma shape {d, status, day_key, id, kind}
      const monthPrefix = this.gym.calMonth; // 'YYYY-MM'
      const cycSessions = (cycRes.sessions || [])
        .filter((s) => (s.started_at || '').startsWith(monthPrefix))
        .map((s) => ({
          d: (s.started_at || '').slice(0, 10),
          status: s.status,
          day_key: 'cycling',
          id: s.id,
          kind: 'cycling',
          _cyc: s,
        }));
      this.gym.sessions = [...gymSessions, ...cycSessions];

      // Cells
      const [yy, mm] = this.gym.calMonth.split('-').map(Number);
      this.gym.calendarLabel = new Date(yy, mm - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
      const first = new Date(yy, mm - 1, 1);
      const dow = (first.getDay() + 6) % 7; // lunes=0
      const daysInMonth = new Date(yy, mm, 0).getDate();
      const cells = [];
      for (let i = 0; i < dow; i++) cells.push({ k: `e${i}`, day: '', cls: 'empty' });
      const todayStr = new Date().toISOString().slice(0, 10);
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${yy}-${String(mm).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const daySessions = this.gym.sessions.filter((s) => s.d === dateStr);
        const session = daySessions[0] || null;
        const hasGym = daySessions.some((s) => s.kind === 'gym');
        const hasCyc = daySessions.some((s) => s.kind === 'cycling');
        const planEntry = this.gym.ptPlan.find((p) => p.date === dateStr);
        const cls = [];
        if (dateStr === todayStr) cls.push('today');
        if (hasGym && hasCyc) {
          cls.push('done-both', 'past-done');
        } else if (hasCyc) {
          cls.push('done-cycling', 'past-done');
        } else if (hasGym) {
          cls.push('done-gym', 'past-done');
        } else if (planEntry && dateStr >= todayStr) {
          cls.push('plan-' + planEntry.type);
        }
        cells.push({ k: dateStr, day: d, cls: cls.join(' '), session, sessions: daySessions, plan: planEntry });
      }
      this.gym.calendarCells = cells;
    },

    changeMonth(delta) {
      const [yy, mm] = this.gym.calMonth.split('-').map(Number);
      const d = new Date(yy, mm - 1 + delta, 1);
      this.gym.calMonth = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      this._refreshCalendar();
    },

    _computeNext() {
      if (!this.gym.programJson || !this.gym.active) return;
      const schedule = this.gym.programJson.schedule || [];
      if (!schedule.length) return;

      // Histórico reciente (siempre se calcula, también para mostrar "ayer: X")
      const N = schedule.length;
      const recentDone = (this.gym.sessions || [])
        .filter((s) => s.status === 'done' || s.status === 'partial')
        .slice(0, N)
        .map((s) => s.day_key);

      // Si el LLM ha generado un plan para HOY, usarlo
      const todayStr = new Date().toISOString().slice(0, 10);
      const ptToday = (this.gym.ptPlan || []).find((p) => p.date === todayStr);

      let dayKey;
      if (ptToday && ptToday.type === 'gym' && ptToday.day_key) {
        dayKey = ptToday.day_key;
      } else {
        // Fallback: rotación histórica clásica
        dayKey = schedule.find((d) => !recentDone.includes(d)) || recentDone[recentDone.length - 1] || schedule[0];
      }

      // Tolerar day_key que no esté en el schedule directamente (LLM puede usar 'pull' aunque schedule diga 'back')
      const day = this.gym.programJson.days?.[dayKey] || this.gym.programJson.days?.[schedule[0]];
      this.gym.todayDayKey = day === this.gym.programJson.days?.[dayKey] ? dayKey : schedule[0];
      this.gym.todayDayName = day?.name || dayKey;
      // Bloques del día actual disponibles para resumen en la home
      this.gym.blocks = day?.blocks || [];
      this.gym.exerciseCount = this.gym.blocks.filter((b) => b.type === 'exercise').length;
      this.gym.estimatedMin = this._estimateDuration(this.gym.blocks);

      // Fase: basada en cuántas sesiones completas tiene el usuario
      const totalDone = (this.gym.sessions || []).filter((s) => s.status === 'done').length;
      const phases = this.gym.programJson.phases || [];
      let acc = 0; let phase = phases[phases.length - 1];
      for (const ph of phases) {
        if (ph.days == null || totalDone < acc + ph.days) { phase = ph; break; }
        acc += ph.days;
      }
      this.gym.todayPhase = phase ? `Fase: ${phase.name} · ~${phase.session_min} min · ${phase.intensity}` : '';
      // Indicar por qué hoy toca esto
      const yesterday = recentDone[0];
      const reason = yesterday ? ` · ayer: ${yesterday}` : '';
      this.gym.nextLabel = `Hoy: ${day?.name || dayKey}${reason}`;
    },

    // Pasa a preview (resumen). De ahí el user pulsa Empezar para arrancar de verdad.
    goToPreview() {
      if (!this.gym.programJson) return;
      const day = this.gym.programJson.days[this.gym.todayDayKey];
      if (!day) return;
      this.gym.dayName = day.name;
      this.gym.blocks = day.blocks || [];
      this.gym.exerciseCount = this.gym.blocks.filter((b) => b.type === 'exercise').length;
      this.gym.estimatedMin = this._estimateDuration(this.gym.blocks);
      this.gym.subview = 'preview';
      this.sportSub = 'gym';
    },

    _estimateDuration(blocks) {
      let s = 0;
      for (const b of blocks) {
        if (b.duration_sec) s += b.duration_sec;
        else if (b.type === 'exercise') {
          const sets = b.sets || 1;
          const rest = b.rest_sec || 60;
          const setApprox = 30; // segundos por serie aprox
          s += sets * setApprox + Math.max(0, sets - 1) * rest;
        }
      }
      return Math.round(s / 60);
    },

    blockEmoji(type) {
      return { stretch: '🧘', cardio: '🚴', transition: '↔', exercise: '💪' }[type] || '•';
    },
    async loadExerciseImages() {
      if (this.exerciseImages || this.exerciseImagesLoading) return;
      this.exerciseImagesLoading = true;
      try {
        const res = await fetch('/data/exercise-images.json', { cache: 'force-cache' });
        if (res.ok) this.exerciseImages = await res.json();
      } catch { /* silencioso */ }
      finally { this.exerciseImagesLoading = false; }
    },
    exerciseImage(key) {
      if (!key) return '';
      const data = this.exerciseImages;
      if (!data) { this.loadExerciseImages(); return ''; }
      const entry = data.exercises?.[key];
      if (!entry?.id) return '';
      const tpl = data._meta?.url_template || 'https://cdn.jsdelivr.net/gh/yuhonas/free-exercise-db@main/exercises/{id}/images/0.jpg';
      return tpl.replace('{id}', entry.id);
    },
    previewMeta(b) {
      if (b.type === 'exercise') {
        const sets = b.sets ? `${b.sets}×${b.reps}` : '';
        const w = b.weight_initial_kg ? ` · ${b.weight_initial_kg}kg` : '';
        return sets + w + (b.weight_hint ? ` · ${b.weight_hint}` : '');
      }
      if (b.duration_sec) {
        const m = Math.floor(b.duration_sec / 60), r = b.duration_sec % 60;
        const t = m ? `${m}:${String(r).padStart(2,'0')}` : `${r}s`;
        return t + (b.cue ? ` · ${b.cue}` : '');
      }
      return b.cue || '';
    },

    async startSessionConfirmed() {
      if (!this.gym.programJson) return;
      const day = this.gym.programJson.days[this.gym.todayDayKey];
      if (!day) return;
      let r;
      try {
        r = await api.gymStart({
          program_key: this.gym.programJson.key,
          day_key: this.gym.todayDayKey,
          day_index: this.gym.active.current_day_index,
        });
        this.gym.sessionId = r.id;
      } catch (e) { return alert(e.message); }

      // Si la API devolvió una sesión existente (resumed), retoma desde donde estaba
      if (r.resumed) {
        this.gym.activeSession = r;
        return this.resumeActiveSession();
      }

      this.gym.dayName = day.name;
      this.gym.blocks = JSON.parse(JSON.stringify(day.blocks || [])); // copia para mutar (alternativas)
      this.gym.blockIndex = 0;
      this.gym.totalBlocks = this.gym.blocks.length;
      this.gym.sessionSets = [];
      this.gym.subview = 'session';
      this.gym._startedMs = Date.now();
      this._startElapsed();
      this._enterBlock(0);
      this._tryWakeLock();
      this.haptic('medium');
    },

    // Web Bluetooth HR — conecta directo a la pulsera (Bluefy iOS, Chrome Android)
    async connectBle({ acceptAll = false } = {}) {
      if (!bleHr.isSupported()) {
        alert('Web Bluetooth no disponible.\n\nAbre la app desde Bluefy (App Store, gratis) para conectar la pulsera por Bluetooth y ver el HR en directo.');
        return;
      }
      const onBpm = (bpm) => {
        this.ble.bpm = bpm;
        this.ble.lastTs = Date.now();
        this.ble.connected = true;
        if (this.cyc.sub === 'rodar') {
          this.cyc.hr = bpm;
          this.cyc.zoneStatus = hrZoneStatus(bpm, this.cyc.hrZoneMin, this.cyc.hrZoneMax);
          this.cyc.zonePosition = hrZonePosition(bpm, this.cyc.hrZoneMin, this.cyc.hrZoneMax);
        }
      };
      const onDisconnect = () => {
        this.ble.connected = false;
        this.toast('Pulsera desconectada');
      };
      try {
        const r = await bleHr.connect({ onBpm, onDisconnect, acceptAll });
        this.ble.device = r.name;
        this.ble.connected = true;
        this.ble.error = '';
        this.toast('Conectado a ' + r.name);
        this.haptic('success');
        return;
      } catch (e) {
        console.error('BLE error:', e);
        const parts = [];
        if (e?.message) parts.push('msg: ' + e.message);
        if (e?.name) parts.push('name: ' + e.name);
        if (e?.code != null) parts.push('code: ' + e.code);
        if (!parts.length) {
          try { parts.push(JSON.stringify(e)); } catch { parts.push(String(e)); }
        }
        const msg = parts.join(' · ') || 'desconocido';
        this.ble.error = msg;
        // Fallback automático: si filtros no encontraron nada, prueba con acceptAll
        // (sin preguntar — el confirm es problemático en Bluefy)
        const isNotFound = /not found|no devices|cancel|^msg: 2$/i.test(msg) || e?.name === 'NotFoundError';
        if (!acceptAll && isNotFound) {
          this.toast('Probando todos los Bluetooth alrededor…');
          await new Promise((r) => setTimeout(r, 200));
          return this.connectBle({ acceptAll: true });
        }
        alert('No se pudo conectar:\n\n' + msg + '\n\nChecks:\n• Bluetooth iPhone ON\n• Reloj con icono ♥ broadcasting (ondas)\n• Cierra Garmin Connect Mobile (libera el reloj)\n• Estás abriendo desde Bluefy');
      }
    },
    async disconnectBle() {
      await bleHr.disconnect();
      this.ble.connected = false;
      this.ble.bpm = null;
      this.ble.device = null;
    },

    // Alias compatible con código viejo (botón ENTRENAR del calendar).
    // Si hay sesión activa, la retoma. Si no, va al preview.
    async startSession() {
      if (this.gym.activeSession) return this.resumeActiveSession();
      this.goToPreview();
    },

    // Reanuda la sesión 'active' detectada al cargar
    async resumeActiveSession() {
      const s = this.gym.activeSession;
      if (!s) return;
      if (!this.gym.programJson) {
        try { await this._loadGymProgramJson(this.gym.active.program_key); }
        catch (e) { return alert('No se pudo cargar el programa: ' + e.message); }
      }
      const day = this.gym.programJson?.days?.[s.day_key];
      if (!day) return alert('No se encuentra el día "' + s.day_key + '" en el programa.');

      let detail = { sets: [], events: [] };
      try { detail = await api.gymSessionDetail(s.id); } catch (e) { console.warn(e); }

      this.gym.sessionId = s.id;
      this.gym.dayName = day.name;
      this.gym.blocks = JSON.parse(JSON.stringify(day.blocks || []));
      this.gym.totalBlocks = this.gym.blocks.length;
      this.gym.sessionSets = detail.sets || [];

      // Cuenta sets completados por exercise key/name
      const completed = {};
      for (const st of this.gym.sessionSets) {
        const k = st.exercise_key || st.exercise_name;
        completed[k] = (completed[k] || 0) + 1;
      }
      // Primer bloque exercise no completo
      let resumeIdx = 0;
      let resumeSetIdx = 0;
      for (let i = 0; i < this.gym.blocks.length; i++) {
        const b = this.gym.blocks[i];
        if (b.type !== 'exercise') { resumeIdx = i + 1; continue; }
        const k = b.key || b.name;
        const done = completed[k] || 0;
        const target = b.sets || 1;
        if (done < target) { resumeIdx = i; resumeSetIdx = done; break; }
        resumeIdx = i + 1;
      }
      // Tiempo de inicio real (lo que llevaba la sesión)
      this.gym._startedMs = s.started_at ? new Date(s.started_at + 'Z').getTime() : Date.now();
      this._startElapsed();
      this._tryWakeLock();
      this.gym.subview = 'session';
      this._enterBlock(resumeIdx);
      // Sobreescribe setIndex si había sets parciales
      if (this.gym.block?.type === 'exercise' && resumeSetIdx > 0) {
        this.gym.setIndex = resumeSetIdx;
      }
      this.toast('Sesión reanudada');
      this.haptic('medium');
    },

    // Undo: borra el último set registrado y vuelve al estado anterior
    async undoLastSet() {
      if (this.gym._busy) return;
      const sets = this.gym.sessionSets;
      if (!sets || sets.length === 0) {
        this.toast('No hay nada que deshacer');
        return;
      }
      if (!confirm('¿Deshacer la última serie registrada?')) return;
      this.gym._busy = true;
      const last = sets[sets.length - 1];
      try {
        await api.gymDeleteSet(last.id);
      } catch (e) { console.warn('undo set delete', e); }
      this.gym.sessionSets = sets.slice(0, -1);
      // Recalcula posición
      const completed = {};
      for (const st of this.gym.sessionSets) {
        const k = st.exercise_key || st.exercise_name;
        completed[k] = (completed[k] || 0) + 1;
      }
      // Encuentra el bloque del set deshecho
      const k = last.exercise_key || last.exercise_name;
      let targetIdx = -1;
      for (let i = 0; i < this.gym.blocks.length; i++) {
        const b = this.gym.blocks[i];
        if (b.type !== 'exercise') continue;
        if ((b.key || b.name) === k) { targetIdx = i; break; }
      }
      if (targetIdx >= 0) {
        this._stopTimer();
        this.gym.resting = false;
        this._enterBlock(targetIdx);
        this.gym.setIndex = completed[k] || 0;
      }
      this.haptic('light');
      this.toast('Serie deshecha');
      this.gym._busy = false;
    },

    // Saltar el ejercicio actual (registrar como skipped) y pasar al siguiente
    skipExercise() {
      if (this.gym._busy) return;
      const b = this.gym.block;
      if (!b) return;
      if (!confirm(`¿Saltar "${b.name || 'este ejercicio'}"? Se registrará como no completado.`)) return;
      this.gym._busy = true;
      api.gymEvent({
        session_id: this.gym.sessionId,
        block_index: this.gym.blockIndex,
        block_type: 'skipped',
        payload: {
          name: b.name,
          exercise_key: b.key,
          sets_done: this.gym.setIndex,
          sets_target: b.sets,
        },
      }).catch(() => {});
      this.haptic('error');
      this._stopTimer();
      this.gym.resting = false;
      this._enterBlock(this.gym.blockIndex + 1);
      setTimeout(() => { this.gym._busy = false; }, 220);
    },

    // Terminar el entreno antes de llegar al final
    async endSessionEarly() {
      if (!confirm('¿Terminar entreno ahora? Quedará registrado lo que has hecho hasta este momento.')) return;
      this._stopTimer();
      this._stopElapsed();
      this._stopWakeLock();
            try {
        await api.gymEnd({ id: this.gym.sessionId, partial: true, notes: 'parcial · finalizado por usuario' });
        this.haptic('medium');
        this.toast('Entreno guardado parcial');
      } catch (e) { console.warn(e); }
      await this.loadGym();
      this._silentRefreshPlan();
    },

    // Mostrar alternativas para el bloque actual
    async showAlternatives() {
      const b = this.gym.block;
      if (!b) return;
      this.gym.altModalOpen = true;
      this.gym.altCurrent = null;
      await this._fetchAlternative();
    },

    async _fetchAlternative() {
      const b = this.gym.block;
      if (!b) return;
      const i = this.gym.blockIndex;
      const rejected = this.gym.altRejectedByBlock[i] || [];
      this.gym.altLoading = true;
      try {
        const r = await api.gymAlternative({
          current: { name: b.name, sets: b.sets, reps: b.reps, weight_initial_kg: b.weight_initial_kg, duration_sec: b.duration_sec },
          rejected,
          block_type: b.type,
        });
        this.gym.altCurrent = r.alt || null;
      } catch (e) {
        this.toast('LLM falló: ' + (e?.message || e));
      } finally {
        this.gym.altLoading = false;
      }
    },

    rejectAlternative() {
      const i = this.gym.blockIndex;
      const alt = this.gym.altCurrent;
      if (!alt) return;
      const list = this.gym.altRejectedByBlock[i] || [];
      list.push(alt.name);
      this.gym.altRejectedByBlock[i] = list;
      this.gym.altCurrent = null;
      this._fetchAlternative();
    },

    acceptAlternative() {
      const alt = this.gym.altCurrent;
      if (!alt) return;
      const i = this.gym.blockIndex;
      const original = this.gym.blocks[i];
      this.gym.blocks[i] = {
        ...original,
        ...alt,
        type: original.type, // conserva tipo
      };
      api.gymEvent({
        session_id: this.gym.sessionId,
        block_index: i,
        block_type: 'alternative',
        payload: { from: original.name, to: alt.name, exercise_key: original.key, rejected: this.gym.altRejectedByBlock[i] || [] },
      }).catch(() => {});
      this.gym.altModalOpen = false;
      this.gym.altCurrent = null;
      this.haptic('light');
      this._enterBlock(i);
    },

    closeAlternatives() {
      this.gym.altModalOpen = false;
      this.gym.altCurrent = null;
    },

    _enterBlock(i) {
      this._stopTimer();
      if (i >= this.gym.blocks.length) {
        this.gym.block = null;
        this.gym.progress = 100;
        this._stopWakeLock();
        return;
      }
      const block = this.gym.blocks[i];
      this.gym.block = block;
      this.gym.blockIndex = i;
      this.gym.progress = Math.round((i / this.gym.totalBlocks) * 100);
      this.gym.setIndex = 0;
      this.gym.resting = false;
      this.gym.restExtended = false;
      // Peso inicial: prioriza el ÚLTIMO peso real registrado para este exercise_key,
      // si no, el sugerido del programa.
      const last = block.key && this.gym.lastWeights?.[block.key]?.weight_kg;
      this.gym.currentWeight = last != null ? last : (block.weight_initial_kg ?? null);
      this.gym.currentReps = this._defaultReps(block);
      this._flashBlink();
      if (block.type === 'exercise') {
        // No timer al entrar; espera HECHO
      } else {
        this._startTimer(block.duration_sec || 30);
      }
      this._beep();
    },

    _defaultReps(block) {
      if (!block.reps) return null;
      const m = String(block.reps).match(/(\d+)/);
      return m ? Number(m[1]) : null;
    },

    _startTimer(secs) {
      this.gym.timerLeft = secs;
      this.gym.timerEndsAt = Date.now() + secs * 1000;
      this.gym.paused = false;
      this._tickTimer();
      this.gym._timerHandle = setInterval(() => this._tickTimer(), 250);
    },

    _tickTimer() {
      if (this.gym.paused) return;
      const left = Math.max(0, Math.round((this.gym.timerEndsAt - Date.now()) / 1000));
      this.gym.timerLeft = left;
      if (left === 0) {
        // Adaptación dinámica: si estamos en descanso y HR sigue alto, extiende +30s una vez
        if (this.gym.resting && !this.gym.restExtended && this.ble.bpm && this.ble.bpm > 130) {
          this.gym.restExtended = true;
          this.gym.timerLeft = 30;
          this.gym.timerEndsAt = Date.now() + 30000;
          this.toast('♥ ' + this.ble.bpm + ' alto · +30s descanso');
          this.haptic('medium');
          this._beep();
          return;
        }
        this._stopTimer();
        this._beep('end');
        if (this.gym.resting) this._endRestInternal();
        else this._enterBlock(this.gym.blockIndex + 1);
      }
    },

    // Zona de FC para color de pill (basado en HR max teórica = 220 - edad)
    hrZone() {
      const bpm = this.ble.bpm;
      // Defensa: si bpm null, no hay zona
      if (!bpm) return null;
      if (!bpm) return null;
      const age = Number(this.profile.age) || 30;
      const max = 220 - age;
      const pct = bpm / max;
      if (pct < 0.5) return 'rest';      // <50%
      if (pct < 0.65) return 'easy';     // 50-65%
      if (pct < 0.78) return 'aerobic';  // 65-78%
      if (pct < 0.88) return 'threshold';// 78-88%
      return 'max';                      // >88%
    },

    _stopTimer() {
      if (this.gym._timerHandle) { clearInterval(this.gym._timerHandle); this.gym._timerHandle = null; }
    },

    togglePause() {
      this.gym.paused = !this.gym.paused;
      if (!this.gym.paused) this.gym.timerEndsAt = Date.now() + this.gym.timerLeft * 1000;
    },

    skipBlock() {
      if (this.gym._busy) return;
      this.gym._busy = true;
      this._stopTimer();
      if (this.gym.resting) this.endRest();
      else this._enterBlock(this.gym.blockIndex + 1);
      // Libera tras un tick para que iOS no re-dispare el mismo click.
      setTimeout(() => { this.gym._busy = false; }, 220);
    },

    adjustWeight(delta) { this.gym.currentWeight = (Number(this.gym.currentWeight) || 0) + delta; if (this.gym.currentWeight < 0) this.gym.currentWeight = 0; },
    adjustReps(delta)   { this.gym.currentReps   = Math.max(0, (Number(this.gym.currentReps) || 0) + delta); },
    adjustRest(delta)   {
      this.gym.timerLeft = Math.max(0, this.gym.timerLeft + delta);
      this.gym.timerEndsAt = Date.now() + this.gym.timerLeft * 1000;
    },

    async markSetDone() {
      if (this.gym._busy) return;
      const b = this.gym.block;
      if (!b) return;
      this.gym._busy = true;
      // Snapshot del estado en el instante del tap, para que un avance posterior
      // o un re-render no cambie sobre qué se está guardando.
      const snapshot = {
        sessionId: this.gym.sessionId,
        key: b.key || null,
        name: b.name,
        setIndex: this.gym.setIndex,
        repsTarget: b.reps,
        repsDone: this.gym.currentReps,
        weight: this.gym.currentWeight,
        totalSets: b.sets || 1,
        restSec: b.rest_sec || 60,
        nextBlockIndex: this.gym.blockIndex + 1,
      };
      try {
        const saved = await api.gymSet({
          session_id: snapshot.sessionId,
          exercise_key: snapshot.key,
          exercise_name: snapshot.name,
          set_index: snapshot.setIndex,
          reps_target: snapshot.repsTarget,
          reps_done: snapshot.repsDone,
          weight_kg: snapshot.weight,
        });
        if (saved?.id) this.gym.sessionSets.push(saved);
      } catch (e) { console.warn('set save', e); }
      this.haptic('success');
      this._beep();
      // Avanza usando el snapshot, no el estado live (defensivo si el usuario tocó algo).
      if (snapshot.setIndex + 1 >= snapshot.totalSets) {
        this._enterBlock(snapshot.nextBlockIndex);
      } else {
        this.gym.setIndex = snapshot.setIndex + 1;
        this.gym.resting = true;
        this._startTimer(snapshot.restSec);
      }
      this.gym._busy = false;
    },

    // Llamada manual por el usuario (botón "Empezar ya"). Bloquea reentradas.
    endRest() {
      if (this.gym._busy) return;
      this.gym._busy = true;
      this._endRestInternal();
      this.haptic('light');
      setTimeout(() => { this.gym._busy = false; }, 220);
    },
    // Llamada por el timer (no debe ser bloqueada por _busy de otra acción).
    _endRestInternal() {
      this._stopTimer();
      this.gym.resting = false;
      this._flashBlink();
    },

    blockTypeLabel(type) {
      return { stretch: 'Estiramiento', cardio: 'Cardio', transition: 'Transición' }[type] || '';
    },

    formatSec(s) {
      const m = Math.floor(s / 60); const r = s % 60;
      return `${m}:${String(r).padStart(2,'0')}`;
    },
    // Parsea un timestamp a Date de forma robusta:
    // - ISO con zona ('…Z' o '+hh:mm') → tal cual (p.ej. ts de trackpoint).
    // - SQLite 'YYYY-MM-DD HH:MM:SS' (sin zona) → se interpreta como UTC.
    // Evita el bug de concatenar 'Z' a algo que ya la tiene (→ Invalid Date).
    tsDate(t) {
      if (!t) return new Date(NaN);
      const s = String(t);
      if (/[Zz]$|[+-]\d\d:?\d\d$/.test(s)) return new Date(s);
      return new Date(s.replace(' ', 'T') + 'Z');
    },
    // Media (km/h) de un intento sobre la distancia CANÓNICA del tramo, para que
    // mejor tiempo ⇒ mejor media (evita el ranking incoherente por distancias medidas).
    avgKmh(distM, timeSec) {
      if (!distM || !timeSec) return '–';
      return ((distM / 1000) / (timeSec / 3600)).toFixed(1);
    },
    // Refresca la versión publicada (para Ajustes → Acerca de), sin throttle.
    refreshServerVersion() {
      api.version().then(({ version }) => {
        if (version) {
          this.serverVersion = version;
          if (version !== this.appVersion.version) { this.update.available = true; this.update.latest = version; }
        }
      }).catch(() => {});
    },

    _startElapsed() {
      this._stopElapsed();
      this.gym._elapsedHandle = setInterval(() => {
        const s = Math.round((Date.now() - this.gym._startedMs) / 1000);
        this.gym.elapsedFmt = this.formatSec(s);
      }, 1000);
    },
    _stopElapsed() {
      if (this.gym._elapsedHandle) { clearInterval(this.gym._elapsedHandle); this.gym._elapsedHandle = null; }
    },

    _flashBlink() {
      this.gym.blink = true;
      setTimeout(() => { this.gym.blink = false; }, 250);
    },

    _beep(kind = 'tick') {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = kind === 'end' ? 880 : 660;
        gain.gain.setValueAtTime(0, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.15, ctx.currentTime + 0.01);
        gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.18);
        osc.start();
        osc.stop(ctx.currentTime + 0.2);
        setTimeout(() => ctx.close(), 300);
      } catch {}
    },

    async _tryWakeLock() {
      try {
        if ('wakeLock' in navigator) this.gym._wakeLock = await navigator.wakeLock.request('screen');
      } catch {}
    },
    _stopWakeLock() {
      try { this.gym._wakeLock?.release?.(); } catch {}
      this.gym._wakeLock = null;
    },

    async finishSession() {
      try {
        await api.gymEnd({ id: this.gym.sessionId });
        this.haptic('success');
      } catch (e) { console.warn(e); }
      this._stopElapsed();
      this._stopWakeLock();
      await this.loadGym();
      this.loadMuscleState({ force: true }).catch(() => {});
      this._silentRefreshPlan();
    },

    async abortSession() {
      if (!confirm('¿Descartar TODO el entreno? Se perderán las series registradas.')) return;
      this._stopTimer(); this._stopElapsed(); this._stopWakeLock();
      const id = this.gym.sessionId;
      this.gym.subview = 'calendar';
      this.gym.sessionId = null;
      this.gym.sessionSets = [];
      this.gym.activeSession = null;
      if (id) {
        try { await api.gymDeleteSession(id); } catch (e) { console.warn('abort delete', e); }
      }
      await this.loadGym();
    },

    async finalizeActiveSession() {
      const s = this.gym.activeSession;
      if (!s) return;
      if (!confirm('¿Finalizar el entreno y guardar como completado?')) return;
      try {
        await api.gymEnd({ id: s.id, partial: false, notes: 'finalizado desde calendario' });
        this.toast('Entreno guardado');
      } catch (e) { return alert('No se pudo finalizar: ' + e.message); }
      await this.loadGym();
      this.loadMuscleState({ force: true }).catch(() => {});
      this._silentRefreshPlan();
    },

    async discardActiveSession() {
      const s = this.gym.activeSession;
      if (!s) return;
      if (!confirm('¿Descartar el entreno? Se perderán las series registradas.')) return;
      try { await api.gymDeleteSession(s.id); } catch (e) { return alert(e.message); }
      this.gym.activeSession = null;
      await this.loadGym();
      this.toast('Entreno descartado');
    },

    // ============= CYCLING =============
    async loadCycling() {
      // Setup zonas FC default si no hay
      if (!this.cyc.defaultZones) {
        this.cyc.defaultZones = defaultHrZones(Number(this.profile.age) || 30);
        if (!this.cyc.hrZoneMin) this.cyc.hrZoneMin = this.cyc.defaultZones.z2.min;
        if (!this.cyc.hrZoneMax) this.cyc.hrZoneMax = this.cyc.defaultZones.z2.max;
      }
      // ¿Hay sesión activa?
      try {
        const r = await cyclingApi.active();
        if (r.active) {
          // reanudar
          this.cyc.active = r.active;
          this.cyc.sessionId = r.active.id;
          this.cyc.hrZoneMin = r.active.hr_zone_min || this.cyc.hrZoneMin;
          this.cyc.hrZoneMax = r.active.hr_zone_max || this.cyc.hrZoneMax;
          this.cyc.sub = 'rodar';
          this.cyc._startMs = new Date(r.active.started_at + 'Z').getTime();
          this._startCyclingElapsed();
          this._startCyclingPolling();
          return;
        }
      } catch (e) { console.warn('cyc active', e); }
      this.cyc.sub = 'menu';
      // Carga readiness para el panel de arranque (3 semáforos), respetando caché 30 min
      this.loadCyclingReadiness().catch(() => {});
      // El menú muestra rutas y segmentos en dos columnas: cárgalos aquí.
      this.loadCyclingHistory().catch(() => {});
      this.loadSegments().catch(() => {});
    },

    // "+ Crear segmento" desde el menú → vista de selección de ruta (solo crear).
    openSegmentCreate() {
      this.cyc.segEdit.editSegId = null;
      this.cyc.segEdit.name = '';
      this.cyc.segEdit.pathPts = null;
      this.cyc.sub = 'segments';
      this.loadCyclingHistory().catch(() => {});
    },
    // "Rehacer trazado" desde la ficha: reabre el flujo de selección de ruta en modo
    // edición (mantiene el id y el nombre; al guardar actualiza geometría + recalcula).
    startSegmentGeometryEdit(seg) {
      this.cyc.segEdit.editSegId = seg.id;
      this.cyc.segEdit.name = seg.name || 'Segmento';
      this.cyc.segEdit.pathPts = null;
      this.cyc.sub = 'segments';
      this.loadCyclingHistory().catch(() => {});
    },

    // Recalcula las pasadas del segmento (backfill) sin cambiar su geometría.
    // Útil tras mejorar la tolerancia del matcher para re-detectar pasadas perdidas.
    async recalcSegment(seg) {
      try {
        const r = await cyclingApi.backfillSegment(seg.id);
        this.toast(`Recalculado · ${r.ranking?.length || 0} pasada(s)`);
        await this.loadSegments();
        const updated = (this.cyc.segments || []).find((s) => s.id === seg.id);
        if (updated) this.cyc.segDetail = { ...updated };
        const at = await cyclingApi.segmentAttempts(seg.id);
        this.cyc.segAttempts = at.attempts || [];
      } catch (e) { alert('No se pudo recalcular: ' + e.message); }
    },

    // Ficha de segmento: datos + mapa + intentos (cronológico) + top-3 aislado.
    async openSegmentDetail(id) {
      const seg = (this.cyc.segments || []).find((s) => s.id === id);
      if (!seg) return;
      this.cyc.segDetail = { ...seg };
      this.cyc.segAttempts = [];
      this.cyc.sub = 'segment-detail';
      this.$nextTick(() => this._initSegDetailMap());
      try {
        const r = await cyclingApi.segmentAttempts(id);
        this.cyc.segAttempts = r.attempts || [];
      } catch (e) { console.warn('segment attempts', e); }
    },
    // Los 3 mejores tiempos (aislados, sin tener que buscar en la lista cronológica).
    get segTop3() {
      return [...(this.cyc.segAttempts || [])]
        .filter((a) => a.time_sec != null)
        .sort((a, b) => a.time_sec - b.time_sec)
        .slice(0, 3);
    },
    // Velocidad media del PR (km/h) a partir de distancia y pr_time_sec.
    get segPrSpeed() {
      const s = this.cyc.segDetail;
      if (!s?.pr_time_sec || !s?.distance_m) return '–';
      return ((s.distance_m / 1000) / (s.pr_time_sec / 3600)).toFixed(1);
    },
    _initSegDetailMap() {
      if (!window.L) { this._initCyclingMap(); setTimeout(() => this._initSegDetailMap(), 500); return; }
      const el = document.getElementById('seg-detail-map');
      if (!el) return;
      const seg = this.cyc.segDetail;
      const pts = this._polylineFor(seg);
      // (Re)crea el mapa cada vez que se abre una ficha para evitar estado colgado.
      try { this.cyc._segDetailMap?.remove(); } catch {}
      const center = (pts && pts[0]) ? pts[0] : [seg?.start_lat || 40.4168, seg?.start_lng || -3.7038];
      const m = window.L.map(el, { zoomControl: false, attributionControl: false }).setView(center, 14);
      this.cyc._segDetailMap = m;
      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(m);
      if (pts && pts.length >= 2) {
        const line = window.L.polyline(pts, { color: '#ff6b35', weight: 5, opacity: 0.9 }).addTo(m);
        try { m.fitBounds(line.getBounds(), { padding: [24, 24] }); } catch {}
      }
      if (seg?.start_lat != null) window.L.circleMarker([seg.start_lat, seg.start_lng], { radius: 7, color: '#fff', fillColor: '#22c55e', fillOpacity: 1, weight: 2 }).addTo(m);
      if (seg?.end_lat != null) window.L.circleMarker([seg.end_lat, seg.end_lng], { radius: 7, color: '#fff', fillColor: '#ef4444', fillOpacity: 1, weight: 2 }).addTo(m);
      setTimeout(() => { try { m.invalidateSize(); } catch {} }, 120);
    },

    // ── Panel de permisos en Ajustes ──
    // Consulta el estado de cada permiso sin disparar prompts.
    async refreshPermissions() {
      this.permsChecking = true;
      const queryOne = async (name, fallbackKey) => {
        try {
          if (navigator.permissions?.query) {
            const r = await navigator.permissions.query({ name });
            return r.state; // 'granted' | 'prompt' | 'denied'
          }
        } catch { /* algunos browsers throwean si el name no es soportado */ }
        return fallbackKey || 'unknown';
      };
      // Geo, cam, mic, notif → Permissions API cuando esté disponible
      this.permsState.gps = await queryOne('geolocation', navigator.geolocation ? 'prompt' : 'unsupported');
      this.permsState.cam = await queryOne('camera', navigator.mediaDevices?.getUserMedia ? 'prompt' : 'unsupported');
      this.permsState.mic = await queryOne('microphone', (window.SpeechRecognition || window.webkitSpeechRecognition || navigator.mediaDevices?.getUserMedia) ? 'prompt' : 'unsupported');
      // Notificaciones: API propia
      if ('Notification' in window) {
        const p = Notification.permission;
        this.permsState.notif = p === 'default' ? 'prompt' : p;
      } else {
        this.permsState.notif = 'unsupported';
      }
      // BLE: solo detectamos soporte (Web Bluetooth requiere gesto y no expone estado)
      this.permsState.ble = (navigator.bluetooth?.getAvailability ? 'prompt' : 'unsupported');
      // Wake Lock: detección de soporte
      this.permsState.wakeLock = ('wakeLock' in navigator) ? 'granted' : 'unsupported';
      // Push: si hay subscription en localStorage o profile
      this.permsState.push = this.profile?.push_subscription ? 'granted' : (this.permsState.notif === 'granted' ? 'prompt' : this.permsState.notif);
      this.permsChecking = false;
    },
    // Dispara la petición concreta (debe llamarse desde un user gesture).
    async requestPermission(kind) {
      if (kind === 'gps') {
        await new Promise((resolve) => {
          navigator.geolocation?.getCurrentPosition(
            () => resolve(),
            () => resolve(),
            { timeout: 8000, enableHighAccuracy: false },
          );
        });
      } else if (kind === 'cam') {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          s.getTracks().forEach((t) => t.stop());
        } catch {}
      } else if (kind === 'mic') {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true });
          s.getTracks().forEach((t) => t.stop());
        } catch {}
      } else if (kind === 'notif') {
        try {
          if ('Notification' in window) await Notification.requestPermission();
        } catch {}
      } else if (kind === 'ble') {
        try {
          await bleHr.connect?.();
        } catch {}
      }
      await this.refreshPermissions();
    },
    permLevel(s) {
      if (s === 'granted') return 'green';
      if (s === 'prompt') return 'yellow';
      if (s === 'denied') return 'red';
      return 'gray';
    },
    permStateLabel(s) {
      return { granted: 'Concedido', prompt: 'Pendiente', denied: 'Denegado', unsupported: 'No soportado', unknown: '—' }[s] || s;
    },

    // ── Readiness para arrancar ruta ──
    // Caché de 30 min en localStorage; sólo llama al servidor si la caché es vieja.
    async loadCyclingReadiness({ force = false } = {}) {
      const KEY = 'cyc.readiness.v2';
      const TTL_MS = 30 * 60 * 1000;
      if (!force) {
        try {
          const raw = localStorage.getItem(KEY);
          if (raw) {
            const cached = JSON.parse(raw);
            const age = Date.now() - new Date(cached.computed_at).getTime();
            if (age < TTL_MS) {
              this.cycReadiness = cached;
              return;
            }
          }
        } catch {}
      }
      this.cycReadinessLoading = true;
      this.cycReadinessError = '';
      // Intenta geolocalización SÓLO si el permiso ya está concedido — no queremos
      // disparar un prompt nativo al usuario solo por ver la readiness. Si no hay
      // permiso o el browser no soporta Permissions API, dejamos que el backend
      // use la ubicación de la última sesión como fallback.
      let coords = {};
      let gpsGranted = false;
      try {
        if (navigator.permissions?.query) {
          const r = await navigator.permissions.query({ name: 'geolocation' });
          gpsGranted = r.state === 'granted';
        }
      } catch {}
      if (gpsGranted && navigator.geolocation) {
        coords = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve({}),
            { enableHighAccuracy: false, maximumAge: 600000, timeout: 4000 },
          );
        });
      }
      try {
        const r = await cyclingApi.readiness(coords);
        this.cycReadiness = r;
        try { localStorage.setItem(KEY, JSON.stringify(r)); } catch {}
      } catch (e) {
        this.cycReadinessError = e.message;
      } finally {
        this.cycReadinessLoading = false;
      }
    },

    // Verifica que el GPS está disponible Y concedido. Si está pendiente, dispara
    // el prompt nativo. Si está denegado, muestra instrucciones. Devuelve bool.
    async _ensureGps() {
      if (!navigator.geolocation) {
        alert('Tu navegador no soporta geolocalización. No se puede registrar la ruta.');
        return false;
      }
      // Consulta estado real (si el browser soporta Permissions API)
      let state = 'prompt';
      try {
        if (navigator.permissions?.query) {
          const r = await navigator.permissions.query({ name: 'geolocation' });
          state = r.state;
        }
      } catch {}
      if (state === 'denied') {
        alert('GPS denegado. Ve a Ajustes del sistema → Safari → Ubicación y activa "Permitir" para esta web. Sin GPS no podemos registrar la ruta.');
        return false;
      }
      // Probe rápido para forzar el prompt si está 'prompt' y verificar que llega señal
      const ok = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 10000);
        navigator.geolocation.getCurrentPosition(
          () => { clearTimeout(t); resolve(true); },
          (err) => { clearTimeout(t); resolve(err.code !== 1); /* 1 = denied */ },
          { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 },
        );
      });
      if (!ok) {
        alert('No se pudo obtener señal GPS. Sal a un sitio abierto y prueba de nuevo. Si el navegador no te ha pedido permiso, revisa Ajustes → Permisos en la app.');
        return false;
      }
      return true;
    },

    async cyclingStart() {
      // Pre-flight: garantizar GPS antes de arrancar. Sin GPS, una ruta es inútil.
      const gpsOK = await this._ensureGps();
      if (!gpsOK) return;
      try {
        const session = await cyclingApi.start({
          hr_zone_min: this.cyc.hrZoneMin,
          hr_zone_max: this.cyc.hrZoneMax,
        });
        this.cyc.active = session;
        this.cyc.sessionId = session.id;
        this.cyc.points = [];
        this.cyc.distance = 0;
        this.cyc.maxSpeed = 0;
        this.cyc.avgSpeed = null;
        this.cyc.speed = 0;
        this.cyc.elapsedSec = 0;
        this.cyc.elapsedFmt = '0:00';
        this.cyc.cadence = null; this.cyc.power = null; this.cyc.calories = null;
        this.cyc.lastLat = null; this.cyc.lastLng = null;
        this.cyc.paused = false;
        this.cyc._pausedAccumMs = 0;
        this.cyc._pauseStartMs = null;
        this.cyc._gpsBuffer = [];
        this.cyc._lastDisplayedSpeed = 0;
        this.cyc._lastAcceptedTs = null;
        this.cyc._lastAcceptedLat = null;
        this.cyc._lastAcceptedLng = null;
        this.cyc.reconstructing = false;
        this.cyc.reconstructMsg = '';
        this.cyc.activeSeg = null;
        this.cyc.approachSeg = null;
        this.cyc.approachDistM = null;
        this.cyc.nearbySegments = [];
        this.cyc.insideSegments = [];
        this.cyc._abandonedSegIds = []; // tramos anulados por desvío: no se re-arman en esta ruta
        this.cyc.selectedSegId = null;
        this.cyc.segGhost = null;
        this.cyc.ghostElapsedFmt = '';
        this.cyc.ghostDeltaSec = null;
        this.cyc.ghostDistInSeg = 0;
        this.cyc.ghostBlinkOn = false;
        this.cyc.ghostMapVisible = false;
        this.cyc.sub = 'rodar';
        this.cyc.ridePane = 'control';

        // Arranca GPS en background DURANTE el countdown para calentar el chip
        // y calibrar la señal. Las lecturas durante el countdown + 2s post
        // se descartan del display.
        this._tryWakeLock();
        this._startGpsTracking();
        this.loadSegments().catch(() => {});
        this.haptic('medium');
        await this._runCountdown(5);
        // A partir de ahora arranca el cronómetro real y se permiten lecturas
        this.cyc._startMs = Date.now();
        this.cyc._warmupUntilMs = Date.now() + 2000;  // 2s extra de margen tras countdown
        this.cyc._gpsBuffer = [];  // reset buffer para no usar muestras del calentamiento
        this.cyc._lastDisplayedSpeed = 0;
        this.cyc.distance = 0;
        this.cyc.maxSpeed = 0;
        this.cyc.avgSpeed = null;
        this.cyc.speed = 0;
        this._startCyclingElapsed();
        this._startCyclingPolling();
        this.haptic('success');
      } catch (e) { alert('No se pudo iniciar: ' + e.message); }
    },

    // Gap recovery: cuando detectamos un blackout, reconstruimos el tramo
    // siguiendo caminos reales (OSRM) y rellenamos los trackpoints virtuales.
    async _handleGap({ from, to, gapSec }) {
      this.cyc.reconstructing = true;
      this.cyc.reconstructMsg = `Reconstruyendo tramo perdido (${Math.round(gapSec)}s)…`;
      try {
        const { route, virtual_trackpoints } = await reconstructGap({
          from, to, profile: 'cycling',
        });
        // Persiste cada TP virtual en IDB + backend batch (best-effort)
        for (const p of virtual_trackpoints) {
          const point = {
            session_id: this.cyc.sessionId,
            ts: p.ts, lat: p.lat, lng: p.lng,
            speed_kmh: p.speed_kmh,
            heart_rate: null,
            distance_km: null,
            altitude_m: null,
            cadence: null, power_w: null, calories: null,
            accuracy_m: null,
            source: 'reconstructed',
          };
          cycLocalDB.addTrackpoint(point).catch(() => {});
        }
        if (virtual_trackpoints.length) {
          cyclingApi.trackpointsBatch(this.cyc.sessionId, virtual_trackpoints.map((p) => ({
            ts: p.ts, lat: p.lat, lng: p.lng,
            speed_kmh: p.speed_kmh, source: 'reconstructed',
          }))).catch(() => {});
        }
        // Suma la distancia real del tramo reconstruido a la distancia total
        const addedKm = route.distance_m / 1000;
        if (addedKm > 0 && addedKm < 50) this.cyc.distance += addedKm;
        // Añade la geometría al rastro visual del mapa
        for (const c of route.coordinates) this.cyc.points.push([c[1], c[0]]);
        this.toast(`Tramo reconstruido: ${(addedKm).toFixed(2)} km · ${virtual_trackpoints.length} puntos`);
      } catch (e) {
        console.warn('reconstrucción gap fallida', e);
        // Fallback: línea recta, mejor que perder distancia, con cap de cordura
        const km = haversineKm(from.lat, from.lng, to.lat, to.lng);
        if (km > 0.05 && km < 30) {
          this.cyc.distance += km;
          this.toast(`Gap detectado (no se pudo enrutar): +${km.toFixed(2)} km línea recta`);
        }
      } finally {
        this.cyc.reconstructing = false;
        this.cyc.reconstructMsg = '';
      }
    },

    _runCountdown(from = 5) {
      return new Promise((resolve) => {
        this.cyc.countdown = from;
        const tick = () => {
          if (this.cyc.countdown <= 0) {
            this.cyc.countdown = null;
            return resolve();
          }
          this.haptic('light');
          this.cyc.countdown -= 1;
          setTimeout(tick, 1000);
        };
        setTimeout(tick, 1000);
      });
    },

    // Termina la ruta. Pregunta primero qué quiere hacer el usuario:
    // - Guardar: cierra la sesión normalmente + post-producción de segmentos
    // - Descartar: pide doble confirmación y borra la sesión + trackpoints + attempts
    // - Cancelar: vuelve a la sesión activa
    async cyclingStop() {
      const choice = await this._endRoutePrompt();
      if (choice === 'cancel' || !choice) return;
      if (choice === 'discard') {
        // La doble confirmación ya se hizo en el overlay (paso 'confirmDiscard').
        await this._cyclingDiscardAndExit();
        return;
      }
      // choice === 'save'
      this._stopCyclingPolling();
      this._stopGpsTracking();
      this._stopCyclingElapsed();
      this._stopWakeLock();
      // Si quedó pausada, cierra el rato pausado
      if (this.cyc.paused && this.cyc._pauseStartMs) {
        this.cyc._pausedAccumMs += Date.now() - this.cyc._pauseStartMs;
        this.cyc._pauseStartMs = null;
        this.cyc.paused = false;
      }
      await this._syncPendingTrackpoints().catch(() => {});
      const summary = {
        duration_sec: this.cyc.elapsedSec,
        distance_km: this.cyc.distance,
        avg_speed_kmh: this.cyc.distance && this.cyc.elapsedSec ? Math.round((this.cyc.distance / (this.cyc.elapsedSec / 3600)) * 10) / 10 : null,
        max_speed_kmh: this.cyc.maxSpeed,
      };
      const finishedSessionId = this.cyc.sessionId;
      try {
        await cyclingApi.end(this.cyc.sessionId, summary);
        this.haptic('success');
      } catch (e) { console.warn(e); }
      // Post-producción: procesar segmentos del trayecto (server-side, sobre trackpoints)
      try {
        const r = await cyclingApi.processSession(finishedSessionId);
        if (r?.passes?.length) {
          const prs = r.passes.filter((x) => x.isPr).length;
          const msg = prs
            ? `🏆 ${prs} PR · ${r.passes.length} segmento(s) procesados`
            : `${r.passes.length} segmento(s) procesados`;
          this.toast(msg);
        }
      } catch (e) { console.warn('process segments', e); }
      this.cyc.sub = 'history';
      this.cyc.sessionId = null;
      this.cyc.active = null;
      await this.loadCyclingHistory();
    },

    // Overlay a pantalla completa con botones gigantes (legible desde la bici).
    // Devuelve una promesa que resuelve 'save' | 'discard' | 'cancel' según el botón.
    // El 'discard' solo se resuelve tras la doble confirmación del paso 'confirmDiscard'.
    _endRoutePrompt() {
      return new Promise((resolve) => {
        this.cyc._endResolve = resolve;
        this.cyc.endPrompt = 'main';
      });
    },
    _endChoose(choice) {
      if (choice === 'askDiscard') { this.cyc.endPrompt = 'confirmDiscard'; return; }
      if (choice === 'back') { this.cyc.endPrompt = 'main'; return; }
      const resolve = this.cyc._endResolve;
      this.cyc.endPrompt = null;
      this.cyc._endResolve = null;
      if (resolve) resolve(choice);
    },

    async _cyclingDiscardAndExit() {
      const sid = this.cyc.sessionId;
      this._stopCyclingPolling();
      this._stopGpsTracking();
      this._stopCyclingElapsed();
      this._stopWakeLock();
      try {
        // Cerramos primero para evitar dejar sesión active en BD
        await cyclingApi.end(sid, { duration_sec: this.cyc.elapsedSec || 0, distance_km: this.cyc.distance || 0 }).catch(() => {});
        await cyclingApi.deleteSession(sid);
        this.toast('🗑 Ruta descartada');
        this.haptic('warning');
      } catch (e) { alert('Error descartando: ' + e.message); }
      this.cyc.sub = 'menu';
      this.cyc.sessionId = null;
      this.cyc.active = null;
      this._destroyCyclingMap();
      await this.loadCyclingHistory().catch(() => {});
    },

    _startCyclingElapsed() {
      this._stopCyclingElapsed();
      this.cyc._elapsedHandle = setInterval(() => {
        const now = Date.now();
        const pausedNow = this.cyc.paused && this.cyc._pauseStartMs ? (now - this.cyc._pauseStartMs) : 0;
        const totalPaused = (this.cyc._pausedAccumMs || 0) + pausedNow;
        const sec = Math.max(0, Math.round((now - (this.cyc._startMs || now) - totalPaused) / 1000));
        this.cyc.elapsedSec = sec;
        this.cyc.elapsedFmt = this.formatSec(sec);
        if (this.cyc.distance && sec) {
          this.cyc.avgSpeed = Math.round((this.cyc.distance / (sec / 3600)) * 100) / 100;
        }
      }, 1000);
    },

    toggleCyclingPause() {
      if (!this.cyc.sessionId) return;
      if (this.cyc.paused) {
        // Reanudar: acumular el rato pausado y limpiar
        if (this.cyc._pauseStartMs) {
          this.cyc._pausedAccumMs = (this.cyc._pausedAccumMs || 0) + (Date.now() - this.cyc._pauseStartMs);
        }
        this.cyc._pauseStartMs = null;
        this.cyc.paused = false;
        // Buffer de GPS limpio para no medir "salto" tras pausa
        this.cyc._gpsBuffer = [];
      } else {
        this.cyc.paused = true;
        this.cyc._pauseStartMs = Date.now();
        this.cyc.speed = 0;
      }
      this.haptic('light');
    },
    _stopCyclingElapsed() {
      if (this.cyc._elapsedHandle) { clearInterval(this.cyc._elapsedHandle); this.cyc._elapsedHandle = null; }
    },

    // Polling LiveTrack: SOLO HR + extras (cadence, power, calories) que iPhone NO puede leer
    // Cycling no necesita polling: HR viene de Web Bluetooth (cuando esté conectado).
    // GPS viene del iPhone via geolocation watchPosition.
    _startCyclingPolling() {},
    _stopCyclingPolling() {},

    // GPS LOCAL del iPhone — tracking en tiempo real de posición/velocidad/altitud
    // (Web Geolocation API SÍ funciona en Safari iOS, lo que NO funciona es Web Bluetooth)
    _startGpsTracking() {
      this._stopGpsTracking();
      if (!navigator.geolocation) {
        this.toast('GPS no disponible en este dispositivo');
        return;
      }
      this.cyc._lastSavedMs = 0;
      this.cyc._gpsBuffer = [];
      this.cyc._gpsHandle = navigator.geolocation.watchPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const rawSpeed = pos.coords.speed; // m/s o null
          const altitude = pos.coords.altitude;
          const accuracy = pos.coords.accuracy;
          const tMs = pos.timestamp || Date.now();

          // ── Filtros de calidad ──
          // Rechaza lecturas con baja precisión (más estricto durante warmup)
          const inWarmup = this.cyc.countdown != null || tMs < (this.cyc._warmupUntilMs || 0);
          const accThresh = inWarmup ? 20 : 30;
          if (accuracy != null && accuracy > accThresh) return;

          // ── Buffer rodante de 6s ──
          const buf = this.cyc._gpsBuffer;
          // Outlier: si la velocidad implícita desde el último punto es > 80 km/h, rechaza
          if (buf.length) {
            const last = buf[buf.length - 1];
            const dKm = haversineKm(last.lat, last.lng, lat, lng);
            const dSec = (tMs - last.t) / 1000;
            if (dSec > 0) {
              const implicitKmh = (dKm / dSec) * 3600;
              if (implicitKmh > 80) return; // claramente GPS saltó: descarta
            }
          }
          buf.push({ t: tMs, lat, lng, rawSpeed, accuracy });
          const cutoff = tMs - 6000;
          while (buf.length && buf[0].t < cutoff) buf.shift();

          // Si estamos en countdown o warmup post-countdown: no actualices display
          // pero seguimos llenando el buffer para que GPS se estabilice.
          if (inWarmup) return;

          // ── Velocidad suavizada ──
          // 1) Velocidad robusta: media de haversine entre todos los puntos del buffer
          let smoothedKmh = null;
          if (buf.length >= 3) {
            let dKm = 0;
            for (let i = 1; i < buf.length; i++) {
              dKm += haversineKm(buf[i-1].lat, buf[i-1].lng, buf[i].lat, buf[i].lng);
            }
            const dSec = (buf[buf.length-1].t - buf[0].t) / 1000;
            if (dSec > 0) {
              const haversineKmh = (dKm / dSec) * 3600;
              // Mezcla con speed nativo del GPS si disponible (suele ser más estable)
              if (rawSpeed != null && rawSpeed >= 0) {
                const nativeKmh = rawSpeed * 3.6;
                smoothedKmh = (nativeKmh * 0.6 + haversineKmh * 0.4);
              } else {
                smoothedKmh = haversineKmh;
              }
            }
          } else if (rawSpeed != null && rawSpeed >= 0) {
            smoothedKmh = rawSpeed * 3.6;
          }
          if (smoothedKmh == null) return;
          // Umbral bajo: cuasi parado → 0
          if (smoothedKmh < 1.0) smoothedKmh = 0;
          // Cap superior sano para bici
          if (smoothedKmh > 80) smoothedKmh = 80;

          // 2) Filtro paso-bajo (suavizado exponencial). alpha bajo = más estable
          const alpha = 0.65; // 0.65*prev + 0.35*new
          const prev = this.cyc._lastDisplayedSpeed || 0;
          const filtered = prev * alpha + smoothedKmh * (1 - alpha);
          this.cyc._lastDisplayedSpeed = filtered;
          const speedKmh = Math.round(filtered * 100) / 100;

          // ── Detección de gap (blackout iOS/background) ──
          // Si la última lectura aceptada fue hace > 30s y tenemos un punto previo,
          // disparamos reconstrucción OSRM (en background, no bloquea el handler).
          const nowIso = new Date(tMs).toISOString();
          if (!this.cyc.paused && this.cyc._lastAcceptedTs && this.cyc._lastAcceptedLat != null) {
            const lastMs = new Date(this.cyc._lastAcceptedTs).getTime();
            const gapSec = (tMs - lastMs) / 1000;
            if (gapSec > GAP_THRESHOLD_SEC && !this.cyc.reconstructing) {
              this._handleGap({
                from: { lat: this.cyc._lastAcceptedLat, lng: this.cyc._lastAcceptedLng, ts: this.cyc._lastAcceptedTs },
                to:   { lat, lng, ts: nowIso },
                gapSec,
              });
            }
          }

          // Distancia (solo si NO pausado)
          if (!this.cyc.paused && this.cyc.lastLat != null) {
            const km = haversineKm(this.cyc.lastLat, this.cyc.lastLng, lat, lng);
            if (km < 0.5 && km > 0.001) this.cyc.distance += km;
          }
          this.cyc.lastLat = lat; this.cyc.lastLng = lng;
          this.cyc._lastAcceptedTs = nowIso;
          this.cyc._lastAcceptedLat = lat;
          this.cyc._lastAcceptedLng = lng;
          if (!this.cyc.paused) this.cyc.points.push([lat, lng]);
          this.cyc.speed = this.cyc.paused ? 0 : speedKmh;
          if (!this.cyc.paused && speedKmh > this.cyc.maxSpeed) this.cyc.maxSpeed = speedKmh;
          if (altitude != null) this.cyc.altitude = altitude;
          if (!this.cyc.paused) this._tickGhost(lat, lng);
          // Update mapa si está en pantalla
          this._updateCyclingMap(lat, lng);
          this._updateGhostMap();
          // Persistir cada 5s: SIEMPRE local primero, luego remoto best-effort
          const now = Date.now();
          if (!this.cyc._lastSavedMs || now - this.cyc._lastSavedMs > 5000) {
            this.cyc._lastSavedMs = now;
            const point = {
              session_id: this.cyc.sessionId,
              ts: new Date().toISOString(),
              lat, lng,
              speed_kmh: speedKmh,
              heart_rate: this.cyc.hr,
              distance_km: Math.round(this.cyc.distance * 1000) / 1000,
              altitude_m: altitude,
              cadence: this.cyc.cadence,
              power_w: this.cyc.power,
              calories: this.cyc.calories,
              accuracy_m: accuracy,
            };
            // 1) Local IDB siempre (sobrevive a desconexiones)
            cycLocalDB.addTrackpoint(point).catch(() => {});
            // 2) Remoto best-effort
            cyclingApi.trackpoint(this.cyc.sessionId, point).catch(() => {});
          }
        },
        (err) => {
          console.warn('GPS error:', err);
          if (err.code === 1) this.toast('Permiso GPS denegado');
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
      );
    },
    _stopGpsTracking() {
      if (this.cyc._gpsHandle != null) {
        try { navigator.geolocation.clearWatch(this.cyc._gpsHandle); } catch {}
        this.cyc._gpsHandle = null;
      }
    },

    // Sincroniza al backend trackpoints que queden pendientes en IDB
    async _syncPendingTrackpoints() {
      try {
        const pending = await cycLocalDB.pendingAll();
        if (!pending.length) return;
        // Agrupar por session_id
        const bySession = pending.reduce((acc, p) => {
          (acc[p.session_id] ||= []).push(p);
          return acc;
        }, {});
        for (const [sid, points] of Object.entries(bySession)) {
          try {
            await cyclingApi.trackpointsBatch(parseInt(sid, 10), points.map((p) => ({
              ts: p.ts, lat: p.lat, lng: p.lng,
              speed_kmh: p.speed_kmh, heart_rate: p.heart_rate,
              distance_km: p.distance_km, altitude_m: p.altitude_m,
              cadence: p.cadence, power_w: p.power_w, calories: p.calories,
              accuracy_m: p.accuracy_m,
            })));
            await cycLocalDB.markSynced(points.map((p) => p.id));
          } catch (e) { console.warn('batch sync', sid, e); }
        }
        await cycLocalDB.clearSyncedOlderThan(7);
      } catch (e) { console.warn('sync pending', e); }
    },

    _zoomFor(level) {
      // OSM zoom levels: 13≈40km · 15≈5km · 18≈200m
      return { far: 13, mid: 15, near: 18 }[level] || 15;
    },

    setMapZoom(level) {
      this.cyc.mapZoomLevel = level;
      if (this.cyc._map && this.cyc.lastLat != null) {
        this.cyc._autoFollow = true;
        this.cyc._map.setView([this.cyc.lastLat, this.cyc.lastLng], this._zoomFor(level), { animate: true });
      } else if (this.cyc._map) {
        this.cyc._map.setZoom(this._zoomFor(level));
      }
    },

    _initCyclingMap() {
      if (!window.L) {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(css);
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        s.onload = () => this._initCyclingMap();
        document.head.appendChild(s);
        return;
      }
      const el = document.getElementById('cyc-map');
      if (!el || this.cyc._map) {
        // Si ya existe pero el contenedor cambió, invalidamos tamaño
        if (this.cyc._map) setTimeout(() => { try { this.cyc._map.invalidateSize(); } catch {} }, 100);
        return;
      }
      const center = this.cyc.lastLat ? [this.cyc.lastLat, this.cyc.lastLng] : [40.4168, -3.7038];
      const zoom = this._zoomFor(this.cyc.mapZoomLevel);
      this.cyc._map = window.L.map(el, { zoomControl: false, attributionControl: false }).setView(center, zoom);
      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(this.cyc._map);
      this.cyc._polyline = window.L.polyline(this.cyc.points, { color: '#ff7a45', weight: 4, opacity: 0.9 }).addTo(this.cyc._map);
      if (this.cyc.lastLat) {
        this.cyc._marker = window.L.circleMarker([this.cyc.lastLat, this.cyc.lastLng], { radius: 8, color: '#fff', fillColor: '#ff7a45', fillOpacity: 1, weight: 3 }).addTo(this.cyc._map);
      }
      // Si el usuario arrastra el mapa, paramos auto-follow
      this.cyc._map.on('dragstart', () => { this.cyc._autoFollow = false; });
      // Si no tenemos posición todavía, intentar geolocation rápido
      if (!this.cyc.lastLat && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const lat = pos.coords.latitude, lng = pos.coords.longitude;
            this.cyc.lastLat = lat; this.cyc.lastLng = lng;
            if (this.cyc._map) this.cyc._map.setView([lat, lng], zoom);
            if (!this.cyc._marker) {
              this.cyc._marker = window.L.circleMarker([lat, lng], { radius: 8, color: '#fff', fillColor: '#ff7a45', fillOpacity: 1, weight: 3 }).addTo(this.cyc._map);
            }
          },
          () => {},
          { enableHighAccuracy: false, maximumAge: 60000, timeout: 5000 },
        );
      }
    },
    _updateCyclingMap(lat, lng) {
      if (!this.cyc._map || !window.L) return;
      try {
        this.cyc._polyline.setLatLngs(this.cyc.points);
        if (!this.cyc._marker) {
          this.cyc._marker = window.L.circleMarker([lat, lng], { radius: 8, color: '#fff', fillColor: '#ff7a45', fillOpacity: 1, weight: 3 }).addTo(this.cyc._map);
        } else {
          this.cyc._marker.setLatLng([lat, lng]);
        }
        if (this.cyc._autoFollow) this.cyc._map.panTo([lat, lng], { animate: true });
      } catch {}
    },
    _destroyCyclingMap() {
      if (this.cyc._map) { try { this.cyc._map.remove(); } catch {} this.cyc._map = null; this.cyc._polyline = null; this.cyc._marker = null; }
      if (this.cyc._ghostMap) { try { this.cyc._ghostMap.remove(); } catch {} this.cyc._ghostMap = null; this.cyc._ghostLayers = null; }
      if (this.cyc._blinkHandle) { clearInterval(this.cyc._blinkHandle); this.cyc._blinkHandle = null; }
    },

    // ── Mapa del panel GHOST ──
    // Independiente del mapa "ride/map" para no pelear por el mismo nodo DOM.
    _initGhostMap() {
      if (!window.L) {
        // Reusa el init del cycling map para inyectar leaflet, luego reintenta
        this._initCyclingMap();
        setTimeout(() => this._initGhostMap(), 500);
        return;
      }
      const el = document.getElementById('ghostMap');
      if (!el) return;
      if (this.cyc._ghostMap) {
        setTimeout(() => { try { this.cyc._ghostMap.invalidateSize(); } catch {} }, 100);
        this._updateGhostMap();
        return;
      }
      const center = this.cyc.lastLat ? [this.cyc.lastLat, this.cyc.lastLng] : [40.4168, -3.7038];
      this.cyc._ghostMap = window.L.map(el, { zoomControl: false, attributionControl: false }).setView(center, 16);
      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(this.cyc._ghostMap);
      this.cyc._ghostLayers = { segLine: null, segStart: null, segEnd: null, user: null, rivals: [] };
      setTimeout(() => { try { this.cyc._ghostMap.invalidateSize(); } catch {} }, 100);
      this._updateGhostMap();
    },

    _updateGhostMap() {
      const m = this.cyc._ghostMap;
      if (!m || !window.L) return;
      const layers = this.cyc._ghostLayers || (this.cyc._ghostLayers = {
        nearbyLines: [], segLine: null, segStart: null, segEnd: null,
        user: null, rivals: [],
      });

      const clear = (k) => { if (layers[k]) { try { m.removeLayer(layers[k]); } catch {} layers[k] = null; } };
      const clearArr = (k) => { for (const l of layers[k] || []) { try { m.removeLayer(l); } catch {} } layers[k] = []; };

      const fitPoints = [];

      // 1) Nearby segments (faded) — trazado real si lo tenemos, si no fallback a start-end
      clearArr('nearbyLines');
      const selectedId = this.cyc.selectedSegId;
      for (const ns of this.cyc.nearbySegments || []) {
        if (ns.id === selectedId) continue; // el seleccionado se pinta destacado debajo
        const pts = this._polylineFor(ns);
        if (!pts || pts.length < 2) continue;
        const line = window.L.polyline(pts, { color: '#7a8896', weight: 3, opacity: 0.45, dashArray: '4 3' }).addTo(m);
        layers.nearbyLines.push(line);
      }

      // 2) Segmento seleccionado (destacado) usa PR polyline cuando esté disponible
      const seg = this.ghostSelectedSegment;
      clear('segLine'); clear('segStart'); clear('segEnd');
      if (seg && seg.start_lat != null) {
        const pts = this._polylineFor(seg);
        if (pts && pts.length >= 2) {
          const insideThis = !!(this.cyc.insideSegments || []).find((s) => s.id === seg.id);
          layers.segLine = window.L.polyline(pts, {
            color: insideThis ? '#ff6b35' : '#6ea8ff',
            weight: 5,
            opacity: 0.9,
          }).addTo(m);
          fitPoints.push(...pts);
        }
        layers.segStart = window.L.circleMarker([seg.start_lat, seg.start_lng],
          { radius: 7, color: '#fff', fillColor: '#22c55e', fillOpacity: 1, weight: 2 }).addTo(m);
        layers.segEnd = window.L.circleMarker([seg.end_lat, seg.end_lng],
          { radius: 7, color: '#fff', fillColor: '#ef4444', fillOpacity: 1, weight: 2 }).addTo(m);
        if (!fitPoints.length) {
          fitPoints.push([seg.start_lat, seg.start_lng], [seg.end_lat, seg.end_lng]);
        }
      }

      // 3) Usuario
      if (this.cyc.lastLat != null) {
        if (!layers.user) {
          layers.user = window.L.circleMarker([this.cyc.lastLat, this.cyc.lastLng],
            { radius: 9, color: '#fff', fillColor: '#ff7a45', fillOpacity: 1, weight: 3 }).addTo(m);
        } else {
          layers.user.setLatLng([this.cyc.lastLat, this.cyc.lastLng]);
        }
        fitPoints.push([this.cyc.lastLat, this.cyc.lastLng]);
      }

      // 4) Rivales: en el segmento seleccionado, posición proporcional a elapsed/time_sec
      //    a lo largo de la polyline real (no línea recta).
      clearArr('rivals');
      const segPts = layers.segLine ? layers.segLine.getLatLngs() : [];
      if (this.cyc.activeSeg && seg && segPts.length >= 2) {
        const elapsed = Math.round((Date.now() - this.cyc.activeSeg._startMs) / 1000);
        for (const c of this.ghostCompetitors) {
          const frac = Math.min(1, Math.max(0, elapsed / c.time_sec));
          const pos = this._interpolateOnPolyline(segPts, frac);
          if (!pos) continue;
          const dot = window.L.circleMarker(pos,
            { radius: 7, color: '#fff', fillColor: c.deltaSec < 0 ? '#22c55e' : '#facc15', fillOpacity: 0.95, weight: 2 }).addTo(m);
          dot.bindTooltip(c.label, { permanent: false, direction: 'top' });
          layers.rivals.push(dot);
          fitPoints.push([pos[0], pos[1]]);
        }
      }

      // 5) Auto-fit reactivo: cuando estamos en aproximación o dentro de un segmento
      //    queremos ver a tú + segmento + rivales. Si solo hay usuario, vista cómoda.
      if (this.cyc._autoFollow !== false && fitPoints.length >= 2) {
        try { m.fitBounds(fitPoints, { padding: [40, 40], maxZoom: 17 }); } catch {}
      } else if (fitPoints.length === 1) {
        try { m.setView(fitPoints[0], 16); } catch {}
      }
    },

    // Devuelve la mejor polyline disponible para un segmento:
    // 1) pr_polyline del segGhost cacheado si es el seleccionado y existe,
    // 2) segment.polyline guardada (legacy),
    // 3) fallback a [start, end] (línea recta).
    _polylineFor(seg) {
      if (!seg) return null;
      // Si es el seleccionado y tenemos pr_polyline cacheada
      if (this.cyc.segGhost?.segment?.id === seg.id && Array.isArray(this.cyc.segGhost.pr_polyline)) {
        return this.cyc.segGhost.pr_polyline.map((p) => Array.isArray(p) ? [p[0], p[1]] : [p.lat, p.lng]);
      }
      // Si el segmento trae polyline propia
      if (Array.isArray(seg.polyline) && seg.polyline.length >= 2) {
        return seg.polyline.map((p) => Array.isArray(p) ? [p[0], p[1]] : [p.lat, p.lng]).filter((p) => p[0] != null);
      }
      if (typeof seg.polyline === 'string') {
        try {
          const arr = JSON.parse(seg.polyline);
          if (Array.isArray(arr) && arr.length >= 2) {
            return arr.map((p) => Array.isArray(p) ? [p[0], p[1]] : [p.lat, p.lng]).filter((p) => p[0] != null);
          }
        } catch {}
      }
      if (seg.start_lat != null && seg.end_lat != null) {
        return [[seg.start_lat, seg.start_lng], [seg.end_lat, seg.end_lng]];
      }
      return null;
    },

    // Distancia mínima (m) de un punto al trazado (polyline). Proyección
    // equirectangular local centrada en el punto: exacta a escala de decenas de metros.
    _distToPolylineM(lat, lng, pts) {
      if (!pts || pts.length < 2) return null;
      const R = 6371000, rad = Math.PI / 180;
      const cosLat = Math.cos(lat * rad);
      const toXY = (la, ln) => [(ln - lng) * rad * R * cosLat, (la - lat) * rad * R];
      const P = [0, 0]; // el punto de consulta es el origen
      let best = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (a[0] == null || b[0] == null) continue;
        const d = this._pointSegDist(P, toXY(a[0], a[1]), toXY(b[0], b[1]));
        if (d < best) best = d;
      }
      return best === Infinity ? null : best;
    },
    // Distancia de un punto p al segmento a–b (todo en metros locales XY).
    _pointSegDist(p, a, b) {
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const wx = p[0] - a[0], wy = p[1] - a[1];
      const len2 = vx * vx + vy * vy;
      let t = len2 ? (wx * vx + wy * vy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const cx = a[0] + t * vx, cy = a[1] + t * vy;
      const dx = p[0] - cx, dy = p[1] - cy;
      return Math.sqrt(dx * dx + dy * dy);
    },

    // Interpola un punto a lo largo de una polyline en fracción 0..1 del recorrido total.
    _interpolateOnPolyline(pts, frac) {
      if (!pts || pts.length < 2) return null;
      const toArr = (p) => Array.isArray(p) ? p : [p.lat, p.lng];
      let total = 0;
      const lens = [];
      for (let i = 1; i < pts.length; i++) {
        const a = toArr(pts[i - 1]), b = toArr(pts[i]);
        const d = haversineKm(a[0], a[1], b[0], b[1]);
        lens.push(d); total += d;
      }
      if (total === 0) return toArr(pts[0]);
      let target = total * frac;
      for (let i = 0; i < lens.length; i++) {
        if (target <= lens[i]) {
          const a = toArr(pts[i]), b = toArr(pts[i + 1]);
          const t = lens[i] === 0 ? 0 : target / lens[i];
          return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        }
        target -= lens[i];
      }
      return toArr(pts[pts.length - 1]);
    },
    _destroyRideDetailMap() {
      if (this._rideMap) { try { this._rideMap.remove(); } catch {} this._rideMap = null; }
    },
    _destroySegEditMap() {
      const e = this.cyc?.segEdit;
      if (!e) return;
      if (e._ro) { try { e._ro.disconnect(); } catch {} e._ro = null; }
      if (e._map) { try { e._map.remove(); } catch {} e._map = null; }
      e._markerStart = null; e._markerEnd = null;
    },

    async loadCyclingHistory() {
      try {
        const r = await cyclingApi.sessions(50);
        const sessions = (r.sessions || []).map((s) => ({ ...s, locality: null }));
        this.cyc.sessions = sessions;
        // Reverse geocode best-effort para mostrar localidad en el picker (cacheado en localStorage)
        for (const s of sessions) {
          if (s.start_lat != null && s.start_lng != null) {
            this._reverseGeocode(s.start_lat, s.start_lng).then((loc) => { s.locality = loc; }).catch(() => {});
          }
        }
      } catch (e) { console.warn(e); }
    },

    // Reverse geocoding con cache (Nominatim). Devuelve "Ciudad, País" o null.
    async _reverseGeocode(lat, lng) {
      const key = `geo:${lat.toFixed(3)},${lng.toFixed(3)}`;
      try {
        const cached = localStorage.getItem(key);
        if (cached) return cached;
      } catch {}
      try {
        // Throttle global: 1.1s entre llamadas (Nominatim rate limit)
        const now = Date.now();
        const since = now - (this._lastGeoMs || 0);
        if (since < 1100) await new Promise((r) => setTimeout(r, 1100 - since));
        this._lastGeoMs = Date.now();
        const r = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&zoom=12&accept-language=es&lat=${lat}&lon=${lng}`,
          { headers: { 'Accept': 'application/json' } },
        );
        if (!r.ok) return null;
        const j = await r.json();
        const a = j.address || {};
        const place = a.city || a.town || a.village || a.county || a.state || j.display_name?.split(',')[0] || null;
        if (place) {
          try { localStorage.setItem(key, place); } catch {}
        }
        return place;
      } catch (e) { return null; }
    },

    async openCyclingDetail(id, origin = 'history') {
      try {
        const [detail, attempts, stats, splits] = await Promise.all([
          cyclingApi.session(id),
          cyclingApi.sessionAttempts(id).catch(() => ({ attempts: [] })),
          cyclingApi.sessionStats(id).catch(() => null),
          cyclingApi.sessionSplits(id, 1).catch(() => ({ splits: [] })),
        ]);
        const tps = detail.trackpoints || [];
        detail._attempts = attempts.attempts || [];
        detail._reconstructed_count = tps.filter((p) => p.source === 'reconstructed').length;
        detail._stats = stats || null;
        detail._splits = splits?.splits || [];
        this.cyc.detail = detail;
        this.cyc.detailOrigin = origin;
        this.cyc.sub = 'detail';
        this.$nextTick(() => this._initRideDetailMap());
      } catch (e) { alert(e.message); }
    },
    // Sale del detalle de ruta respetando el origen: si entró desde el calendario
    // de Sport, vuelve a sportSub='menu'. Si entró desde el listado de rutas,
    // vuelve a cyc.sub='history'.
    closeCyclingDetail() {
      this._destroyRideDetailMap?.();
      const origin = this.cyc.detailOrigin || 'history';
      this.cyc.detail = null;
      this.cyc.detailOrigin = null;
      if (origin === 'calendar') {
        this.sportSub = 'menu';
      } else {
        this.cyc.sub = 'history';
      }
    },

    _initRideDetailMap() {
      const ensure = (cb) => {
        if (window.maplibregl) return cb();
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
        document.head.appendChild(css);
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
        s.onload = cb;
        document.head.appendChild(s);
      };
      ensure(() => {
        const tryInit = (attempt = 0) => {
          const el = document.getElementById('ride-detail-map');
          if (!el) { if (attempt < 20) return setTimeout(() => tryInit(attempt + 1), 80); return; }
          if (el.offsetWidth < 100 && attempt < 20) return setTimeout(() => tryInit(attempt + 1), 80);
          this._buildRideDetailMap(el);
        };
        tryInit();
      });
    },

    _buildRideDetailMap(el) {
      if (this._rideMap) { try { this._rideMap.remove(); } catch {} this._rideMap = null; }
      const tps = (this.cyc.detail?.trackpoints || []).filter((p) => p.lat != null && p.lng != null);
      if (!tps.length) { el.innerHTML = '<div style="padding:20px; color:#888">Sin datos GPS</div>'; return; }
      const coords = tps.map((p) => [p.lng, p.lat]);
      let minLng = coords[0][0], maxLng = coords[0][0];
      let minLat = coords[0][1], maxLat = coords[0][1];
      for (const c of coords) {
        if (c[0] < minLng) minLng = c[0]; if (c[0] > maxLng) maxLng = c[0];
        if (c[1] < minLat) minLat = c[1]; if (c[1] > maxLat) maxLat = c[1];
      }
      const map = new window.maplibregl.Map({
        container: el,
        style: {
          version: 8,
          sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19 } },
          layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
        },
        center: [(minLng+maxLng)/2, (minLat+maxLat)/2],
        zoom: 12, attributionControl: false,
      });
      map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      this._rideMap = map;
      map.on('load', () => {
        map.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } } });
        map.addLayer({ id: 'route', type: 'line', source: 'route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ff7a45', 'line-width': 4, 'line-opacity': 0.95 } });
        // Marcadores inicio + fin
        new window.maplibregl.Marker({ color: '#22c55e' }).setLngLat(coords[0]).addTo(map);
        new window.maplibregl.Marker({ color: '#ef4444' }).setLngLat(coords[coords.length-1]).addTo(map);
        map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 30, maxZoom: 15, duration: 0 });
      });
      const refit = () => { try { map.resize(); } catch {} };
      setTimeout(refit, 200);
      setTimeout(refit, 800);
    },

    // Analiza gaps de una ruta cerrada (post-producción · solo lectura)
    async analyzeRideGaps(rideId) {
      const detail = this.cyc.detail;
      if (!detail || detail.id !== rideId) return;
      detail._scanning = true;
      try {
        const tps = detail.trackpoints || [];
        detail._gaps = findGaps(tps, GAP_THRESHOLD_SEC);
      } finally {
        detail._scanning = false;
      }
    },

    // Reconstruye todos los gaps detectados y persiste los TPs virtuales
    async reconstructRideGaps(rideId) {
      const detail = this.cyc.detail;
      if (!detail || detail.id !== rideId) return;
      if (!detail._gaps?.length) await this.analyzeRideGaps(rideId);
      if (!detail._gaps?.length) { this.toast('Sin gaps que reconstruir'); return; }
      if (!confirm(`¿Reconstruir ${detail._gaps.length} gap(s) con OSRM?\n\nSe generarán trackpoints virtuales siguiendo caminos reales.`)) return;
      detail._reconstructing = true;
      detail._reconResult = null;
      try {
        const result = await reconstructSessionGaps(detail.trackpoints || [], {
          profile: 'cycling',
          onProgress: (i, total) => {
            this.toast(`Reconstruyendo ${i + 1}/${total}…`);
          },
          persistBatch: async (vts) => {
            await cyclingApi.trackpointsBatch(rideId, vts.map((p) => ({
              ts: p.ts, lat: p.lat, lng: p.lng,
              speed_kmh: p.speed_kmh, source: 'reconstructed',
            })));
          },
        });
        detail._reconResult = result;
        this.toast(`✓ ${result.gaps_filled}/${result.gaps_found} gaps · +${(result.distance_added_m/1000).toFixed(2)} km`);
        // Recarga el detalle para ver los nuevos puntos
        const fresh = await cyclingApi.session(rideId);
        if (fresh) {
          detail.trackpoints = fresh.trackpoints;
          detail._gaps = findGaps(fresh.trackpoints || [], GAP_THRESHOLD_SEC);
        }
      } catch (e) {
        alert('Reconstrucción falló: ' + e.message);
      } finally {
        detail._reconstructing = false;
      }
    },

    async deleteCyclingSession(id) {
      if (!confirm('¿Borrar esta ruta? Se perderán todos los trackpoints y los intentos de segmento asociados.')) return;
      try {
        await cyclingApi.deleteSession(id);
        this.cyc.sessions = (this.cyc.sessions || []).filter((s) => s.id !== id);
        this.toast('Ruta borrada');
        this.haptic('medium');
      } catch (e) { alert('No se pudo borrar: ' + e.message); }
    },

    // Ghost en vivo (v103): detecta aproximación, entrada y salida de MÚLTIPLES
    // segmentos simultáneamente. El usuario puede estar dentro de varios a la vez
    // (segmentos solapados). El selector se puebla con todos los activos (insideSegments)
    // y se desactiva si no estamos en ninguno.
    //
    //   nearbySegments → todos con start a <1km del usuario (referencia visual en mapa)
    //   insideSegments → en los que el usuario ha entrado (visited start y no end)
    //   approachSeg   → el más cercano de nearby, fuera de inside, a <APPROACH_M del inicio
    _tickGhost(lat, lng) {
      const segs = (this.cyc.segments || []).filter((s) => s.start_lat != null && s.end_lat != null);
      if (!segs.length) return;

      const ENTER_M = 35;       // entras a un segmento
      const EXIT_M = 35;        // sales del segmento (cerca de su end)
      const APPROACH_M = 150;   // alerta "te aproximas"
      const NEARBY_M = 1000;    // radio para mostrar en mapa
      // Off-route estilo Strava: desviación lateral del trazado del tramo.
      // Solo se aplica si el tramo tiene trazado REAL (>2 puntos); con el fallback
      // recto start→end no se detecta (una curva daría falsos positivos).
      // Requiere varias lecturas SEGUIDAS (no una sola mala) antes de anular el tramo.
      const OFF_ROUTE_M = 50;       // metros perpendiculares al trazado
      const OFF_ROUTE_CONFIRM = 4;  // lecturas consecutivas fuera para confirmar

      // 1) Distancias a start/end de cada segmento
      const withDist = segs.map((s) => ({
        seg: s,
        dStart: haversineKm(lat, lng, s.start_lat, s.start_lng) * 1000,
        dEnd: haversineKm(lat, lng, s.end_lat, s.end_lng) * 1000,
      }));

      // 2) Nearby (mostrar en mapa)
      this.cyc.nearbySegments = withDist
        .filter((x) => x.dStart <= NEARBY_M)
        .sort((a, b) => a.dStart - b.dStart)
        .map((x) => ({ ...x.seg, _distM: Math.round(x.dStart) }));

      // 3) Actualiza insideSegments — añade si dentro de ENTER_M, quita si dentro de EXIT_M del fin
      const prevInsideIds = new Set(this.cyc.insideSegments.map((s) => s.id));
      const stillInside = [];
      const newlyEntered = [];
      const exited = [];
      const abandoned = [];   // tramos anulados por desviación lateral (no cuenta como intento)

      // Mantener los que ya están dentro a menos que: (a) lleguen al fin, o
      // (b) se desvíen lateralmente del trazado de forma SOSTENIDA (off-route).
      for (const ins of this.cyc.insideSegments) {
        const d = withDist.find((x) => x.seg.id === ins.id);
        if (!d) continue;
        if (d.dEnd <= EXIT_M) {
          exited.push({ ...ins, _elapsed: Math.round((Date.now() - ins._enteredMs) / 1000) });
          continue;
        }
        // Off-route: distancia perpendicular al trazado REAL del tramo.
        const pathPts = this._polylineFor(d.seg);
        const hasRealPath = pathPts && pathPts.length > 2; // >2 ⇒ no es el fallback recto
        if (hasRealPath) {
          const dPath = this._distToPolylineM(lat, lng, pathPts);
          if (dPath != null && dPath > OFF_ROUTE_M) {
            ins._offRouteCount = (ins._offRouteCount || 0) + 1;
          } else {
            ins._offRouteCount = 0; // de vuelta al trazado: una lectura aislada no acumula
          }
          if (ins._offRouteCount >= OFF_ROUTE_CONFIRM) {
            abandoned.push(ins);
            // No volver a re-armar este tramo durante la ruta (evita flip-flop de avisos)
            if (!this.cyc._abandonedSegIds) this.cyc._abandonedSegIds = [];
            if (!this.cyc._abandonedSegIds.includes(ins.id)) this.cyc._abandonedSegIds.push(ins.id);
            continue;
          }
        }
        stillInside.push(ins);
      }

      // Detectar nuevas entradas
      const abandonedIds = this.cyc._abandonedSegIds || [];
      for (const x of withDist) {
        if (prevInsideIds.has(x.seg.id)) continue;
        if (abandonedIds.includes(x.seg.id)) continue; // ya anulado en esta ruta: no re-armar
        if (x.dStart <= ENTER_M) {
          const entry = {
            id: x.seg.id, name: x.seg.name,
            start_lat: x.seg.start_lat, start_lng: x.seg.start_lng,
            end_lat: x.seg.end_lat, end_lng: x.seg.end_lng,
            distance_m: x.seg.distance_m || null,
            pr_time_sec: x.seg.pr_time_sec || null,
            _enteredMs: Date.now(),
            _distAccum: 0,          // distancia recorrida por el camino desde la entrada
            _lastLat: null, _lastLng: null,
          };
          newlyEntered.push(entry);
          stillInside.push(entry);
        }
      }

      this.cyc.insideSegments = stillInside;

      // Progreso REAL: acumula la distancia recorrida por el camino desde la entrada
      // (punto a punto), para CADA tramo activo. NO usar la recta al inicio: en tramos
      // curvos/circulares esa recta engaña (cerca del final vuelves a acercarte al inicio).
      for (const ins of stillInside) {
        if (ins._lastLat != null && ins._lastLng != null) {
          ins._distAccum = (ins._distAccum || 0) + haversineKm(ins._lastLat, ins._lastLng, lat, lng) * 1000;
        }
        ins._lastLat = lat; ins._lastLng = lng;
      }

      // 4) Notificaciones de entrada/salida
      for (const e of newlyEntered) {
        this.toast('🏁 Entras en: ' + e.name);
        this.haptic('medium');
        // Si no había nada seleccionado o no estaba dentro, seleccionar este
        if (!this.cyc.selectedSegId || !stillInside.find((s) => s.id === this.cyc.selectedSegId)) {
          this.cyc.selectedSegId = e.id;
          this.loadSegmentGhostData(e.id).catch(() => {});
        }
      }
      for (const ex of exited) {
        let msg = `🏁 Fin ${ex.name}: ${this.formatSec(ex._elapsed)}`;
        if (ex.pr_time_sec) {
          const d = ex._elapsed - ex.pr_time_sec;
          msg += d < 0 ? ` 🏆 PR (−${this.formatSec(-d)})` : ` (+${this.formatSec(d)})`;
        }
        this.toast(msg);
        this.haptic('success');
        // Si era el seleccionado, mover a otro inside (si existe)
        if (this.cyc.selectedSegId === ex.id) {
          const next = stillInside[0];
          this.cyc.selectedSegId = next?.id || null;
          if (next) this.loadSegmentGhostData(next.id).catch(() => {});
          else this.cyc.segGhost = null;
        }
      }
      // Tramos anulados por desviación: NO cuentan como intento (no se registra tiempo)
      for (const ab of abandoned) {
        this.toast('↩️ Te has desviado de ' + ab.name + ' · tramo anulado');
        this.haptic('error');
        if (this.cyc.selectedSegId === ab.id) {
          const next = stillInside[0];
          this.cyc.selectedSegId = next?.id || null;
          if (next) this.loadSegmentGhostData(next.id).catch(() => {});
          else this.cyc.segGhost = null;
        }
      }

      // 5) Mirror al "activeSeg" (segmento mostrado en panel) - útil para getters legacy
      const sel = stillInside.find((s) => s.id === this.cyc.selectedSegId);
      if (sel) {
        // Actualiza elapsed/delta/dist del seleccionado
        const elapsed = Math.round((Date.now() - sel._enteredMs) / 1000);
        const totalM = sel.distance_m || Math.max(1, sel._distAccum || 0);
        this.cyc.activeSeg = { ...sel, _startMs: sel._enteredMs };
        this.cyc.ghostElapsedFmt = this.formatSec(elapsed);
        this.cyc.ghostDeltaSec = sel.pr_time_sec ? elapsed - sel.pr_time_sec : null;
        this.cyc.ghostDistInSeg = Math.min(totalM, sel._distAccum || 0);
      } else {
        this.cyc.activeSeg = null;
        this.cyc.ghostDeltaSec = null;
        this.cyc.ghostDistInSeg = 0;
        this.cyc.ghostElapsedFmt = '';
      }

      // 6) Aproximación: el más cercano de los nearby que NO está inside, <APPROACH_M
      const insideIds = new Set(stillInside.map((s) => s.id));
      const approachCandidates = withDist
        .filter((x) => !insideIds.has(x.seg.id) && x.dStart <= APPROACH_M)
        .sort((a, b) => (a.seg.distance_m || 0) - (b.seg.distance_m || 0));
      const approach = approachCandidates[0] || null;
      if (approach) {
        const wasNew = !this.cyc.approachSeg || this.cyc.approachSeg.id !== approach.seg.id;
        this.cyc.approachSeg = { id: approach.seg.id, name: approach.seg.name, dist_m: Math.round(approach.dStart) };
        this.cyc.approachDistM = Math.round(approach.dStart);
        if (wasNew) {
          this.toast('⚠ Aproximándose: ' + approach.seg.name);
          this.haptic('light');
          // Precarga ghost data del que se aproxima para que el mapa lo tenga listo
          this.loadSegmentGhostData(approach.seg.id).catch(() => {});
        }
      } else {
        this.cyc.approachSeg = null;
        this.cyc.approachDistM = null;
      }

      // 7) Blink icono ghost mientras estamos dentro de ≥1 segmento
      if (stillInside.length && !this.cyc._blinkHandle) {
        this.cyc._blinkHandle = setInterval(() => { this.cyc.ghostBlinkOn = !this.cyc.ghostBlinkOn; }, 600);
      } else if (!stillInside.length && this.cyc._blinkHandle) {
        clearInterval(this.cyc._blinkHandle);
        this.cyc._blinkHandle = null;
        this.cyc.ghostBlinkOn = false;
      }
    },

    async loadSegmentGhostData(segId) {
      if (!segId) return;
      try {
        const r = await cyclingApi.segmentGhost(segId);
        this.cyc.segGhost = r;
        // Refresca mapa para que pinte la polyline real del PR al llegar
        this._updateGhostMap();
      } catch (e) { console.warn('segmentGhost', e); }
    },

    // ── Selector ghost panel ──
    // Cambia de tramo seleccionado. Soporta tramos solapados (uno dentro de otro):
    // refleja el nuevo de inmediato y recarga sus rivales sin esperar al próximo tick GPS.
    selectGhostSegment(segId) {
      this.cyc.selectedSegId = segId;
      this.cyc.segPickerOpen = false;
      this.loadSegmentGhostData(segId).catch(() => {});
      // Feedback inmediato: si estoy dentro del tramo, reflejo elapsed/delta ya.
      const sel = (this.cyc.insideSegments || []).find((s) => s.id === segId);
      if (sel) {
        const elapsed = Math.round((Date.now() - sel._enteredMs) / 1000);
        this.cyc.activeSeg = { ...sel, _startMs: sel._enteredMs };
        this.cyc.ghostElapsedFmt = this.formatSec(elapsed);
        this.cyc.ghostDeltaSec = sel.pr_time_sec ? elapsed - sel.pr_time_sec : null;
        // ghostDistInSeg se recalcula con la próxima posición GPS (necesita lat/lng).
      }
    },
    // Formatea un delta de tiempo de segmento: <60s → "32s", si no → "1:03".
    // Redondea (los delta son float) para evitar números malformados.
    fmtGhostDelta(sec) {
      const r = Math.round(Math.abs(Number(sec) || 0));
      if (r < 60) return r + 's';
      const m = Math.floor(r / 60), s = r % 60;
      return m + ':' + String(s).padStart(2, '0');
    },
    get ghostSelectedSegment() {
      const id = this.cyc.selectedSegId;
      if (!id) return null;
      return (this.cyc.segments || []).find((s) => s.id === id) || null;
    },
    // Selector: SÓLO se puebla con segmentos en los que estamos dentro ahora mismo.
    // Si no hay ninguno, está vacío y se desactiva el selector visualmente.
    get ghostSelectorOptions() {
      return (this.cyc.insideSegments || []).map((s) => ({
        id: s.id,
        name: s.name,
        distance_m: s.distance_m,
      }));
    },
    get ghostInsideCount() { return (this.cyc.insideSegments || []).length; },
    get ghostHasInside() { return this.ghostInsideCount > 0; },
    // Progreso 0..1 dentro del segmento activo (basado en distancia)
    get ghostProgressPct() {
      const a = this.cyc.activeSeg;
      if (!a || !a.distance_m) return 0;
      return Math.min(100, Math.max(0, (this.cyc.ghostDistInSeg / a.distance_m) * 100));
    },
    // Toggle del mapa del panel ghost (oculto por defecto)
    toggleGhostMap() {
      this.cyc.ghostMapVisible = !this.cyc.ghostMapVisible;
      if (this.cyc.ghostMapVisible) this.$nextTick?.(() => this._initGhostMap());
    },

    // Posición vertical de YO en el pentagrama (% desde arriba).
    // - Si soy el primero (todos por detrás) → arriba (15%).
    // - Si soy el último (todos por delante) → abajo (85%).
    // - Si estoy en medio del pelotón → 50%.
    get ghostMyY() {
      const rivals = this.ghostCompetitors;
      if (!rivals.length) return 50;
      // Proporción de rivales por delante (0 = nadie delante → soy 1º → arriba;
      // 1 = todos delante → soy último → abajo). Usa toda la altura útil [12..88].
      const ahead = rivals.filter((r) => r.deltaSec > 0).length;
      const frac = ahead / rivals.length;
      return Math.round(12 + frac * 76);
    },

    // Ventana del pentagrama: ±3 min. Rivales fuera de ventana no se pintan (van a
    // las flechas de overflow). delta>0 → me llevan ventaja → arriba (top menor).
    get ghostStaffWindowS() { return 180; },
    get ghostCompetitorsVertical() {
      const myY = this.ghostMyY;
      const W = this.ghostStaffWindowS;
      const LANE_X = [20, 40, 60, 80]; // 4 carriles
      return this.ghostCompetitors
        .filter((c) => Math.abs(c.deltaSec) <= W)
        .map((c, i) => {
          const offset = Math.max(-1, Math.min(1, c.deltaSec / W));
          const y = Math.max(6, Math.min(94, myY - offset * 42));
          const laneIdx = (Math.abs(Math.round(c.id || i)) % LANE_X.length);
          return {
            ...c,
            y,
            x: LANE_X[laneIdx],
            dir: c.deltaSec > 0 ? 'ahead' : 'behind',
          };
        });
    },
    // Rivales fuera de la ventana de ±3 min (para las flechas de overflow).
    get ghostBeyondAhead() {
      const W = this.ghostStaffWindowS;
      return this.ghostCompetitors.filter((c) => c.deltaSec > W).length;
    },
    get ghostBeyondBehind() {
      const W = this.ghostStaffWindowS;
      return this.ghostCompetitors.filter((c) => c.deltaSec < -W).length;
    },
    // Mi posición en el tramo (1 = cabeza). Rivales por delante + 1.
    get ghostMyRank() {
      return this.ghostCompetitors.filter((c) => c.deltaSec > 0).length + 1;
    },
    // Distancia recorrida dentro del tramo, formateada (m hasta 1 km, luego km).
    get ghostDistInSegFmt() {
      const m = this.cyc.ghostDistInSeg || 0;
      return m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m';
    },
    // Segundos estimados hasta la meta del tramo (dist restante / velocidad actual).
    get ghostSecToFinish() {
      const a = this.cyc.activeSeg;
      if (!a || !a.distance_m) return null;
      const remainM = a.distance_m - (this.cyc.ghostDistInSeg || 0);
      const sp = this.cyc.speed || 0; // km/h
      if (remainM <= 0) return 0;
      if (sp < 1) return null; // parado: no estimamos
      return remainM / (sp / 3.6);
    },
    get ghostNearFinish() {
      const s = this.ghostSecToFinish;
      return s != null && s >= 0 && s <= 30;
    },

    // El rival inmediatamente por delante (delta>0 más pequeño).
    // Devuelve null si no hay ninguno delante.
    get ghostNextAhead() {
      const ahead = this.ghostCompetitors.filter((c) => c.deltaSec > 0);
      if (!ahead.length) return null;
      ahead.sort((a, b) => a.deltaSec - b.deltaSec);
      return ahead[0];
    },
    // El rival inmediatamente por detrás (delta<0 más cercano a 0).
    get ghostNextBehind() {
      const behind = this.ghostCompetitors.filter((c) => c.deltaSec < 0);
      if (!behind.length) return null;
      behind.sort((a, b) => b.deltaSec - a.deltaSec);
      return behind[0];
    },

    // Posiciones de competidores en la línea horizontal (ventana ±60s alrededor del usuario)
    // Devuelve [{ id, name, deltaSec, pctX }]: pctX = 50 + (deltaSec/60)*50, clamp [0,100]
    get ghostCompetitors() {
      const a = this.cyc.activeSeg;
      const data = this.cyc.segGhost;
      if (!a || !data?.attempts) return [];
      const elapsed = Math.round((Date.now() - a._startMs) / 1000);
      const myProgress = a.distance_m ? this.cyc.ghostDistInSeg / a.distance_m : 0;
      const WINDOW = 60;
      return data.attempts.map((att) => {
        // Donde estaría ese rival en ESTE instante, si recorre el segmento de forma uniforme:
        // su progreso(t) = elapsed / time_sec. Pero queremos la diferencia DE TIEMPO en mi
        // progreso actual: ¿en qué segundo de su attempt él estaría en mi progreso?
        const tAtMyProgress = att.time_sec * myProgress;
        const deltaSec = elapsed - tAtMyProgress;
        // deltaSec > 0  → yo voy MÁS LENTO que él en este punto (él me lleva ventaja)
        // deltaSec < 0  → yo voy MÁS RÁPIDO (le llevo ventaja)
        const pctX = 50 + Math.max(-1, Math.min(1, deltaSec / WINDOW)) * 50;
        return {
          id: att.id,
          label: att.is_pr ? '🏆 PR' : (att.session_name || 'Ruta ' + att.session_id),
          deltaSec,
          pctX,
          time_sec: att.time_sec,
        };
      });
    },

    // ── SEGMENTOS ──
    async openSegmentsView() {
      this.cyc.sub = 'segments';
      // Carga ambos en paralelo: segmentos existentes + rutas para crear nuevos
      this.loadSegments().catch(() => {});
      this.loadCyclingHistory().catch(() => {});
    },

    async loadSegments() {
      try {
        const r = await cyclingApi.segments();
        this.cyc.segments = r.segments || [];
      } catch (e) { console.warn('segments', e); }
    },

    startEditSegmentName(seg) {
      seg._editing = true;
      seg._origName = seg.name;
    },
    async saveSegmentName(seg) {
      const name = (seg.name || '').trim() || 'Segmento';
      seg.name = name;
      seg._editing = false;
      try {
        await cyclingApi.updateSegmentName(seg.id, name);
        this.toast('Nombre actualizado');
      } catch (e) { alert('No se pudo guardar: ' + e.message); seg.name = seg._origName; }
    },

    async startEditSessionName() {
      this.cyc.detail._editingName = true;
      this.cyc.detail._origName = this.cyc.detail.name;
    },
    async saveSessionName() {
      const d = this.cyc.detail;
      const name = (d.name || '').trim();
      d._editingName = false;
      try {
        await cyclingApi.updateSessionName(d.id, name || null);
        // sync en la lista
        const row = (this.cyc.sessions || []).find((s) => s.id === d.id);
        if (row) row.name = name || null;
        this.toast('Nombre actualizado');
      } catch (e) { alert('No se pudo guardar: ' + e.message); d.name = d._origName; }
    },

    async deleteSegment(id) {
      if (!confirm('¿Borrar este segmento y todos sus intentos?')) return;
      try {
        await cyclingApi.deleteSegment(id);
        await this.loadSegments();
      } catch (e) { alert('No se pudo borrar: ' + e.message); }
    },

    async openSegmentEditor(rideId) {
      try {
        const ride = await cyclingApi.session(rideId);
        if (!ride?.trackpoints?.length) { alert('Esta ruta no tiene trackpoints.'); return; }
        this.cyc.segEdit.ride = ride;
        this.cyc.segEdit.start = null;
        this.cyc.segEdit.end = null;
        this.cyc.segEdit.pathPts = null;
        // En modo edición conservamos el nombre; en creación empezamos vacío.
        if (!this.cyc.segEdit.editSegId) this.cyc.segEdit.name = '';
        this.cyc.sub = 'segment-edit';
        this.$nextTick(() => this._initSegEditMap());
      } catch (e) { alert(e.message); }
    },

    _initSegEditMap() {
      const ensureMapLibre = (cb) => {
        if (window.maplibregl) return cb();
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
        document.head.appendChild(css);
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
        s.onload = cb;
        document.head.appendChild(s);
      };
      ensureMapLibre(() => {
        const tryInit = (attempt = 0) => {
          const el = document.getElementById('seg-edit-map');
          if (!el) { if (attempt < 20) return setTimeout(() => tryInit(attempt + 1), 80); return; }
          const w = el.offsetWidth, h = el.offsetHeight;
          if ((w < 100 || h < 100) && attempt < 30) {
            return setTimeout(() => tryInit(attempt + 1), 80);
          }
          this._buildSegEditMap(el);
        };
        tryInit();
      });
    },

    _buildSegEditMap(el) {
      const e = this.cyc.segEdit;
      if (e._map) { try { e._map.remove(); } catch {} e._map = null; }
      if (e._ro) { try { e._ro.disconnect(); } catch {} e._ro = null; }

      const ride = e.ride;
      const tps = (ride?.trackpoints || []).filter((p) => p.lat != null && p.lng != null);
      if (!tps.length) {
        el.innerHTML = '<div style="padding:20px; color:#888">Esta ruta no tiene puntos GPS.</div>';
        return;
      }
      const coords = tps.map((p) => [p.lng, p.lat]); // MapLibre usa [lng, lat]

      // Calcula bounds inicial
      let minLng = coords[0][0], maxLng = coords[0][0];
      let minLat = coords[0][1], maxLat = coords[0][1];
      for (const c of coords) {
        if (c[0] < minLng) minLng = c[0]; if (c[0] > maxLng) maxLng = c[0];
        if (c[1] < minLat) minLat = c[1]; if (c[1] > maxLat) maxLat = c[1];
      }

      const map = new window.maplibregl.Map({
        container: el,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
              tileSize: 256,
              attribution: '© OpenStreetMap contributors',
              maxzoom: 19,
            },
          },
          layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
        },
        center: [(minLng+maxLng)/2, (minLat+maxLat)/2],
        zoom: 13,
        attributionControl: false,
      });
      map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), 'top-right');

      e._map = map;
      e._markerStart = null;
      e._markerEnd = null;

      map.on('load', () => {
        // Capa ruta completa
        map.addSource('route', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } },
        });
        map.addLayer({
          id: 'route',
          type: 'line',
          source: 'route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ff7a45', 'line-width': 4, 'line-opacity': 0.95 },
        });
        // Capa resaltada (segmento entre start y end). Inicialmente vacía.
        map.addSource('seg-highlight', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } },
        });
        map.addLayer({
          id: 'seg-highlight',
          type: 'line',
          source: 'seg-highlight',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#facc15', 'line-width': 7, 'line-opacity': 0.95 },
        });
        // Encuadra toda la ruta
        map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 40, maxZoom: 16, duration: 0 });
      });

      // Click en mapa: solo si markingMode activo
      map.on('click', (ev) => {
        if (!e.markingMode) return;
        const snapped = this._snapToPolyline(ev.lngLat.lat, ev.lngLat.lng);
        if (e.markingMode === 'start') this._placeStart(snapped);
        else if (e.markingMode === 'end') this._placeEnd(snapped);
        e.markingMode = null;
      });

      // Resize observer para repintar correctamente
      if (window.ResizeObserver) {
        const ro = new ResizeObserver(() => { try { map.resize(); } catch {} });
        ro.observe(el);
        e._ro = ro;
      }
      // Múltiples resize tras render
      setTimeout(() => map.resize(), 200);
      setTimeout(() => map.resize(), 800);
    },

    // Snap a punto más cercano de la polyline (lat, lng)
    _snapToPolyline(lat, lng) {
      const tps = (this.cyc.segEdit.ride?.trackpoints || []).filter((p) => p.lat != null && p.lng != null);
      if (!tps.length) return { lat, lng };
      let best = tps[0], bd = Infinity;
      for (const p of tps) {
        const d = (p.lat - lat) ** 2 + (p.lng - lng) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      return { lat: best.lat, lng: best.lng };
    },

    toggleMarkingMode(which) {
      const e = this.cyc.segEdit;
      e.markingMode = e.markingMode === which ? null : which;
      const map = e._map;
      if (map) {
        map.getCanvas().style.cursor = e.markingMode ? 'crosshair' : '';
      }
    },

    _placeStart({ lat, lng }) {
      const e = this.cyc.segEdit;
      const map = e._map;
      e.start = [lat, lng];
      if (e._markerStart) e._markerStart.remove();
      e._markerStart = new window.maplibregl.Marker({ color: '#22c55e' })
        .setLngLat([lng, lat]).addTo(map);
      this.haptic('light');
      this._updateSegHighlight();
    },

    _placeEnd({ lat, lng }) {
      const e = this.cyc.segEdit;
      const map = e._map;
      e.end = [lat, lng];
      if (e._markerEnd) e._markerEnd.remove();
      e._markerEnd = new window.maplibregl.Marker({ color: '#ef4444' })
        .setLngLat([lng, lat]).addTo(map);
      this.haptic('light');
      this._updateSegHighlight();
    },

    _updateSegHighlight() {
      const e = this.cyc.segEdit;
      const map = e._map;
      if (!map || !e.start || !e.end) return;
      const tps = (e.ride?.trackpoints || []).filter((p) => p.lat != null && p.lng != null);
      const findIdx = (ll) => {
        let bi = 0, bd = Infinity;
        for (let i = 0; i < tps.length; i++) {
          const d = (tps[i].lat - ll[0]) ** 2 + (tps[i].lng - ll[1]) ** 2;
          if (d < bd) { bd = d; bi = i; }
        }
        return bi;
      };
      const iS = findIdx(e.start);
      const iE = findIdx(e.end);
      const a = Math.min(iS, iE), b = Math.max(iS, iE);
      const slice = tps.slice(a, b + 1);
      let distM = 0, eleGain = 0;
      for (let i = 1; i < slice.length; i++) {
        distM += haversineKm(slice[i-1].lat, slice[i-1].lng, slice[i].lat, slice[i].lng) * 1000;
        if (slice[i].altitude_m != null && slice[i-1].altitude_m != null) {
          const d = slice[i].altitude_m - slice[i-1].altitude_m;
          if (d > 0) eleGain += d;
        }
      }
      e.distance_m = Math.round(distM);
      e.ele_gain_m = Math.round(eleGain);
      // Guarda el trazado real (tramo de la ruta) para persistirlo como polyline del segmento.
      e.pathPts = slice.map((p) => [p.lat, p.lng]);
      // Actualiza source resaltada
      const src = map.getSource('seg-highlight');
      if (src) {
        src.setData({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: slice.map((p) => [p.lng, p.lat]) },
        });
      }
    },

    resetSegmentEditor() {
      const e = this.cyc.segEdit;
      const map = e._map;
      if (e._markerStart) { e._markerStart.remove(); e._markerStart = null; }
      if (e._markerEnd) { e._markerEnd.remove(); e._markerEnd = null; }
      if (map?.getSource('seg-highlight')) {
        map.getSource('seg-highlight').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] } });
      }
      e.start = null; e.end = null;
      e.distance_m = null; e.ele_gain_m = null;
      e.pathPts = null;
      e.markingMode = null;
      if (map) map.getCanvas().style.cursor = '';
    },

    async saveSegment() {
      const e = this.cyc.segEdit;
      if (!e.start || !e.end || !e.name?.trim()) return;
      e.saving = true;
      try {
        const geo = {
          start_lat: e.start[0], start_lng: e.start[1],
          end_lat: e.end[0], end_lng: e.end[1],
          distance_m: e.distance_m || null,
          polyline: e.pathPts && e.pathPts.length >= 2 ? e.pathPts : null, // trazado real (curva, no recta)
        };
        let result, seg;
        if (e.editSegId) {
          // Rehacer trazado de un segmento existente: actualiza geometría + recalcula intentos.
          await cyclingApi.updateSegmentName(e.editSegId, e.name.trim());
          result = await cyclingApi.updateSegmentGeometry(e.editSegId, geo);
          seg = result.segment;
          this.toast(`Trazado actualizado · ${result.ranking?.length || 0} pasadas recalculadas`);
        } else {
          seg = await cyclingApi.createSegment({ name: e.name.trim(), source: 'manual_post', ...geo });
          // Backfill: escanea todas las rutas pasadas y construye el ranking
          result = await cyclingApi.backfillSegment(seg.id);
          this.toast(`Segmento creado · ${result.ranking?.length || 0} pasadas detectadas`);
        }
        this.cyc.lastSegment = result.segment || seg;
        this.cyc.lastRanking = result.ranking || [];
        e.editSegId = null;
        await this.loadSegments();
        this.cyc.sub = 'segment-ranking';
      } catch (err) {
        alert('No se pudo guardar: ' + err.message);
      } finally {
        e.saving = false;
      }
    },

    formatKm(km) { return (Math.round((km || 0) * 100) / 100).toFixed(2); },

    toast(msg) {
      const el = document.createElement('div');
      el.className = 'toast'; el.textContent = msg;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 1800);
    },
  };
}

window.app = appComponent;

// Versión deployada (incrementar al hacer deploy)
window.APP_VERSION = {
  version: 'v130',
  builtAt: '2026-07-13T10:00:00Z',
};

// Directiva Alpine para number count-up: x-num="value"
window.alpineDirectives = function (Alpine) {
  Alpine.directive('num', (el, { expression }, { evaluate, effect }) => {
    let last = 0;
    effect(() => {
      const target = Math.round(Number(evaluate(expression)) || 0);
      if (target === last) return;
      const start = last;
      const dur = 500;
      const t0 = performance.now();
      const step = (t) => {
        const p = Math.min(1, (t - t0) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const v = Math.round(start + (target - start) * eased);
        el.textContent = v.toLocaleString('es-ES');
        if (p < 1) requestAnimationFrame(step);
        else last = target;
      };
      requestAnimationFrame(step);
    });
  });
};
document.addEventListener('alpine:init', () => {
  if (window.alpineDirectives) window.alpineDirectives(window.Alpine);
});

(function loadAlpine() {
  if (window.Alpine) return;
  // Alpine es CRÍTICO: sin él la app no arranca. Servimos una copia LOCAL
  // (mismo origen → cacheable por el SW, sin depender de unpkg). Si por lo que
  // sea faltara, caemos al CDN como último recurso.
  const local = '/js/vendor/alpine-3.13.10.min.js';
  const cdn = 'https://unpkg.com/alpinejs@3.13.10/dist/cdn.min.js';
  const inject = (src, isFallback) => {
    const s = document.createElement('script');
    s.src = src;
    s.defer = true;
    if (!isFallback) s.onerror = () => { if (!window.Alpine) inject(cdn, true); };
    document.head.appendChild(s);
  };
  inject(local, false);
})();
