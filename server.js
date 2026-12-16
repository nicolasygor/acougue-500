// Açougue 500 — página pública + painel do dono. Sem dependências (só Node).
//
// Segurança:
// - Cadastro do dono só para o e-mail em OWNER_EMAIL (sem ele, cadastro fechado).
// - Senha com scrypt + salt, comparação em tempo constante.
// - Sessão: token aleatório no cookie HttpOnly; no servidor guarda só o HMAC
//   do token. Validade máxima de 7 dias. Sair revoga a sessão no servidor.
// - Em produção (NODE_ENV=production), sem SESSION_SECRET forte o servidor
//   não sobe. Localmente, sem SESSION_SECRET, gera um segredo efêmero por
//   processo (sessões caem ao reiniciar — só para teste local).
// - Limite de tentativas de login por IP+e-mail e de encomendas públicas por IP.
//
// Persistência: arquivo JSON em DATA_DIR (padrão ./data), escrita atômica.
// No Railway, DATA_DIR deve apontar para o volume persistente (ex.: /data),
// senão os dados somem a cada deploy/restart do container.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'acougue500.json');
const OWNER_EMAIL = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
const IS_PROD = process.env.NODE_ENV === 'production';

let SESSION_SECRET = process.env.SESSION_SECRET || '';
if (IS_PROD && SESSION_SECRET.length < 32) {
  console.error('ERRO: em produção é obrigatório definir SESSION_SECRET com pelo menos 32 caracteres. Servidor não iniciado.');
  process.exit(1);
}
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('Aviso: SESSION_SECRET não definido — usando segredo efêmero local (sessões caem ao reiniciar). Defina SESSION_SECRET em produção.');
}
if (!OWNER_EMAIL) {
  console.warn('Aviso: OWNER_EMAIL não definido — cadastro do dono fechado até definir a variável.');
}

const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'acougue500_session';

// ---------------------------------------------------------------- dados
// Produtos iniciais: exatamente o que a página pública mostra hoje.
// price null = "preço do dia" (a loja confirma) — não inventar preço.
const SEED_PRODUCTS = [
  { id: 'peito',     name: 'Peito de frango sem osso', category: 'corte', unit: 'kg', price: 24.90,  active: true },
  { id: 'moida',     name: 'Carne moída 1ª',           category: 'corte', unit: 'kg', price: 49.90,  active: true },
  { id: 'acem',      name: 'Acém com osso',            category: 'corte', unit: 'kg', price: 37.90,  active: true },
  { id: 'picanha',   name: 'Picanha',                  category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'linguica',  name: 'Linguiça toscana',         category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'costela',   name: 'Costela bovina',           category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'frango',    name: 'Frango temperado',         category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'prime-rib', name: 'Prime rib',                category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'tomahawk',  name: 'Tomahawk',                 category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'chorizo',   name: 'Bife de chorizo',          category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'fraldinha', name: 'Fraldinha',                category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'alcatra',   name: 'Alcatra miolo',            category: 'corte', unit: 'kg', price: 64.90,  active: true },
  { id: 'coracao',   name: 'Coração de frango',        category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'defumar',   name: 'Peça inteira p/ defumar',  category: 'corte', unit: 'kg', price: null,   active: true },
  { id: 'kit-burguer', name: 'Kit burguer',            category: 'kit',   unit: 'un', price: 69.90,  active: true },
  { id: 'kit-casal-1', name: 'kit casal 1',            category: 'kit',   unit: 'un', price: 118.00, active: true },
  { id: 'kit-casal-2', name: 'kit casal 2',            category: 'kit',   unit: 'un', price: 98.00,  active: true },
  { id: 'kit-eco',   name: 'Kit econômico',            category: 'kit',   unit: 'un', price: 179.90, active: true },
  { id: 'kit-churrasco', name: 'Kit churrasco',        category: 'kit',   unit: 'un', price: 184.90, active: true },
  { id: 'kit-semanal', name: 'Kit semanal',            category: 'kit',   unit: 'un', price: 209.90, active: true },
  { id: 'kit-fitness', name: 'Kit fitness',            category: 'kit',   unit: 'un', price: 239.90, active: true },
];

// Horário de funcionamento público da loja (confirmar com a loja na reunião;
// o dono ajusta abertura/fechamento no painel, aba Loja). Retirada de
// 30 em 30 minutos, começando 30 minutos depois da abertura (ex.: abre
// 06:00, primeira retirada 06:30) até o fechamento, inclusive.
const DEFAULT_HOURS = {
  segSab: { abre: '08:00', fecha: '19:30' },
  domingo: { abre: '08:00', fecha: '12:30' },
};
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function timeToMin(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function minToTime(min) {
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
}
function sanitizeHours(raw) {
  const out = JSON.parse(JSON.stringify(DEFAULT_HOURS));
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ['segSab', 'domingo']) {
    const h = raw[key];
    if (h && TIME_RE.test(h.abre || '') && TIME_RE.test(h.fecha || '') &&
        timeToMin(h.abre) + 30 <= timeToMin(h.fecha)) {
      out[key] = { abre: h.abre, fecha: h.fecha };
    }
  }
  return out;
}
function pickupSlots(hours) {
  const slots = [];
  for (let min = timeToMin(hours.abre) + 30; min <= timeToMin(hours.fecha); min += 30) {
    slots.push(minToTime(min));
  }
  return slots;
}
function hoursForDate(hours, dateStr) {
  const weekday = new Date(dateStr + 'T12:00:00Z').getUTCDay(); // 0 = domingo
  return weekday === 0 ? hours.domingo : hours.segSab;
}
// Demanda por horário: cada faixa de 30 min aceita até `slotCapacity`
// encomendas não canceladas (padrão 3, configurável no painel, aba Loja).
// Horário lotado aparece riscado em vermelho na página e o servidor recusa
// encomenda nova nele — o cliente escolhe outro horário (ex.: 08:30 lotou,
// pega 09:00). Cancelada libera a vaga; retirada continua ocupando.
const DEFAULT_SLOT_CAPACITY = 3;
const MIN_SLOT_CAPACITY = 1;
const MAX_SLOT_CAPACITY = 50;
function isValidSlotCapacity(v) {
  return Number.isInteger(v) && v >= MIN_SLOT_CAPACITY && v <= MAX_SLOT_CAPACITY;
}
function sanitizeSlotCapacity(v) {
  return isValidSlotCapacity(v) ? v : DEFAULT_SLOT_CAPACITY;
}
// Taxa de entrega: valor inicial de demonstração, editável no painel
// (aba Loja). Não é a taxa real da loja até o dono confirmar/ajustar.
const DEFAULT_DELIVERY_FEE = 8;
const MAX_DELIVERY_FEE = 1000;
function isValidDeliveryFee(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_DELIVERY_FEE;
}
function sanitizeDeliveryFee(v) {
  return isValidDeliveryFee(v) ? +v.toFixed(2) : DEFAULT_DELIVERY_FEE;
}
function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
// Agora em São Paulo (o servidor pode estar em outro fuso, ex.: UTC no Railway)
function spNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function defaultData() {
  return {
    owner: null, // { email, passwordHash, termsAcceptedAt, createdAt }
    sessions: [], // { tokenHash, createdAt, expiresAt }
    products: SEED_PRODUCTS.map((p) => ({ ...p })),
    store: {
      whatsapp: '', // número da loja ainda não confirmado — dono preenche no painel
      hours: JSON.parse(JSON.stringify(DEFAULT_HOURS)),
      pickupTimes: pickupSlots(DEFAULT_HOURS.segSab),
      depositPercent: 50,
      slotCapacity: DEFAULT_SLOT_CAPACITY,
      deliveryFee: DEFAULT_DELIVERY_FEE,
    },
    orders: [],
  };
}

// Bancos já criados não recebem produtos novos só pelo seed. Esta migração
// acrescenta os itens que faltam sem desfazer edições/pausas do dono e troca
// os kits provisórios antigos pelos kits reais da loja.
const LEGACY_SEED_KITS = new Map([
  ['kit5', 'Kit churrasco p/ 5 pessoas'],
  ['kit10', 'Kit churrasco p/ 10 pessoas'],
  ['kit20', 'Kit churrasco p/ 20 pessoas'],
]);

function migrateProducts(savedProducts) {
  const byId = new Map();
  for (const product of savedProducts) {
    if (!product || typeof product !== 'object' || typeof product.id !== 'string') continue;
    if (LEGACY_SEED_KITS.get(product.id) === product.name && product.price == null) continue;
    if (!byId.has(product.id)) byId.set(product.id, { ...product });
  }

  const alcatra = byId.get('alcatra');
  if (alcatra && alcatra.name === 'Alcatra' && alcatra.price == null) {
    alcatra.name = 'Alcatra miolo';
    alcatra.price = 64.90;
  }

  for (const seed of SEED_PRODUCTS) {
    if (!byId.has(seed.id)) byId.set(seed.id, { ...seed });
  }

  const ordered = SEED_PRODUCTS.map((seed) => byId.get(seed.id)).filter(Boolean);
  const seedIds = new Set(SEED_PRODUCTS.map((seed) => seed.id));
  const custom = [...byId.values()].filter((product) => !seedIds.has(product.id));
  return [...ordered, ...custom];
}

function loadData() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const base = defaultData();
    return {
      owner: parsed.owner || null,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      products: Array.isArray(parsed.products) && parsed.products.length
        ? migrateProducts(parsed.products)
        : base.products,
      store: (() => {
        const hours = sanitizeHours(parsed.store && parsed.store.hours);
        return {
          ...base.store,
          ...(parsed.store || {}),
          hours,
          pickupTimes: pickupSlots(hours.segSab),
          // banco antigo sem o campo (ou com valor inválido) cai no padrão 3
          slotCapacity: sanitizeSlotCapacity(parsed.store && parsed.store.slotCapacity),
          // banco antigo sem taxa de entrega cai no valor de demonstração
          deliveryFee: sanitizeDeliveryFee(parsed.store && parsed.store.deliveryFee),
        };
      })(),
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
    };
  } catch {
    return defaultData();
  }
}

let db = loadData();

function saveData() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE); // escrita atômica
}

// ---------------------------------------------------------------- util
function json(res, status, obj, extraHeaders) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new Error('too-large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('bad-json')); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

// limite simples em memória: chave -> { count, resetAt }
const rateBuckets = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) return false;
  return b.count >= max;
}
function rateHit(key, windowMs) {
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
  else b.count += 1;
}
function rateClear(key) { rateBuckets.delete(key); }

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function cleanStr(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// ---------------------------------------------------------------- senha/sessão
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]),
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
// hash descartável p/ gastar o mesmo tempo quando o e-mail não existe
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

function tokenHash(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex');
}
function createSession(res, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.sessions = db.sessions.filter((s) => s.expiresAt > now);
  db.sessions.push({ tokenHash: tokenHash(token), createdAt: now, expiresAt: now + SESSION_MAX_MS });
  saveData();
  const secure = IS_PROD || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_MS / 1000}${secure ? '; Secure' : ''}`);
}
function sessionFromRequest(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE_NAME + '='));
  if (!match) return null;
  const token = match.slice(COOKIE_NAME.length + 1);
  if (!token) return null;
  const hash = tokenHash(token);
  const now = Date.now();
  const session = db.sessions.find((s) => s.tokenHash === hash && s.expiresAt > now);
  return session ? { session, token } : null;
}
function requireOwner(req, res) {
  const auth = sessionFromRequest(req);
  if (!auth || !db.owner) {
    json(res, 401, { error: 'Entre para continuar.' });
    return null;
  }
  return auth;
}
// mutações do painel exigem cabeçalho próprio (defesa CSRF além do SameSite)
function requirePanelHeader(req, res) {
  if (req.headers['x-acougue-panel'] !== '1') {
    json(res, 403, { error: 'Requisição inválida.' });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- encomendas
// Pedido mínimo só nas carnes avulsas (categoria corte): a soma das carnes
// avulsas com preço precisa chegar a R$ 100. Kits não têm mínimo e também
// não contam para completar o mínimo das carnes. Carne de "preço do dia"
// (sem preço) não dá para somar aqui: a encomenda entra e a loja confirma
// o valor e o mínimo ao responder, igual já faz com o sinal.
const MIN_LOOSE_MEAT_TOTAL = 100;
const ORDER_STATUSES = ['nova', 'confirmada', 'pronta', 'retirada', 'cancelada'];
const STATUS_FLOW = {
  nova: ['confirmada', 'cancelada'],
  confirmada: ['pronta', 'cancelada'],
  pronta: ['retirada', 'cancelada'],
  retirada: [],
  cancelada: [],
};

// Quantas encomendas ocupam um horário: todas menos as canceladas
// (retirada ocupou a demanda daquele horário, continua contando).
function ordersInSlot(pickupDate, pickupTime) {
  return db.orders.filter((o) =>
    o.pickupDate === pickupDate && o.pickupTime === pickupTime && o.status !== 'cancelada').length;
}
function fullTimesForDate(pickupDate) {
  const capacity = sanitizeSlotCapacity(db.store.slotCapacity);
  const slots = pickupSlots(hoursForDate(db.store.hours, pickupDate));
  return slots.filter((t) => ordersInSlot(pickupDate, t) >= capacity);
}

function validateOrder(body) {
  const customerName = cleanStr(body.customerName, 80);
  const customerPhone = cleanStr(body.customerPhone, 20).replace(/[^\d+]/g, '');
  const pickupDate = cleanStr(body.pickupDate, 10);
  const pickupTime = cleanStr(body.pickupTime, 5);
  const note = cleanStr(body.note, 300);
  // Entrega ou retirada. Sem o campo (cliente antigo) vale retirada,
  // como era antes; valor diferente dos dois é recusado.
  const fulfillmentType = body.fulfillmentType == null ? 'retirada' : cleanStr(body.fulfillmentType, 20);
  if (!['entrega', 'retirada'].includes(fulfillmentType)) {
    return { error: 'Escolha entrega ou retirada.' };
  }
  const isDelivery = fulfillmentType === 'entrega';
  const rotulo = isDelivery ? 'entrega' : 'retirada';
  // Endereço só na entrega: rua, número e bairro obrigatórios;
  // complemento e referência opcionais. Na retirada vai null.
  let address = null;
  if (isDelivery) {
    const raw = body.address && typeof body.address === 'object' ? body.address : {};
    address = {
      street: cleanStr(raw.street, 120),
      number: cleanStr(raw.number, 20),
      neighborhood: cleanStr(raw.neighborhood, 80),
      complement: cleanStr(raw.complement, 80),
      reference: cleanStr(raw.reference, 120),
    };
    if (!customerName) return { error: 'Informe seu nome pra entrega.' };
    if (customerPhone.replace(/\D/g, '').length < 10) {
      return { error: 'Informe um WhatsApp válido pra entrega.' };
    }
    if (!address.street || !address.number || !address.neighborhood) {
      return { error: 'Endereço de entrega incompleto: informe rua, número e bairro.' };
    }
  }
  if (!isValidDateStr(pickupDate)) {
    return { error: `Escolha o dia da ${rotulo}.` };
  }
  const now = spNow();
  const diffDays = Math.round(
    (Date.parse(pickupDate + 'T12:00:00Z') - Date.parse(now.date + 'T12:00:00Z')) / 86400000);
  if (diffDays < 0 || diffDays > 31) {
    return { error: `Dia de ${rotulo} fora do período aceito.` };
  }
  if (!TIME_RE.test(pickupTime)) return { error: `Escolha o horário de ${rotulo}.` };
  const hours = hoursForDate(db.store.hours, pickupDate);
  if (!pickupSlots(hours).includes(pickupTime)) {
    return {
      error: `Horário de ${rotulo} inválido nesse dia: a loja abre às ${hours.abre} e os horários são de 30 em 30 minutos, das ${minToTime(timeToMin(hours.abre) + 30)} às ${hours.fecha}.`,
    };
  }
  // hoje: horário que já passou (com 30 min de antecedência pra separar) não entra
  if (diffDays === 0 && timeToMin(pickupTime) < now.minutes + 30) {
    return { error: 'Esse horário já passou. Escolha um horário mais tarde ou outro dia.' };
  }
  // demanda do horário: lotou a capacidade, recusa e o cliente escolhe outro
  if (ordersInSlot(pickupDate, pickupTime) >= sanitizeSlotCapacity(db.store.slotCapacity)) {
    return { error: `O horário das ${pickupTime} lotou. Escolha outro horário de ${rotulo}.` };
  }
  if (customerPhone && customerPhone.replace(/\D/g, '').length < 10) return { error: 'WhatsApp inválido.' };
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
    return { error: 'Encomenda sem itens.' };
  }
  const items = [];
  let looseMeatTotal = 0; // soma só das carnes avulsas com preço
  let hasLooseMeat = false;
  let hasUnpricedLooseMeat = false; // preço do dia: loja confirma valor e mínimo
  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object') return { error: 'Item inválido.' };
    const productId = cleanStr(raw.productId, 40);
    const product = db.products.find((p) => p.id === productId) || null;
    const name = cleanStr(raw.name, 80) || (product && product.name) || '';
    if (!name) return { error: 'Item sem nome.' };
    const prep = cleanStr(raw.prep, 40);
    let grams = null, qty = null, lineTotal = null;
    if (raw.grams != null) {
      // kit é por unidade: mandar kit com peso não vira carne avulsa nem escapa do mínimo
      if (product && product.unit !== 'kg') return { error: 'Item inválido.' };
      grams = Math.round(Number(raw.grams));
      if (!Number.isFinite(grams) || grams < 100 || grams > 20000) return { error: 'Peso inválido.' };
      if (product && product.price != null) lineTotal = +(product.price * grams / 1000).toFixed(2);
    } else {
      // carne avulsa é por peso: mandar carne por quantidade não escapa do mínimo
      if (product && product.unit !== 'un') return { error: 'Item inválido.' };
      qty = Math.round(Number(raw.qty));
      if (!Number.isFinite(qty) || qty < 1 || qty > 99) return { error: 'Quantidade inválida.' };
      if (product && product.price != null) lineTotal = +(product.price * qty).toFixed(2);
    }
    // carne avulsa = produto que não é kit; item avulso por peso sem produto
    // conhecido também conta como carne (preço a confirmar). Item por
    // quantidade sem produto é a lista do "monte meu churrasco", que a loja
    // precifica e confere na confirmação.
    const isLooseMeat = product ? product.category !== 'kit' : grams != null;
    if (isLooseMeat) {
      hasLooseMeat = true;
      if (lineTotal != null) looseMeatTotal = +(looseMeatTotal + lineTotal).toFixed(2);
      else hasUnpricedLooseMeat = true;
    }
    items.push({ productId: product ? product.id : null, name, prep, grams, qty, lineTotal });
  }
  if (hasLooseMeat && !hasUnpricedLooseMeat && looseMeatTotal < MIN_LOOSE_MEAT_TOTAL) {
    const faltam = (MIN_LOOSE_MEAT_TOTAL - looseMeatTotal).toFixed(2).replace('.', ',');
    return {
      error: `Pedido mínimo de R$ 100,00 nas carnes avulsas. Faltam R$ ${faltam} em carnes. Kits não têm mínimo.`,
    };
  }
  const priced = items.filter((i) => i.lineTotal != null);
  const subtotal = priced.length ? +priced.reduce((a, i) => a + i.lineTotal, 0).toFixed(2) : null;
  const hasUnpriced = items.some((i) => i.lineTotal == null);
  // Taxa de entrega vem sempre da loja (painel), nunca do cliente.
  // Total = itens com preço + taxa; sinal é o percentual sobre esse total
  // (item de preço do dia entra no total/sinal após a loja confirmar).
  const deliveryFee = isDelivery ? sanitizeDeliveryFee(db.store.deliveryFee) : 0;
  const total = subtotal != null ? +(subtotal + deliveryFee).toFixed(2) : null;
  const deposit = total != null ? +(total * db.store.depositPercent / 100).toFixed(2) : null;
  return {
    order: {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: 'nova',
      customerName, customerPhone, pickupDate, pickupTime, note,
      fulfillmentType, address, deliveryFee,
      items, subtotal, total, hasUnpriced,
      looseMeatTotal: hasLooseMeat ? looseMeatTotal : null,
      looseMeatMinimum: MIN_LOOSE_MEAT_TOTAL,
      depositPercent: db.store.depositPercent,
      deposit,
    },
  };
}

// ---------------------------------------------------------------- métricas
// Compras online = encomendas recebidas pela página (POST /api/orders).
// Datas no fuso de São Paulo. Valor soma só itens com preço (preço do dia
// entra depois que a loja confirma) e encomenda cancelada não conta como venda.
function spDateStr(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date); // YYYY-MM-DD
}
function addDaysStr(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function money(v) { return +v.toFixed(2); }

function computeMetrics(orders, now = new Date()) {
  const today = spDateStr(now);
  const month = today.slice(0, 7);
  const last7Start = addDaysStr(today, -6);
  const daily = [];
  for (let i = 13; i >= 0; i--) daily.push({ date: addDaysStr(today, -i), orders: 0, revenue: 0 });
  const dailyByDate = new Map(daily.map((d) => [d.date, d]));

  const byStatus = Object.fromEntries(ORDER_STATUSES.map((st) => [st, 0]));
  let valid = 0, todayCount = 0, last7Count = 0, monthCount = 0;
  let revenue = 0, monthRevenue = 0, todayRevenue = 0, completedRevenue = 0;
  let depositExpected = 0, pricedOrders = 0, unpricedOrders = 0;
  const products = new Map();

  for (const o of orders) {
    if (byStatus[o.status] != null) byStatus[o.status] += 1;
    if (o.status === 'cancelada') continue;
    valid += 1;
    const day = spDateStr(new Date(o.createdAt));
    const total = typeof o.total === 'number' ? o.total : 0;
    if (o.total != null) pricedOrders += 1;
    if (o.hasUnpriced) unpricedOrders += 1;
    revenue += total;
    if (day === today) { todayCount += 1; todayRevenue += total; }
    if (day >= last7Start && day <= today) last7Count += 1;
    if (day.slice(0, 7) === month) { monthCount += 1; monthRevenue += total; }
    if (o.status === 'retirada') completedRevenue += total;
    else if (typeof o.deposit === 'number') depositExpected += o.deposit;
    const bucket = dailyByDate.get(day);
    if (bucket) { bucket.orders += 1; bucket.revenue = money(bucket.revenue + total); }
    for (const item of o.items || []) {
      const key = item.productId || item.name;
      const agg = products.get(key) || { name: item.name, orders: 0, grams: 0, qty: 0, revenue: 0 };
      agg.orders += 1;
      agg.grams += item.grams || 0;
      agg.qty += item.qty || 0;
      agg.revenue = money(agg.revenue + (item.lineTotal || 0));
      products.set(key, agg);
    }
  }

  return {
    totalOrders: orders.length,
    validOrders: valid,
    cancelledOrders: byStatus.cancelada,
    completedOrders: byStatus.retirada,
    byStatus,
    today: { orders: todayCount, revenue: money(todayRevenue) },
    last7Days: { orders: last7Count },
    month: { orders: monthCount, revenue: money(monthRevenue) },
    revenue: money(revenue),
    completedRevenue: money(completedRevenue),
    averageTicket: pricedOrders ? money(revenue / pricedOrders) : null,
    depositExpected: money(depositExpected),
    unpricedOrders,
    daily,
    topProducts: [...products.values()]
      .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders)
      .slice(0, 5),
  };
}

// ---------------------------------------------------------------- rotas API
async function handleApi(req, res, urlPath, searchParams) {
  const method = req.method;

  if (urlPath === '/api/auth/status' && method === 'GET') {
    const auth = sessionFromRequest(req);
    return json(res, 200, {
      authenticated: !!(auth && db.owner),
      email: auth && db.owner ? db.owner.email : null,
      ownerConfigured: !!OWNER_EMAIL,
      registrationOpen: !!OWNER_EMAIL && !db.owner,
      ownerExists: !!db.owner,
    });
  }

  if (urlPath === '/api/auth/register' && method === 'POST') {
    const body = await readBody(req).catch(() => null);
    if (!body) return json(res, 400, { error: 'Requisição inválida.' });
    const ip = clientIp(req);
    if (rateLimited('register:' + ip, 10, 15 * 60000)) {
      return json(res, 429, { error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }
    rateHit('register:' + ip, 15 * 60000);
    if (!OWNER_EMAIL) {
      return json(res, 403, { error: 'Cadastro fechado: o e-mail do dono ainda não foi configurado (OWNER_EMAIL).' });
    }
    if (db.owner) return json(res, 409, { error: 'A conta do dono já foi criada. Entre com seu e-mail.' });
    const email = cleanStr(body.email, 254).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email) || email !== OWNER_EMAIL) {
      return json(res, 403, { error: 'Cadastro liberado só para o e-mail do dono.' });
    }
    if (password.length < 8 || password.length > 128) {
      return json(res, 400, { error: 'A senha precisa ter de 8 a 128 caracteres.' });
    }
    if (body.termsAccepted !== true) {
      return json(res, 400, { error: 'Aceite os Termos e a Privacidade para criar a conta.' });
    }
    db.owner = {
      email,
      passwordHash: hashPassword(password),
      termsAcceptedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    saveData();
    createSession(res, req);
    return json(res, 201, { ok: true, email });
  }

  if (urlPath === '/api/auth/login' && method === 'POST') {
    const body = await readBody(req).catch(() => null);
    if (!body) return json(res, 400, { error: 'Requisição inválida.' });
    const email = cleanStr(body.email, 254).toLowerCase();
    const password = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
    const key = 'login:' + clientIp(req) + ':' + email;
    if (rateLimited(key, 5, 15 * 60000)) {
      return json(res, 429, { error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' });
    }
    const ok = db.owner && email === db.owner.email
      ? verifyPassword(password, db.owner.passwordHash)
      : verifyPassword(password, DUMMY_HASH) && false;
    if (!ok) {
      rateHit(key, 15 * 60000);
      return json(res, 401, { error: 'E-mail ou senha incorretos.' });
    }
    rateClear(key);
    createSession(res, req);
    return json(res, 200, { ok: true, email: db.owner.email });
  }

  if (urlPath === '/api/auth/logout' && method === 'POST') {
    if (!requirePanelHeader(req, res)) return;
    const auth = sessionFromRequest(req);
    if (auth) {
      db.sessions = db.sessions.filter((s) => s.tokenHash !== auth.session.tokenHash);
      saveData();
    }
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return json(res, 200, { ok: true });
  }

  // horário de funcionamento pra página montar os horários de retirada
  if (urlPath === '/api/store' && method === 'GET') {
    return json(res, 200, {
      hours: db.store.hours,
      depositPercent: db.store.depositPercent,
      slotCapacity: sanitizeSlotCapacity(db.store.slotCapacity),
      deliveryFee: sanitizeDeliveryFee(db.store.deliveryFee),
    });
  }

  // horários lotados de um dia, pra página riscar em vermelho.
  // Só devolve os horários cheios e a capacidade — nada de cliente/encomenda.
  if (urlPath === '/api/availability' && method === 'GET') {
    const date = searchParams ? searchParams.get('date') : null;
    if (!isValidDateStr(date)) {
      return json(res, 400, { error: 'Informe o dia no formato AAAA-MM-DD.' });
    }
    return json(res, 200, {
      date,
      capacity: sanitizeSlotCapacity(db.store.slotCapacity),
      fullTimes: fullTimesForDate(date),
    });
  }

  // encomenda pública (página do cliente)
  if (urlPath === '/api/orders' && method === 'POST') {
    const ip = clientIp(req);
    if (rateLimited('order:' + ip, 10, 10 * 60000)) {
      return json(res, 429, { error: 'Muitas encomendas seguidas. Aguarde um pouco.' });
    }
    const body = await readBody(req).catch(() => null);
    if (!body) return json(res, 400, { error: 'Requisição inválida.' });
    const { order, error } = validateOrder(body);
    if (error) return json(res, 400, { error });
    rateHit('order:' + ip, 10 * 60000);
    db.orders.push(order);
    saveData();
    return json(res, 201, { ok: true, id: order.id });
  }

  // ---- painel (exige login do dono) ----
  if (urlPath.startsWith('/api/panel/')) {
    if (!requireOwner(req, res)) return;

    if (urlPath === '/api/panel/overview' && method === 'GET') {
      const today = new Date().toISOString().slice(0, 10);
      const active = db.orders.filter((o) => !['retirada', 'cancelada'].includes(o.status));
      const upcoming = active
        .filter((o) => o.pickupDate >= today)
        .sort((a, b) => (a.pickupDate + a.pickupTime).localeCompare(b.pickupDate + b.pickupTime));
      return json(res, 200, {
        todayCount: active.filter((o) => o.pickupDate === today).length,
        awaitingCount: db.orders.filter((o) => o.status === 'nova').length,
        upcomingCount: upcoming.length,
        upcoming: upcoming.slice(0, 10),
      });
    }

    if (urlPath === '/api/panel/metrics' && method === 'GET') {
      return json(res, 200, { metrics: computeMetrics(db.orders) });
    }

    if (urlPath === '/api/panel/orders' && method === 'GET') {
      const orders = [...db.orders].sort((a, b) =>
        (b.pickupDate + b.pickupTime).localeCompare(a.pickupDate + a.pickupTime) ||
        b.createdAt.localeCompare(a.createdAt));
      return json(res, 200, { orders });
    }

    const orderMatch = urlPath.match(/^\/api\/panel\/orders\/([\w-]+)$/);
    if (orderMatch && method === 'PATCH') {
      if (!requirePanelHeader(req, res)) return;
      const body = await readBody(req).catch(() => null);
      const order = db.orders.find((o) => o.id === orderMatch[1]);
      if (!order) return json(res, 404, { error: 'Encomenda não encontrada.' });
      const status = body && cleanStr(body.status, 20);
      if (!ORDER_STATUSES.includes(status) || !(STATUS_FLOW[order.status] || []).includes(status)) {
        return json(res, 400, { error: 'Mudança de status não permitida.' });
      }
      order.status = status;
      order.statusUpdatedAt = new Date().toISOString();
      saveData();
      return json(res, 200, { ok: true, order });
    }

    if (urlPath === '/api/panel/products' && method === 'GET') {
      return json(res, 200, { products: db.products });
    }

    const productMatch = urlPath.match(/^\/api\/panel\/products\/([\w-]+)$/);
    if (productMatch && method === 'PATCH') {
      if (!requirePanelHeader(req, res)) return;
      const body = await readBody(req).catch(() => null);
      if (!body) return json(res, 400, { error: 'Requisição inválida.' });
      const product = db.products.find((p) => p.id === productMatch[1]);
      if (!product) return json(res, 404, { error: 'Produto não encontrado.' });
      if ('name' in body) {
        const name = cleanStr(body.name, 80);
        if (!name) return json(res, 400, { error: 'Nome do produto não pode ficar vazio.' });
        product.name = name;
      }
      if ('price' in body) {
        if (body.price === null || body.price === '') product.price = null; // preço do dia
        else {
          const price = Number(body.price);
          if (!Number.isFinite(price) || price < 0 || price > 100000) {
            return json(res, 400, { error: 'Preço inválido.' });
          }
          product.price = +price.toFixed(2);
        }
      }
      if ('unit' in body) {
        if (!['kg', 'un'].includes(body.unit)) return json(res, 400, { error: 'Unidade inválida.' });
        product.unit = body.unit;
      }
      if ('active' in body) product.active = body.active === true;
      saveData();
      return json(res, 200, { ok: true, product });
    }

    if (urlPath === '/api/panel/store' && method === 'GET') {
      return json(res, 200, { store: db.store });
    }
    if (urlPath === '/api/panel/store' && method === 'PUT') {
      if (!requirePanelHeader(req, res)) return;
      const body = await readBody(req).catch(() => null);
      if (!body) return json(res, 400, { error: 'Requisição inválida.' });
      // campo ausente mantém o valor salvo; salvar a loja não apaga outras configs
      const whatsapp = 'whatsapp' in body
        ? cleanStr(body.whatsapp, 20).replace(/[^\d+]/g, '')
        : (db.store.whatsapp || '');
      if (whatsapp && whatsapp.replace(/\D/g, '').length < 10) {
        return json(res, 400, { error: 'WhatsApp da loja inválido.' });
      }
      let hours = db.store.hours;
      if (body.hours != null) {
        const h = body.hours;
        const valid = h && ['segSab', 'domingo'].every((key) =>
          h[key] && TIME_RE.test(h[key].abre || '') && TIME_RE.test(h[key].fecha || '') &&
          timeToMin(h[key].abre) + 30 <= timeToMin(h[key].fecha));
        if (!valid) {
          return json(res, 400, { error: 'Horário de funcionamento inválido (fechamento pelo menos 30 minutos depois da abertura, HH:MM).' });
        }
        hours = sanitizeHours(h);
      }
      // horários de retirada não são digitados: derivam da abertura/fechamento
      const pickupTimes = pickupSlots(hours.segSab);
      let depositPercent = db.store.depositPercent;
      if ('depositPercent' in body) {
        depositPercent = Math.round(Number(body.depositPercent));
        if (!Number.isFinite(depositPercent) || depositPercent < 0 || depositPercent > 100) {
          return json(res, 400, { error: 'Percentual do sinal deve ser de 0 a 100.' });
        }
      }
      let slotCapacity = sanitizeSlotCapacity(db.store.slotCapacity);
      if ('slotCapacity' in body) {
        if (!isValidSlotCapacity(body.slotCapacity)) {
          return json(res, 400, {
            error: `Encomendas por horário deve ser um número inteiro de ${MIN_SLOT_CAPACITY} a ${MAX_SLOT_CAPACITY}.`,
          });
        }
        slotCapacity = body.slotCapacity;
      }
      let deliveryFee = sanitizeDeliveryFee(db.store.deliveryFee);
      if ('deliveryFee' in body) {
        if (!isValidDeliveryFee(body.deliveryFee)) {
          return json(res, 400, { error: `Taxa de entrega deve ser um valor de R$ 0,00 a R$ ${MAX_DELIVERY_FEE},00.` });
        }
        deliveryFee = +body.deliveryFee.toFixed(2);
      }
      db.store = { ...db.store, whatsapp, hours, pickupTimes, depositPercent, slotCapacity, deliveryFee };
      saveData();
      return json(res, 200, { ok: true, store: db.store });
    }

    return json(res, 404, { error: 'Rota não encontrada.' });
  }

  return json(res, 404, { error: 'Rota não encontrada.' });
}

// ---------------------------------------------------------------- estático
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '));

  let urlPath, searchParams;
  try {
    const parsedUrl = new URL(req.url, 'http://localhost');
    urlPath = decodeURIComponent(parsedUrl.pathname);
    searchParams = parsedUrl.searchParams;
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Requisição inválida');
  }

  if (urlPath === '/health') return json(res, 200, { ok: true });

  if (urlPath.startsWith('/api/')) {
    try { return await handleApi(req, res, urlPath, searchParams); }
    catch (err) {
      console.error('Erro na API:', err.message);
      if (!res.headersSent) return json(res, 500, { error: 'Erro interno. Tente de novo.' });
      return res.end();
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Método não permitido');
  }

  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/painel' || urlPath.startsWith('/painel/')) urlPath = '/painel.html';

  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Acesso negado');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // Qualquer rota desconhecida cai na página principal.
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, index) => {
        if (err2) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Não encontrado');
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(req.method === 'HEAD' ? undefined : index);
      });
    }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=86400',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

server.listen(PORT, () => {
  console.log(`Açougue 500 no ar na porta ${PORT} (painel em /painel, dados em ${DATA_DIR})`);
});
