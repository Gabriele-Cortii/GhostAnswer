// AI providers supported by GhostAnswer.
// Shared by the service worker (importScripts), the popup and the options page: no API calls here,
// only the description of each provider and how the settings adapt to it.
//
// Effort levels (same names everywhere):
//   MINIMAL = ⚡ Instant (the provider's fast model), LOW = Fast, MEDIUM = Balanced, HIGH = Precise

const GA_EFFORTS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];

const GA_PROVIDERS = {
  gemini: {
    name: 'Google Gemini',
    short: 'Gemini',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHint: 'starts with AIza…',
    api: 'gemini',
    defaultModel: 'gemini-flash-latest',
    instantModel: 'gemini-flash-lite-latest',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: true,
    temperature: true,
    fallbacks: ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest']
  },
  openai: {
    name: 'OpenAI',
    short: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'starts with sk-proj-… or sk-…',
    api: 'openai',
    base: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5-mini',
    instantModel: 'gpt-5-nano',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: 'reasoning_effort',
    minimalEffort: 'minimal',
    temperature: true,
    fallbacks: ['gpt-5-mini', 'gpt-5-nano']
  },
  anthropic: {
    name: 'Anthropic Claude',
    short: 'Claude',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyHint: 'starts with sk-ant-…',
    api: 'anthropic',
    defaultModel: 'claude-opus-5-5',
    instantModel: 'claude-haiku-5-5',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: true,
    temperature: false, // the Messages API no longer accepts it
    fallbacks: ['claude-sonnet-5-5', 'claude-haiku-5-5']
  },
  openrouter: {
    name: 'OpenRouter',
    short: 'OpenRouter',
    keyUrl: 'https://openrouter.ai/keys',
    keyHint: 'starts with sk-or-…',
    api: 'openai',
    base: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/auto',
    instantModel: 'openrouter/auto',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: 'reasoning', // OpenRouter: { reasoning: { effort } }
    temperature: true,
    fallbacks: []
  },
  groq: {
    name: 'Groq',
    short: 'Groq',
    keyUrl: 'https://console.groq.com/keys',
    keyHint: 'starts with gsk_…',
    api: 'openai',
    base: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    instantModel: 'openai/gpt-oss-20b',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: 'reasoning_effort',
    temperature: true,
    fallbacks: ['openai/gpt-oss-20b']
  },
  mistral: {
    name: 'Mistral AI',
    short: 'Mistral',
    keyUrl: 'https://console.mistral.ai/api-keys',
    keyHint: '32 letters and digits',
    api: 'openai',
    base: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-medium-latest',
    instantModel: 'mistral-small-latest',
    highModel: 'magistral-medium-latest', // no effort parameter: "Precise" uses the reasoning model
    efforts: ['MINIMAL', 'MEDIUM', 'HIGH'],
    effortParam: false,
    temperature: true,
    fallbacks: ['mistral-small-latest']
  },
  xai: {
    name: 'xAI Grok',
    short: 'Grok',
    keyUrl: 'https://console.x.ai',
    keyHint: 'starts with xai-…',
    api: 'openai',
    base: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    instantModel: 'grok-3-mini',
    efforts: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    effortParam: 'reasoning_effort',
    temperature: true,
    fallbacks: ['grok-3-mini']
  },
  deepseek: {
    name: 'DeepSeek',
    short: 'DeepSeek',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyHint: 'sk- followed by 32 characters',
    api: 'openai',
    base: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    instantModel: 'deepseek-chat',
    highModel: 'deepseek-reasoner', // no effort parameter: "Precise" uses the reasoning model
    efforts: ['MEDIUM', 'HIGH'],
    maxTokens: 8192,
    effortParam: false,
    temperature: true,
    fallbacks: []
  }
};

// Recognises the provider from the shape of the key ('' if unknown)
function gaDetectProvider(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (/^AIza[\w-]{20,}$/.test(k) || /^AQ\.[\w-]{20,}$/.test(k)) return 'gemini';
  if (/^sk-ant-/.test(k)) return 'anthropic';
  if (/^sk-or-/.test(k)) return 'openrouter';
  if (/^gsk_/.test(k)) return 'groq';
  if (/^xai-/.test(k)) return 'xai';
  if (/^sk-[0-9a-f]{32}$/.test(k)) return 'deepseek';
  if (/^sk-/.test(k)) return 'openai';
  if (/^[A-Za-z0-9]{32}$/.test(k)) return 'mistral';
  return '';
}

// Provider in use: the one chosen in the options, otherwise the one recognised from the key
function gaProviderId(settings) {
  const chosen = settings?.provider;
  if (chosen && GA_PROVIDERS[chosen]) return chosen;
  return gaDetectProvider(settings?.apiKey);
}

// Effort actually usable with the provider (the closest one if the chosen level doesn't exist)
function gaEffortFor(providerId, effort) {
  const p = GA_PROVIDERS[providerId];
  if (!p || p.efforts.includes(effort)) return effort;
  const i = GA_EFFORTS.indexOf(effort);
  let best = p.efforts[0];
  for (const e of p.efforts) if (Math.abs(GA_EFFORTS.indexOf(e) - i) < Math.abs(GA_EFFORTS.indexOf(best) - i)) best = e;
  return best;
}

// Model used for a given effort: Instant uses the fast model, Precise may use a reasoning model
function gaModelFor(providerId, model, effort) {
  const p = GA_PROVIDERS[providerId];
  if (!p) return model || '';
  const e = gaEffortFor(providerId, effort);
  if (e === 'MINIMAL') return p.instantModel;
  if (e === 'HIGH' && p.highModel && (!model || model === p.defaultModel)) return p.highModel;
  return model || p.defaultModel;
}

// Short description of each effort level for the popup and the options
function gaEffortHints(providerId) {
  const p = GA_PROVIDERS[providerId];
  const fast = p ? p.instantModel : 'the fast model';
  const reasoning = p && !p.effortParam && p.highModel
    ? `Uses ${p.highModel}, the reasoning model: maximum accuracy, the slowest.`
    : 'Maximum accuracy for hard quizzes. The slowest.';
  return {
    MINIMAL: `Almost instant answers with ${fast}: ideal for double-click and simple questions.`,
    LOW: 'Short reasoning: quick and reliable for most forms.',
    MEDIUM: p && !p.effortParam ? 'The model you chose, without extra reasoning.' : 'Thinks more before answering: more accurate, a few seconds slower.',
    HIGH: reasoning
  };
}
