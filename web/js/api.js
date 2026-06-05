// Cliente HTTP. Bearer token desde localStorage.

const TOKEN_KEY = 'rjj_token';

export function getToken() { return localStorage.getItem(TOKEN_KEY); }
export function setToken(t) { localStorage.setItem(TOKEN_KEY, t); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }

export function makeApi(baseUrl) {
  async function call(path, opts = {}) {
    const token = getToken();
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(baseUrl + path, { ...opts, headers });
    const text = await res.text();
    let body;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      // Sesión inválida/caducada: limpia y avisa a la app para mostrar login.
      clearToken();
      window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    }
    if (!res.ok) throw new Error(typeof body === 'string' ? body : (body?.error || res.statusText));
    return body;
  }
  return {
    health: () => call('/api/health'),
    // Auth multiusuario
    guest: () => call('/api/auth/guest', { method: 'POST' }),
    signup: (email, password, display_name) => call('/api/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, display_name }) }),
    claim: (email, password, display_name) => call('/api/auth/claim', { method: 'POST', body: JSON.stringify({ email, password, display_name }) }),
    login: (email, password) => call('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
    logout: () => call('/api/auth/logout', { method: 'POST' }),
    me: () => call('/api/auth/me'),
    version: () => call('/api/version'),
    getProfile: () => call('/api/profile'),
    saveProfile: (p) => call('/api/profile', { method: 'POST', body: JSON.stringify(p) }),
    saveGarminCreds: (email, password) => call('/api/garmin/credentials', { method: 'POST', body: JSON.stringify({ email, password }) }),
    syncGarmin: () => call('/api/garmin/sync', { method: 'POST' }),
    listMeals: () => call('/api/meals'),
    parseMeal: (text) => call('/api/meals/parse', { method: 'POST', body: JSON.stringify({ text }) }),
    analyzeMeal: ({ image, text }) => call('/api/meals/analyze', { method: 'POST', body: JSON.stringify({ image, text }) }),
    analyzePhoto: (image) => call('/api/meals/photo', { method: 'POST', body: JSON.stringify({ image }) }),
    addMeal: (m) => call('/api/meals', { method: 'POST', body: JSON.stringify(m) }),
    captureMeal: ({ image, text }) => call('/api/meals/capture', { method: 'POST', body: JSON.stringify({ image, text }) }),
    coachSuggest: ({ images, context_text }) => call('/api/nutrition/coach-suggest', { method: 'POST', body: JSON.stringify({ images, context_text }) }),
    retryMeal: (id) => call(`/api/meals/${id}/retry`, { method: 'POST' }),
    refineMeal: (id, { text, eaten_at }) => call(`/api/meals/${id}/refine`, { method: 'POST', body: JSON.stringify({ text, eaten_at }) }),
    editMeal: (id, fields) => call(`/api/meals/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
    deleteMeal: (id) => call(`/api/meals/${id}`, { method: 'DELETE' }),
    nutritionEvaluations: (n = 6) => call(`/api/nutrition/evaluations?n=${n}`),
    nutritionEvaluate: (days = 7) => call('/api/nutrition/evaluate', { method: 'POST', body: JSON.stringify({ days }) }),
    stats: (n = 30) => call(`/api/stats/days?n=${n}`),
    upsertDaily: (d) => call('/api/daily', { method: 'POST', body: JSON.stringify(d) }),
    listWorkouts: () => call('/api/workouts'),
    addWorkout: (w) => call('/api/workouts', { method: 'POST', body: JSON.stringify(w) }),
    listBody: () => call('/api/body'),
    addBody: (b) => call('/api/body', { method: 'POST', body: JSON.stringify(b) }),
    editBody: (id, fields) => call(`/api/body/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
    deleteBody: (id) => call(`/api/body/${id}`, { method: 'DELETE' }),
    today: () => call('/api/today'),
    coachChat: (message) => call('/api/coach/chat', { method: 'POST', body: JSON.stringify({ message }) }),
    coachCheck: () => call('/api/coach/check', { method: 'POST' }),
    pushSubscribe: (sub) => call('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
    pushTest: () => call('/api/push/test', { method: 'POST' }),
    // Gym
    gymPrograms: () => call('/api/gym/programs'),
    gymActive: () => call('/api/gym/active'),
    gymSelect: (data) => call('/api/gym/select', { method: 'POST', body: JSON.stringify(data) }),
    gymCalendar: (month) => call(`/api/gym/calendar?month=${month}`),
    gymMuscleState: () => call('/api/gym/muscle-state'),
    gymStart: (data) => call('/api/gym/session/start', { method: 'POST', body: JSON.stringify(data) }),
    gymEnd: (data) => call('/api/gym/session/end', { method: 'POST', body: JSON.stringify(data) }),
    gymSet: (data) => call('/api/gym/set', { method: 'POST', body: JSON.stringify(data) }),
    gymEvent: (data) => call('/api/gym/event', { method: 'POST', body: JSON.stringify(data) }),
    gymDeleteSessionsByDate: (date) => call(`/api/gym/sessions?date=${date}`, { method: 'DELETE' }),
    gymSessionDetail: (id) => call(`/api/gym/session/${id}`),
    gymSessionEdit: (id, instruction) => call(`/api/gym/session/${id}/edit`, { method: 'POST', body: JSON.stringify({ instruction }) }),
    gymDeleteSession: (id) => call(`/api/gym/session/${id}`, { method: 'DELETE' }),
    gymDeleteSet: (id) => call(`/api/gym/set/${id}`, { method: 'DELETE' }),
    gymAlternative: (data) => call('/api/gym/alternatives', { method: 'POST', body: JSON.stringify(data) }),
    gymAdjustToday: (data) => call('/api/gym/adjust-today', { method: 'POST', body: JSON.stringify(data) }),
    gymManualLog: (data) => call('/api/gym/manual-log', { method: 'POST', body: JSON.stringify(data) }),
    gymLastWeights: () => call('/api/gym/last-weights'),
    ptPlan: (days = 7) => call(`/api/pt/plan?days=${days}`),
    ptRefresh: () => call('/api/pt/refresh', { method: 'POST' }),
  };
}
