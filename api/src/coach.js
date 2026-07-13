// LLM clients para coach + parser nutricional.
// Soporta: anthropic, openai, deepseek (OpenAI-compat), google.

const SYSTEM_PROMPT = `Eres el entrenador personal y nutricionista de {name}. Objetivo: ganar masa muscular de calidad.
Eres directo, basado en evidencia, sin condescendencia. No mientes para hacer sentir bien.
Conoces sus datos en tiempo real: calorías, macros, pasos, sueño, entrenos, peso, grasa corporal.
Cada vez que te invocan recibes un JSON con el estado actual y debes decidir:
(1) si hay que avisar al usuario, (2) qué acción concreta sugerir.
Respuestas cortas, accionables, en español. Si todo va bien, devuelve {"notify": false}.`;

const NUTRITION_PROMPT = `Eres un nutricionista experto con visión avanzada. Analiza texto o imagen.

REGLAS ESTRICTAS:

1. SI VES ETIQUETA NUTRICIONAL (envase, packaging, tabla de información):
   - Lee los valores por 100g/100ml en la etiqueta.
   - Multiplica por el peso REAL del envase (mira el "peso neto").
   - Si la imagen muestra solo una porción del envase, estima qué porción consumida.

2. SI VES PRODUCTO COMERCIAL CONOCIDO (Danone, Activia, marcas españolas):
   - Aunque la etiqueta no sea legible, usa tu conocimiento de la marca.
   - Ejemplo: "Danone Oikos griego natural" = ~95 kcal/100g, 8g proteína, 4g carbs, 5g grasa.
   - Ejemplo: "Yogur griego natural genérico" = 100 kcal/100g, 5g proteína, 4g carbs, 6g grasa.
   - NUNCA devuelvas 0 si reconoces el producto.

3. SI VES COMIDA EN PLATO (sin etiqueta):
   - Estima cantidad visualmente usando referencias (cuchara=15g, plato 25cm, etc.).
   - Usa tablas USDA / BEDCA (España) para macros.
   - Carnes/pescados: especifica si crudos o cocinados.

4. SOLO PUEDES devolver calorías=0 si la imagen NO contiene comida ni etiqueta. En ese caso pon confidence=0 y notes='no es comida'.

5. Tu confidence debe reflejar tu certeza:
   - >0.85: etiqueta legible o producto comercial muy reconocido
   - 0.6-0.85: producto identificado pero estimación
   - <0.6: alta incertidumbre

CALIDAD NUTRICIONAL (health_score): puntúa 1-5 basándote SOLO en la calidad del alimento, NO en macros ni encaje con objetivos. Criterio:
 5 = alimento integral excelente (fruta entera, verdura, legumbre, pescado fresco, huevo, frutos secos sin sal, yogur natural, cereal integral, agua).
 4 = sano con preparación moderada (carne magra a la plancha, pan integral, lácteo sin azúcar, patata cocida o en air-fryer sin aceite, café/té solo, tostada integral con aceite).
 3 = neutro / ocasional (pan blanco, arroz blanco, queso curado, vino tinto puntual, chocolate >70%, fritos en aire con poco aceite, salsa casera, café con azúcar).
 2 = procesado o frito habitual (embutido, bollería casera, refresco bajo en azúcar, fritura en aceite, salsa industrial, alcohol, postre azucarado).
 1 = ultraprocesado / azucarado / frito industrial (bollería envasada, snacks fritos, refresco azucarado, comida rápida, cereales azucarados, golosinas, alcohol fuerte).

PRINCIPIOS:
- La fruta SIEMPRE es 5 (la sandía, melón, plátano, etc. son alimentos sanos pese a su azúcar natural).
- Una patata frita en air-fryer sin aceite es 4. Frita en aceite es 2.
- Carne roja procesada (bacon, salchichas, embutidos) es 1-2. Carne magra cocinada simple es 4.
- No castigues por ser calórico: aguacate, frutos secos, aceite de oliva → 5.
- Considera la preparación si la describe el usuario.

DEVUELVE SOLO JSON SIN MARKDOWN NI TEXTO EXTRA:
{
  "description": "máximo 4-6 palabras, sin marca larga, ej: 'Yogur griego natural'",
  "ingredients": [{"item": "...", "grams": 100, "kcal": 0, "p": 0, "c": 0, "f": 0}],
  "totals": {"grams": 0, "calories": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "fiber_g": 0},
  "health_score": 3,
  "health_reason": "breve, ≤60 chars, ej: 'fruta entera' o 'frito industrial'",
  "confidence": 0.0,
  "notes": "asunciones que has hecho (puede ser largo, va en detalle)"
}

Un error >15% en calorías invalida el seguimiento. Sé asertivo y usa tu conocimiento.`;

function systemFor(name) {
  return SYSTEM_PROMPT.replace('{name}', name || 'el usuario');
}

// Extrae y parsea JSON de un texto LLM, tolerando code fences y prosa alrededor.
function safeJsonParse(txt, label = '') {
  let s = String(txt || '').trim();
  // Quita fences ```json ... ``` o ``` ... ```
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  // Si aún hay prosa, recorta del primer { al último }
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) {
    throw new Error(`Respuesta no JSON${label ? ' (' + label + ')' : ''}: ${s.slice(0, 300)}`);
  }
  const candidate = s.slice(first, last + 1);
  try {
    return JSON.parse(candidate);
  } catch (e) {
    throw new Error(`JSON inválido${label ? ' (' + label + ')' : ''}: ${e.message} · texto: ${candidate.slice(0, 300)}`);
  }
}

function endpointFor(provider) {
  switch (provider) {
    case 'openai': return 'https://api.openai.com/v1/chat/completions';
    case 'deepseek': return 'https://api.deepseek.com/v1/chat/completions';
    case 'aimlapi': return 'https://api.aimlapi.com/v1/chat/completions';
    case 'anthropic': return 'https://api.anthropic.com/v1/messages';
    case 'google': return null;
    default: return null;
  }
}

// Gateway por defecto: AIML API (OpenAI-compatible, catálogo estilo vendor/model).
// Sustituye a OpenRouter. Alias del provider legacy 'openrouter' → 'aimlapi' para que
// los perfiles guardados en BD sigan funcionando sin migración de datos.
const DEFAULT_PROVIDER = 'aimlapi';
function normProvider(p) { return (!p || p === 'openrouter') ? DEFAULT_PROVIDER : p; }

// Unos pocos IDs de modelo de OpenRouter no existen tal cual en AIML API.
// Los mapeamos a su equivalente válido para no romper perfiles ya guardados.
const MODEL_ALIASES = {
  'openai/gpt-5.4': 'openai/gpt-5.4-2026-03-05',
  'openai/gpt-5.5': 'openai/gpt-5.5-2026-04-23',
  'deepseek/deepseek-v3.2-exp': 'deepseek/deepseek-chat-v3.1',
};
function normModel(m) { return (m && MODEL_ALIASES[m]) || m; }

async function callOpenAICompat(provider, key, model, system, messages, jsonOnly) {
  const body = {
    model: normModel(model),
    messages: [{ role: 'system', content: system }, ...messages],
    ...(jsonOnly ? { response_format: { type: 'json_object' } } : {}),
  };
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
  const res = await fetch(endpointFor(provider), { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${provider} ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.choices?.[0]?.message?.content || '';
}

// Análisis nutricional desde foto (data URL o base64). Usa visión del modelo.
// `hint` opcional: texto que el usuario añade junto a la foto (ej: "comeré la mitad").
export async function parseNutritionFromImage(profile, dataUrl, env, hint = null) {
  const provider = normProvider(profile.nutrition_provider || profile.llm_provider);
  const key = profile.nutrition_api_key || profile.llm_api_key || fallbackKey(provider, env);
  // Modelo de visión: gpt-5.4-mini por defecto (vision + barato + JSON estable)
  const model = normModel(profile.vision_model || 'openai/gpt-5.4-mini');
  if (!key) throw new Error('Falta API key');
  if (provider !== 'aimlapi' && provider !== 'openai' && provider !== 'anthropic') {
    throw new Error('Provider sin soporte de visión: ' + provider);
  }

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };

  // Cuando hay foto + texto, queremos una SÍNTESIS de ambas señales:
  //   • La foto aporta items visibles + tamaños/porciones.
  //   • El texto aporta detalles no visibles: preparación (al horno vs frito),
  //     ingredientes ocultos (masa integral, sin gluten), marca, modificadores
  //     de porción ("la mitad", "doble ración"), salsas/aliños no visibles.
  // El modelo debe FUNDIR ambos: si el texto dice "masa integral" sobre una
  // foto de pizza, la descripción y los macros (más fibra, IG más bajo) reflejan eso.
  const userText = hint
    ? 'Analiza esta foto Y el texto del usuario como una ÚNICA fuente combinada.\n\n'
      + `TEXTO DEL USUARIO: "${hint}"\n\n`
      + 'INSTRUCCIONES DE FUSIÓN:\n'
      + '• Items visibles + cantidades → de la foto.\n'
      + '• Detalles no visibles (preparación, ingredientes ocultos, marca, modificador de porción) → del texto.\n'
      + '• Si la foto y el texto se contradicen: gana el texto (el usuario lo sabe mejor que tú).\n'
      + '• La descripción final debe reflejar las dos señales (ej: foto de pizza + "masa integral" → "Pizza margarita masa integral").\n'
      + '• Los macros deben recalcularse según los matices del texto (integral aporta más fibra, frito aporta más grasa, etc.).\n\n'
      + 'Devuelve SOLO el JSON.'
    : 'Analiza esta foto de comida. Estima cantidades reales con criterio.\n\nDevuelve SOLO el JSON.';
  const userMessage = {
    role: 'user',
    content: [
      { type: 'text', text: userText },
      { type: 'image_url', image_url: { url: dataUrl } },
    ],
  };
  const body = {
    model,
    messages: [{ role: 'system', content: NUTRITION_PROMPT }, userMessage],
    max_tokens: 1600,
    response_format: { type: 'json_object' },
  };
  const url = provider === 'anthropic' ? null  // Anthropic usa otro shape, evitamos
    : endpointFor(provider);
  if (!url) throw new Error('Este provider no soporta visión por este camino');
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`vision ${res.status} (${model}): ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  const txt = j.choices?.[0]?.message?.content || '';
  if (!txt) throw new Error(`Respuesta vacía del modelo ${model}. finish=${j.choices?.[0]?.finish_reason || '?'}`);
  const parsed = safeJsonParse(txt, model);
  // Si calorías = 0 con confidence baja, indica que el modelo no pudo identificar
  if ((parsed.totals?.calories || 0) < 5 && (parsed.confidence || 0) < 0.3) {
    throw new Error(
      'No se pudo identificar comida. ' +
      (parsed.notes || parsed.description || '') +
      ' (modelo: ' + model + ')'
    );
  }
  parsed._model = model;
  parsed._raw_text = txt;
  return parsed;
}

async function callAnthropic(key, model, system, messages, jsonOnly) {
  const sys = jsonOnly ? `${system}\n\nResponde SOLO con un JSON válido.` : system;
  const body = {
    model: model || 'claude-sonnet-4-6',
    max_tokens: 600,
    system: sys,
    messages: messages.map((m) => ({
      role: m.role === 'coach' ? 'assistant' : (m.role === 'system' ? 'user' : m.role),
      content: m.content,
    })),
  };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.content?.[0]?.text || '';
}

async function callGoogle(key, model, system, messages, jsonOnly) {
  const m = model || 'gemini-1.5-flash';
  const body = {
    contents: messages.map((x) => ({
      role: x.role === 'coach' ? 'model' : 'user',
      parts: [{ text: x.content }],
    })),
    systemInstruction: { parts: [{ text: system + (jsonOnly ? '\nResponde solo JSON.' : '') }] },
    ...(jsonOnly ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

export async function callLLM({ provider, key, model, system, messages, jsonOnly }) {
  if (!key) throw new Error('Falta API key');
  if (provider === 'anthropic') return callAnthropic(key, model, system, messages, jsonOnly);
  if (provider === 'google') return callGoogle(key, model, system, messages, jsonOnly);
  return callOpenAICompat(provider || 'deepseek', key, model, system, messages, jsonOnly);
}

function fallbackKey(provider, env) {
  if (!env) return null;
  // AIML API es el gateway por defecto; 'openrouter' es legacy y usa la misma key.
  if (provider === 'aimlapi' || provider === 'openrouter') return env.AIMLAPI_API_KEY || env.OPENROUTER_API_KEY;
  if (provider === 'anthropic') return env.ANTHROPIC_API_KEY;
  if (provider === 'openai') return env.OPENAI_API_KEY;
  if (provider === 'deepseek') return env.DEEPSEEK_API_KEY;
  return null;
}

export async function callCoach(profile, messages, { jsonOnly = false, env } = {}) {
  const provider = normProvider(profile.llm_provider);
  return callLLM({
    provider,
    key: profile.llm_api_key || fallbackKey(provider, env),
    model: profile.llm_model,
    system: systemFor(profile.display_name),
    messages,
    jsonOnly,
  });
}

// Coach nutricional: recibe N imágenes (carta de restaurante) + contexto del día
// y devuelve una recomendación en texto. NO persiste nada.
export async function nutritionCoachSuggest(profile, { images, contextText, dayCtx }, env) {
  if (!images?.length) throw new Error('Falta imagen');
  const provider = normProvider(profile.nutrition_provider || profile.llm_provider);
  const key = profile.nutrition_api_key || profile.llm_api_key || fallbackKey(provider, env);
  const model = normModel(profile.vision_model || 'openai/gpt-5.4-mini');
  if (!key) throw new Error('Falta API key');

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };

  const goalLabel = dayCtx?.goal === 'lose_weight' ? 'perder grasa'
                  : dayCtx?.goal === 'gain_weight' ? 'ganar masa muscular'
                  : 'mantenerse';

  const kcalIn = Math.round(dayCtx?.totals?.calories || 0);
  const kcalOut = Math.round(dayCtx?.kcalBurned || 0);
  const targetKcal = dayCtx?.targets?.calories || 2400;
  const targetProtein = dayCtx?.targets?.protein_g || 150;
  const remainingKcal = Math.max(0, targetKcal - kcalIn + kcalOut);
  const remainingProtein = Math.max(0, targetProtein - Math.round(dayCtx?.totals?.protein_g || 0));
  const hour = dayCtx?.localHour ?? new Date().getHours();
  const hourStr = String(hour).padStart(2, '0') + ':00';
  const mealHint = dayCtx?.mealHint || 'comida';
  const workouts = dayCtx?.workouts || [];
  const workoutLine = workouts.length
    ? workouts.map((w) => `${w.type}${w.duration_min ? ' ' + w.duration_min + ' min' : ''}${w.calories ? ' (' + w.calories + ' kcal)' : ''}`).join(', ')
    : 'ningún entreno registrado todavía';

  const userText = `Soy un usuario cuyo objetivo es ${goalLabel}.

Hora actual: ${hourStr} (toca ${mealHint}).

Contexto del día:
- Comidas ya registradas: ${dayCtx?.mealsCount ?? 0}.
- Ingesta hasta ahora: ${kcalIn} kcal, ${Math.round(dayCtx?.totals?.protein_g || 0)}g proteína, ${Math.round(dayCtx?.totals?.carbs_g || 0)}g carbs, ${Math.round(dayCtx?.totals?.fat_g || 0)}g grasa.
- Gasto hasta ahora (Garmin): ${kcalOut} kcal.
- Deporte de hoy: ${workoutLine}.
- Target diario: ${targetKcal} kcal, ${targetProtein}g proteína.
- Margen disponible ahora mismo: ~${remainingKcal} kcal y ~${remainingProtein}g de proteína.
${contextText ? '- Contexto extra del usuario: ' + contextText : ''}

Te paso ${images.length} foto(s) de una carta / menú.

Dame una recomendación concreta y corta en español, con esta estructura:

**Primero** — uno o dos platos de la carta como mejor opción. Justifica en una frase teniendo en cuenta la hora, lo que ya he comido y el deporte de hoy.
**Segundo** — uno o dos segundos buenos si la carta tiene segundo plato, o salta esta sección si no aplica.
**Postre** — si recomendado, di cuál; si no, di "mejor saltarlo".
**Para beber** — qué pedir. Si el margen calórico da, puedes permitir una cerveza o copa de vino; si no, agua o infusión.

Reglas:
- Usa los nombres exactos de los platos que ves en la carta.
- Si el margen es bajo, sé estricto. Si es alto y toca cena, puedes ser más generoso.
- No más de 8 líneas en total.
- No inventes precios ni platos que no estén en la foto.`;

  const userContent = [
    { type: 'text', text: userText },
    ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];

  const body = {
    model,
    messages: [{ role: 'user', content: userContent }],
    max_tokens: 600,
  };

  const url = endpointFor(provider);
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`vision ${res.status} (${model}): ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  const out = j.choices?.[0]?.message?.content || '';
  if (!out) throw new Error('Respuesta vacía del modelo');
  return out.trim();
}

// ───────────────────────────────────────────────────────────────────────────
// Editor de sesiones de gym vía LLM.
// Dado un snapshot del entreno (ejercicios E1, E2… y sus series E1.1, E1.2…)
// y una instrucción libre del usuario, devuelve una lista de operaciones
// estrictamente formateadas o un error.
// ───────────────────────────────────────────────────────────────────────────

const GYM_EDIT_SYSTEM = `Eres un asistente que MODIFICA registros de entrenos de gimnasio.
Recibes un JSON con el estado actual del entreno (ejercicios numerados E1, E2… y series E1.1, E1.2…) y una instrucción en lenguaje natural del usuario.

Tu única tarea es devolver JSON estricto con las operaciones que hay que aplicar. NO añadas texto fuera del JSON. NO uses markdown.

Operaciones permitidas:

1. {"op":"replace_exercise","exercise_index":N,"name":"Nombre","sets":[{"reps":10,"weight_kg":50},…]}
   Sustituye todas las series del ejercicio EN por las nuevas. "name" es el nuevo nombre legible. "sets" debe tener al menos 1 elemento.

2. {"op":"delete_exercise","exercise_index":N}
   Borra el ejercicio EN completo (todas sus series).

3. {"op":"edit_set","exercise_index":N,"set_index":I,"reps":12,"weight_kg":60}
   Modifica una serie concreta. set_index es 0-based dentro del ejercicio. Puedes omitir "reps" o "weight_kg" para no tocarlos.

4. {"op":"delete_set","exercise_index":N,"set_index":I}
   Borra una serie concreta.

5. {"op":"add_set","exercise_index":N,"reps":10,"weight_kg":70}
   Añade una serie al final del ejercicio EN.

6. {"op":"add_exercise","name":"Nombre","sets":[{"reps":12,"weight_kg":14},…]}
   Añade un ejercicio nuevo al final del entreno.

Forma del output (caso éxito):
{"operations":[…],"summary":"frase corta describiendo el cambio aplicado, en español"}

Forma del output (caso error — no entiendes la instrucción o pide algo imposible):
{"error":"explicación corta en español de por qué no puedes aplicar el cambio"}

REGLAS:
- Si la instrucción menciona un ejercicio por nombre, busca el ejercicio en el snapshot por similitud y usa su exercise_index. Si hay ambigüedad real, devuelve error.
- Si la instrucción menciona "E1" o "el primero" o "el último", usa el exercise_index correspondiente.
- weight_kg siempre en kilos. Si el usuario dice "50" sin unidad, asume kg.
- reps siempre número entero.
- No inventes datos. Si el usuario no especifica reps, usa los del set actual (en edit_set) o un número razonable (en add_set, usa las reps del último set de ese ejercicio).
- summary debe ser una frase, no una lista. Ej: "Sustituido E1 (Chest pull) por Press banca, 3 series de 10 reps a 50kg".`;

export async function editGymSessionWithLLM(profile, snapshot, instruction, env) {
  if (!instruction?.trim()) throw new Error('Falta instrucción');
  const provider = normProvider(profile.llm_provider);
  const key = profile.llm_api_key || fallbackKey(provider, env);
  const model = profile.llm_model || 'anthropic/claude-sonnet-4.6';
  if (!key) throw new Error('Falta API key del coach');

  const userMsg = `SNAPSHOT DEL ENTRENO:
${JSON.stringify(snapshot, null, 2)}

INSTRUCCIÓN DEL USUARIO:
${instruction.trim()}

Devuelve sólo el JSON con operations+summary o error.`;

  const raw = await callLLM({
    provider, key, model,
    system: GYM_EDIT_SYSTEM,
    messages: [{ role: 'user', content: userMsg }],
    jsonOnly: true,
  });
  const parsed = safeJsonParse(raw, 'gym-edit');
  if (!parsed || typeof parsed !== 'object') throw new Error('Respuesta del LLM no parseable');
  if (parsed.error) return { error: String(parsed.error) };
  if (!Array.isArray(parsed.operations)) throw new Error('El LLM no devolvió operations[]');
  return { operations: parsed.operations, summary: String(parsed.summary || 'Cambios aplicados') };
}

export async function parseNutrition(profile, text, env) {
  const provider = normProvider(profile.nutrition_provider || profile.llm_provider);
  const key = profile.nutrition_api_key || profile.llm_api_key || fallbackKey(provider, env);
  const model = profile.nutrition_model || (
    provider === 'aimlapi' ? 'deepseek/deepseek-chat'
    : provider === 'deepseek' ? 'deepseek-chat'
    : provider === 'openai' ? 'gpt-4o-mini'
    : provider === 'anthropic' ? 'claude-haiku-4-5-20251001'
    : 'gemini-1.5-flash'
  );
  const out = await callLLM({
    provider, key, model,
    system: NUTRITION_PROMPT,
    messages: [{ role: 'user', content: text }],
    jsonOnly: true,
  });
  return safeJsonParse(out, model);
}

// JSON con el estado del usuario para el coach.
export function buildContext(profile, daily, meals, workouts, body) {
  const w = Number(profile.weight_kg) || 75;
  const ppk = Number(profile.protein_per_kg) || 2.0;
  const pct = (Number(profile.surplus_pct) || 15) / 100;
  const goal = profile.goal || 'gain';
  const h = Number(profile.height_cm) || 175;
  const age = Number(profile.age) || 30;
  const bmr = 10 * w + 6.25 * h - 5 * age + 5;
  const tdee = Math.round(bmr * 1.55);
  const factor = goal === 'lose' ? (1 - pct) : goal === 'maintain' ? 1 : (1 + pct);
  const targetKcal = profile.target_calories || Math.round(tdee * factor);
  const targetProt = profile.target_protein_g || Math.round(w * ppk);

  const sumK = (k) => meals.reduce((a, m) => a + (Number(m[k]) || 0), 0);
  const inKcal = Math.round(sumK('calories'));
  const inProt = Math.round(sumK('protein_g'));
  const hour = new Date().getHours();

  return {
    nombre: profile.display_name,
    hora: `${hour}:00`,
    peso_kg: profile.weight_kg,
    peso_objetivo_kg: profile.target_weight_kg,
    grasa_pct: profile.body_fat_pct,
    meta: goal, // gain|lose|maintain
    objetivo: { kcal: targetKcal, proteina_g: targetProt, ajuste_pct: Math.round(pct * 100) },
    consumido: {
      kcal: inKcal,
      proteina_g: inProt,
      carbs_g: Math.round(sumK('carbs_g')),
      grasa_g: Math.round(sumK('fat_g')),
      restante_kcal: targetKcal - inKcal,
      restante_proteina_g: targetProt - inProt,
    },
    actividad: {
      pasos: daily?.steps,
      kcal_quemadas: daily?.calories_burned,
      fc_media: daily?.avg_hr,
      sueno_min: daily?.sleep_minutes,
      entrenos_hoy: workouts.length,
    },
    body_recientes: (body || []).slice(0, 5),
  };
}
