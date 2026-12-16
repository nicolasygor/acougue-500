// Testes do painel do dono — sobem o servidor local em porta livre,
// com DATA_DIR temporário. Rodar: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let portSeq = 18100 + Math.floor(Math.random() * 500);

function startServer(env) {
  const port = ++portSeq;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('servidor não subiu')), 8000);
    const check = async () => {
      try {
        const r = await fetch(base + '/health');
        if (r.ok) { clearTimeout(timer); return resolve({ child, base }); }
      } catch {}
      setTimeout(check, 100);
    };
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('servidor saiu com código ' + code)); });
    check();
  });
}
function stopServer(s) { return new Promise((r) => { s.child.once('exit', r); s.child.kill(); }); }

async function req(base, method, url, { body, cookie, panel } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (panel) headers['X-Acougue-Panel'] = '1';
  const r = await fetch(base + url, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  const setCookie = r.headers.get('set-cookie') || '';
  return { status: r.status, data, cookie: setCookie.split(';')[0] };
}

const OWNER = 'dono.teste@exemplo.com';
const SENHA = 'senha-de-teste-123';
let dataDir, srv, cookie;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-test-'));
});
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('cadastro recusado sem OWNER_EMAIL', async () => {
  const s = await startServer({ DATA_DIR: dataDir + '-sem-owner', SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres' });
  try {
    const r = await req(s.base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: true } });
    assert.strictEqual(r.status, 403);
    assert.match(r.data.error, /OWNER_EMAIL/);
    const st = await req(s.base, 'GET', '/api/auth/status');
    assert.strictEqual(st.data.registrationOpen, false);
  } finally { await stopServer(s); }
});

test('fluxo completo do dono + encomenda + persistência após restart', async (t) => {
  const env = {
    DATA_DIR: dataDir,
    OWNER_EMAIL: 'Dono.Teste@Exemplo.com', // maiúsculas de propósito
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  };
  srv = await startServer(env);
  const base = srv.base;

  await t.test('páginas respondem 200', async () => {
    const home = await fetch(base + '/');
    assert.strictEqual(home.status, 200);
    const homeHtml = await home.text();
    for (const texto of [
      'Kit burguer', 'R$ 69,90', 'kit casal 1', 'R$ 118,00',
      'kit casal 2', 'R$ 98,00', 'Kit econômico', 'R$ 179,90',
      'Kit churrasco', 'R$ 184,90', 'Kit semanal', 'R$ 209,90',
      'Kit fitness', 'R$ 239,90', 'Acém com osso', 'R$ 37,90/kg',
      'Alcatra miolo', 'R$ 64,90/kg',
    ]) assert.match(homeHtml, new RegExp(texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(homeHtml, /Kit churrasco p\/ (5|10|20) pessoas/);
    assert.match(homeHtml, /Carnes avulsas têm pedido mínimo de R\$ 100,00/);
    assert.match(homeHtml, /kits não têm mínimo/i);
    assert.match(homeHtml, /08:00 às 19:30/);
    assert.match(homeHtml, /domingo das/);
    assert.match(homeHtml, /08:00 às 12:30/);
    assert.match(homeHtml, /\.chip\.past[^{]*\{[^}]*line-through/);
    assert.match(homeHtml, /horário já passou/);
    const painel = await fetch(base + '/painel');
    assert.strictEqual(painel.status, 200);
    const html = await painel.text();
    assert.match(html, /Link da sua loja/);
    assert.match(html, /Compartilhar meu link/);
    assert.match(html, /Compras online/);
    assert.match(html, /Minimizar produtos/);
    assert.match(html, /Expandir produtos/);
    assert.match(html, /prod-cab/);
    assert.match(html, /aria-expanded/);
    assert.match(html, /primeiro horário 30 minutos depois de abrir/);
    assert.match(html, /Taxa de entrega \(R\$\)/);
    assert.match(html, /id="lojaTaxaEntrega"/);
    assert.match(homeHtml, /Como você quer receber\?/);
    assert.match(homeHtml, /🛵 Entrega/);
    assert.match(homeHtml, /🥩 Retirada/);
    assert.match(homeHtml, /Taxa de entrega/);
    assert.match(homeHtml, /Endereço: /);
    assert.match(html, /id="lojaSegSabAbre"/);
    assert.match(html, /id="lojaSegSabFecha"/);
    assert.doesNotMatch(html, /separados por vírgula/);
  });

  await t.test('painel sem login é recusado', async () => {
    assert.strictEqual((await req(base, 'GET', '/api/panel/orders')).status, 401);
    assert.strictEqual((await req(base, 'GET', '/api/panel/overview')).status, 401);
    assert.strictEqual((await req(base, 'GET', '/api/panel/metrics')).status, 401);
  });

  await t.test('cadastro com e-mail diferente do dono é recusado', async () => {
    const r = await req(base, 'POST', '/api/auth/register',
      { body: { email: 'outra.pessoa@exemplo.com', password: SENHA, termsAccepted: true } });
    assert.strictEqual(r.status, 403);
  });

  await t.test('cadastro sem aceite dos termos é recusado', async () => {
    const r = await req(base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: false } });
    assert.strictEqual(r.status, 400);
  });

  await t.test('cadastro do dono (e-mail sem diferenciar maiúsculas) + sessão', async () => {
    const r = await req(base, 'POST', '/api/auth/register',
      { body: { email: OWNER.toUpperCase(), password: SENHA, termsAccepted: true } });
    assert.strictEqual(r.status, 201);
    assert.ok(r.cookie.startsWith('acougue500_session='));
    cookie = r.cookie;
    const st = await req(base, 'GET', '/api/auth/status', { cookie });
    assert.strictEqual(st.data.authenticated, true);
    assert.strictEqual(st.data.registrationOpen, false);
  });

  await t.test('segundo cadastro é recusado (conta já existe)', async () => {
    const r = await req(base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: true } });
    assert.strictEqual(r.status, 409);
  });

  await t.test('login com senha errada: erro genérico', async () => {
    const r = await req(base, 'POST', '/api/auth/login',
      { body: { email: OWNER, password: 'senha-errada-123' } });
    assert.strictEqual(r.status, 401);
    assert.match(r.data.error, /incorretos/);
  });

  await t.test('limite de tentativas de login', async () => {
    let last;
    for (let i = 0; i < 6; i++) {
      last = await req(base, 'POST', '/api/auth/login',
        { body: { email: 'ninguem@exemplo.com', password: 'tentativa-' + i } });
    }
    assert.strictEqual(last.status, 429);
  });

  await t.test('login correto do dono', async () => {
    const r = await req(base, 'POST', '/api/auth/login',
      { body: { email: OWNER, password: SENHA } });
    assert.strictEqual(r.status, 200);
    cookie = r.cookie;
  });

  await t.test('kits dos prints e cortes com preço estão no painel', async () => {
    const r = await req(base, 'GET', '/api/panel/products', { cookie });
    assert.strictEqual(r.status, 200);
    const porId = Object.fromEntries(r.data.products.map((p) => [p.id, p]));
    const esperado = {
      'kit-burguer': ['Kit burguer', 69.90],
      'kit-casal-1': ['kit casal 1', 118.00],
      'kit-casal-2': ['kit casal 2', 98.00],
      'kit-eco': ['Kit econômico', 179.90],
      'kit-churrasco': ['Kit churrasco', 184.90],
      'kit-semanal': ['Kit semanal', 209.90],
      'kit-fitness': ['Kit fitness', 239.90],
      acem: ['Acém com osso', 37.90],
      alcatra: ['Alcatra miolo', 64.90],
    };
    for (const [id, [name, price]] of Object.entries(esperado)) {
      assert.strictEqual(porId[id].name, name, id);
      assert.strictEqual(porId[id].price, price, id);
      assert.strictEqual(porId[id].active, true, id);
    }
    assert.strictEqual(porId.kit5, undefined);
    assert.strictEqual(porId.kit10, undefined);
    assert.strictEqual(porId.kit20, undefined);
  });

  let orderId;
  await t.test('encomenda pública aparece no painel, com sinal de 50%', async () => {
    const amanha = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const r = await req(base, 'POST', '/api/orders', { body: {
      customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
      pickupDate: amanha, pickupTime: '10:00',
      items: [
        { productId: 'peito', name: 'Peito de frango sem osso', prep: 'Em filés', grams: 1000 },
        { productId: 'picanha', name: 'Picanha', prep: 'Fatiada', grams: 500 },
      ],
    }});
    assert.strictEqual(r.status, 201);
    orderId = r.data.id;
    const lista = await req(base, 'GET', '/api/panel/orders', { cookie });
    assert.strictEqual(lista.status, 200);
    const order = lista.data.orders.find((o) => o.id === orderId);
    assert.ok(order, 'encomenda no painel');
    assert.strictEqual(order.status, 'nova');
    assert.strictEqual(order.total, 24.90); // só o item com preço; picanha é preço do dia
    assert.strictEqual(order.hasUnpriced, true);
    assert.strictEqual(order.deposit, 12.45);
    const ov = await req(base, 'GET', '/api/panel/overview', { cookie });
    assert.strictEqual(ov.data.awaitingCount, 1);
  });

  await t.test('encomenda inválida é recusada', async () => {
    const r = await req(base, 'POST', '/api/orders', { body: {
      pickupDate: 'ontem', pickupTime: '25:99', items: [],
    }});
    assert.strictEqual(r.status, 400);
  });

  await t.test('mudar status da encomenda (e recusar pulo inválido)', async () => {
    const pulo = await req(base, 'PATCH', '/api/panel/orders/' + orderId,
      { body: { status: 'retirada' }, cookie, panel: true });
    assert.strictEqual(pulo.status, 400);
    const ok = await req(base, 'PATCH', '/api/panel/orders/' + orderId,
      { body: { status: 'confirmada' }, cookie, panel: true });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.data.order.status, 'confirmada');
  });

  await t.test('métricas de compras online', async () => {
    const r = await req(base, 'GET', '/api/panel/metrics', { cookie });
    assert.strictEqual(r.status, 200);
    const m = r.data.metrics;
    assert.strictEqual(m.totalOrders, 1);
    assert.strictEqual(m.validOrders, 1);
    assert.strictEqual(m.today.orders, 1);
    assert.strictEqual(m.last7Days.orders, 1);
    assert.strictEqual(m.month.orders, 1);
    assert.strictEqual(m.revenue, 24.90); // só item com preço
    assert.strictEqual(m.averageTicket, 24.90);
    assert.strictEqual(m.depositExpected, 12.45);
    assert.strictEqual(m.byStatus.confirmada, 1);
    assert.strictEqual(m.unpricedOrders, 1);
    assert.strictEqual(m.daily.length, 14);
    assert.strictEqual(m.daily[13].orders, 1);
    assert.strictEqual(m.topProducts[0].name, 'Peito de frango sem osso');
    assert.strictEqual(m.topProducts[0].grams, 1000);
  });

  await t.test('editar produto e loja', async () => {
    const p = await req(base, 'PATCH', '/api/panel/products/picanha',
      { body: { price: 89.90, active: true }, cookie, panel: true });
    assert.strictEqual(p.status, 200);
    assert.strictEqual(p.data.product.price, 89.90);
    const loja = await req(base, 'PUT', '/api/panel/store',
      { body: { whatsapp: '(41) 98888-7777', depositPercent: 50,
          hours: { segSab: { abre: '06:00', fecha: '18:00' },
                   domingo: { abre: '08:00', fecha: '12:30' } } },
        cookie, panel: true });
    assert.strictEqual(loja.status, 200);
    assert.deepStrictEqual(loja.data.store.hours.segSab, { abre: '06:00', fecha: '18:00' });
    // abre 06:00 -> primeira retirada 06:30, de 30 em 30 até fechar
    assert.strictEqual(loja.data.store.pickupTimes[0], '06:30');
    assert.strictEqual(loja.data.store.pickupTimes[1], '07:00');
    assert.strictEqual(loja.data.store.pickupTimes.at(-1), '18:00');
    assert.ok(!loja.data.store.pickupTimes.includes('06:00'));
  });

  await t.test('sair revoga a sessão no servidor', async () => {
    const out = await req(base, 'POST', '/api/auth/logout', { body: {}, cookie, panel: true });
    assert.strictEqual(out.status, 200);
    const depois = await req(base, 'GET', '/api/panel/orders', { cookie });
    assert.strictEqual(depois.status, 401);
  });

  await stopServer(srv);

  await t.test('restart: login, produto, loja e encomenda persistem', async () => {
    srv = await startServer(env);
    try {
      const login = await req(srv.base, 'POST', '/api/auth/login',
        { body: { email: OWNER, password: SENHA } });
      assert.strictEqual(login.status, 200);
      const produtos = await req(srv.base, 'GET', '/api/panel/products', { cookie: login.cookie });
      assert.strictEqual(produtos.data.products.find((p) => p.id === 'picanha').price, 89.90);
      const loja = await req(srv.base, 'GET', '/api/panel/store', { cookie: login.cookie });
      assert.strictEqual(loja.data.store.whatsapp, '41988887777'); // normalizado p/ dígitos
      assert.strictEqual(loja.data.store.slotCapacity, 3); // salvar a loja não apagou a capacidade
      const pedidos = await req(srv.base, 'GET', '/api/panel/orders', { cookie: login.cookie });
      assert.strictEqual(pedidos.data.orders.length, 1);
      assert.strictEqual(pedidos.data.orders[0].status, 'confirmada');
    } finally { await stopServer(srv); }
  });
});

test('banco antigo recebe os kits reais sem desfazer edição do dono', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-legado-'));
  fs.writeFileSync(path.join(dir, 'acougue500.json'), JSON.stringify({
    owner: null,
    sessions: [],
    products: [
      { id: 'picanha', name: 'Picanha', category: 'corte', unit: 'kg', price: 99.90, active: false },
      { id: 'alcatra', name: 'Alcatra', category: 'corte', unit: 'kg', price: null, active: true },
      { id: 'kit-eco', name: 'Kit econômico', category: 'kit', unit: 'un', price: 179.90, active: true },
      { id: 'kit5', name: 'Kit churrasco p/ 5 pessoas', category: 'kit', unit: 'un', price: null, active: true },
      { id: 'kit10', name: 'Kit churrasco p/ 10 pessoas', category: 'kit', unit: 'un', price: null, active: true },
      { id: 'kit20', name: 'Kit churrasco p/ 20 pessoas', category: 'kit', unit: 'un', price: null, active: true },
    ],
    store: { whatsapp: '', pickupTimes: ['10:00'], depositPercent: 50 },
    orders: [],
  }));
  const s = await startServer({
    DATA_DIR: dir,
    OWNER_EMAIL: OWNER,
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  });
  try {
    const cadastro = await req(s.base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: true } });
    assert.strictEqual(cadastro.status, 201);
    const r = await req(s.base, 'GET', '/api/panel/products', { cookie: cadastro.cookie });
    const porId = Object.fromEntries(r.data.products.map((p) => [p.id, p]));
    assert.strictEqual(porId.picanha.price, 99.90); // edição antiga preservada
    assert.strictEqual(porId.picanha.active, false);
    assert.strictEqual(porId.alcatra.name, 'Alcatra miolo');
    assert.strictEqual(porId.alcatra.price, 64.90);
    assert.strictEqual(porId.acem.price, 37.90);
    assert.strictEqual(porId['kit-burguer'].price, 69.90);
    assert.strictEqual(porId['kit-casal-1'].price, 118.00);
    assert.strictEqual(porId['kit-casal-2'].price, 98.00);
    assert.strictEqual(porId['kit-churrasco'].price, 184.90);
    assert.strictEqual(porId['kit-semanal'].price, 209.90);
    assert.strictEqual(porId['kit-fitness'].price, 239.90);
    assert.strictEqual(porId.kit5, undefined);
    assert.strictEqual(porId.kit10, undefined);
    assert.strictEqual(porId.kit20, undefined);
    // banco antigo sem slotCapacity: migração cai no padrão 3 por horário
    const lojaLegada = await req(s.base, 'GET', '/api/panel/store', { cookie: cadastro.cookie });
    assert.strictEqual(lojaLegada.data.store.slotCapacity, 3);

    const amanha = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const pedido = await req(s.base, 'POST', '/api/orders', { body: {
      customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
      pickupDate: amanha, pickupTime: '10:00',
      items: [
        { productId: 'kit-burguer', name: 'Kit burguer', qty: 1 },
        // carnes avulsas somando acima do mínimo de R$ 100 (64,90 + 37,90)
        { productId: 'alcatra', name: 'Alcatra miolo', prep: 'Em bifes', grams: 1000 },
        { productId: 'acem', name: 'Acém com osso', prep: 'Picado', grams: 1000 },
      ],
    }});
    assert.strictEqual(pedido.status, 201);
    const pedidos = await req(s.base, 'GET', '/api/panel/orders', { cookie: cadastro.cookie });
    const salvo = pedidos.data.orders.find((o) => o.id === pedido.data.id);
    assert.strictEqual(salvo.total, 172.70);
    assert.strictEqual(salvo.deposit, 86.35);
    assert.strictEqual(salvo.looseMeatTotal, 102.80);
  } finally {
    await stopServer(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pedido mínimo de R$ 100 só nas carnes avulsas, kits sem mínimo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-minimo-'));
  const s = await startServer({
    DATA_DIR: dir,
    OWNER_EMAIL: OWNER,
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  });
  const amanha = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const pedir = (items) => req(s.base, 'POST', '/api/orders', { body: {
    customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
    pickupDate: amanha, pickupTime: '10:00', items,
  }});
  try {
    // kit abaixo de R$ 100 sozinho: sem mínimo, aceita
    const kit = await pedir([{ productId: 'kit-burguer', name: 'Kit burguer', qty: 1 }]);
    assert.strictEqual(kit.status, 201);

    // carne avulsa abaixo do mínimo: recusa dizendo quanto falta
    const carne = await pedir([
      { productId: 'peito', name: 'Peito de frango sem osso', prep: 'Em filés', grams: 1000 },
    ]);
    assert.strictEqual(carne.status, 400);
    assert.match(carne.data.error, /Pedido mínimo de R\$ 100,00 nas carnes avulsas/);
    assert.match(carne.data.error, /Faltam R\$ 75,10/);

    // kit não completa o mínimo das carnes
    const misto = await pedir([
      { productId: 'kit-burguer', name: 'Kit burguer', qty: 1 },
      { productId: 'peito', name: 'Peito de frango sem osso', prep: 'Em filés', grams: 1000 },
    ]);
    assert.strictEqual(misto.status, 400);
    assert.match(misto.data.error, /Faltam R\$ 75,10/);

    // carnes somadas passando de R$ 100: aceita
    const acima = await pedir([
      { productId: 'moida', name: 'Carne moída 1ª', prep: 'Moída fina', grams: 2100 },
    ]);
    assert.strictEqual(acima.status, 201);

    // carne de preço do dia: entra, loja confirma valor e mínimo
    const precoDia = await pedir([
      { productId: 'picanha', name: 'Picanha', prep: 'Fatiada', grams: 500 },
    ]);
    assert.strictEqual(precoDia.status, 201);

    // carne por quantidade / kit por peso não escapam da regra
    const carneQty = await pedir([{ productId: 'moida', name: 'Carne moída 1ª', qty: 1 }]);
    assert.strictEqual(carneQty.status, 400);
    const kitPeso = await pedir([{ productId: 'kit-burguer', name: 'Kit burguer', grams: 500 }]);
    assert.strictEqual(kitPeso.status, 400);
  } finally {
    await stopServer(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retirada de 30 em 30 minutos no horário de funcionamento', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-horarios-'));
  const s = await startServer({
    DATA_DIR: dir,
    OWNER_EMAIL: OWNER,
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  });
  // datas futuras por dia da semana, no fuso da loja
  const spHoje = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const dataEm = (dias) => new Date(Date.parse(spHoje + 'T12:00:00Z') + dias * 86400000)
    .toISOString().slice(0, 10);
  const proximoDiaSemana = (alvo) => {
    for (let d = 1; d <= 7; d++) {
      if (new Date(dataEm(d) + 'T12:00:00Z').getUTCDay() === alvo) return dataEm(d);
    }
  };
  const domingo = proximoDiaSemana(0);
  const segunda = proximoDiaSemana(1);
  const pedir = (pickupDate, pickupTime) => req(s.base, 'POST', '/api/orders', { body: {
    customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
    pickupDate, pickupTime,
    items: [{ productId: 'kit-burguer', name: 'Kit burguer', qty: 1 }],
  }});
  try {
    const loja = await req(s.base, 'GET', '/api/store');
    assert.strictEqual(loja.status, 200);
    assert.deepStrictEqual(loja.data.hours, {
      segSab: { abre: '08:00', fecha: '19:30' },
      domingo: { abre: '08:00', fecha: '12:30' },
    });

    // abre 08:00 -> primeira retirada 08:30; na abertura não entra, no fechamento entra
    const naAbertura = await pedir(segunda, '08:00');
    assert.strictEqual(naAbertura.status, 400);
    assert.match(naAbertura.data.error, /das 08:30 às 19:30/);
    assert.strictEqual((await pedir(segunda, '08:30')).status, 201);
    assert.strictEqual((await pedir(segunda, '19:30')).status, 201);
    const foraGrade = await pedir(segunda, '10:15');
    assert.strictEqual(foraGrade.status, 400);
    assert.match(foraGrade.data.error, /das 08:30 às 19:30/);
    assert.strictEqual((await pedir(segunda, '20:00')).status, 400);

    // domingo abre 08:00 e fecha 12:30: retiradas das 08:30 às 12:30
    assert.strictEqual((await pedir(domingo, '08:00')).status, 400);
    assert.strictEqual((await pedir(domingo, '08:30')).status, 201);
    assert.strictEqual((await pedir(domingo, '12:30')).status, 201);
    const domingoTarde = await pedir(domingo, '13:00');
    assert.strictEqual(domingoTarde.status, 400);
    assert.match(domingoTarde.data.error, /das 08:30 às 12:30/);

    // hoje, horário que já passou não entra (quando já passou da 1ª retirada)
    const spAgora = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date());
    const [hh, mm] = spAgora.split(':').map(Number);
    if (hh * 60 + mm >= 9 * 60) {
      const passado = await pedir(spHoje, '08:30');
      assert.strictEqual(passado.status, 400);
      assert.match(passado.data.error, /já passou/);
    }
  } finally {
    await stopServer(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('demanda por horário: lota na capacidade, risca e libera ao cancelar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-demanda-'));
  const s = await startServer({
    DATA_DIR: dir,
    OWNER_EMAIL: OWNER,
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  });
  const spHoje = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const dataEm = (dias) => new Date(Date.parse(spHoje + 'T12:00:00Z') + dias * 86400000)
    .toISOString().slice(0, 10);
  const amanha = dataEm(1);
  const depois = dataEm(2);
  const pedir = (pickupDate, pickupTime, nome) => req(s.base, 'POST', '/api/orders', { body: {
    customerName: nome || 'Cliente Teste', customerPhone: '(41) 99999-0000',
    pickupDate, pickupTime,
    items: [{ productId: 'kit-burguer', name: 'Kit burguer', qty: 1 }],
  }});
  try {
    const cadastro = await req(s.base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: true } });
    assert.strictEqual(cadastro.status, 201);
    const dono = cadastro.cookie;

    // página e painel trazem o risco de lotado e o campo de capacidade
    const homeHtml = await (await fetch(s.base + '/')).text();
    assert.match(homeHtml, /\.chip\.full\{[^}]*line-through/);
    assert.match(homeHtml, /lotado/);
    assert.match(homeHtml, /\/api\/availability\?date=/);
    const painelHtml = await (await fetch(s.base + '/painel')).text();
    assert.match(painelHtml, /Encomendas por horário \(de 30 em 30 min\)/);
    assert.match(painelHtml, /id="lojaCapacidade"/);
    assert.match(painelHtml, /riscado em vermelho na página/);

    // disponibilidade: dia válido começa vazio, padrão 3; data inválida recusa
    const vazia = await req(s.base, 'GET', '/api/availability?date=' + amanha);
    assert.strictEqual(vazia.status, 200);
    assert.deepStrictEqual(vazia.data, { date: amanha, capacity: 3, fullTimes: [] });
    assert.strictEqual((await req(s.base, 'GET', '/api/availability')).status, 400);
    assert.strictEqual((await req(s.base, 'GET', '/api/availability?date=amanha')).status, 400);
    assert.strictEqual((await req(s.base, 'GET', '/api/availability?date=2026-02-30')).status, 400);

    // padrão 3: três entram no mesmo horário, a quarta lota
    const ids = [];
    for (const nome of ['Cliente Um', 'Cliente Dois', 'Cliente Três']) {
      const r = await pedir(amanha, '08:30', nome);
      assert.strictEqual(r.status, 201, nome);
      ids.push(r.data.id);
    }
    const quarta = await pedir(amanha, '08:30', 'Cliente Quatro');
    assert.strictEqual(quarta.status, 400);
    assert.match(quarta.data.error, /horário das 08:30 lotou/);
    assert.match(quarta.data.error, /Escolha outro horário/);

    // outro horário e outro dia não bloqueiam
    assert.strictEqual((await pedir(amanha, '09:00')).status, 201);
    assert.strictEqual((await pedir(depois, '08:30')).status, 201);

    // disponibilidade lista só o lotado, sem dado de cliente/encomenda
    const disp = await req(s.base, 'GET', '/api/availability?date=' + amanha);
    assert.strictEqual(disp.status, 200);
    assert.deepStrictEqual(disp.data, { date: amanha, capacity: 3, fullTimes: ['08:30'] });
    assert.doesNotMatch(JSON.stringify(disp.data), /Cliente|99999|kit-burguer/);
    const dispDepois = await req(s.base, 'GET', '/api/availability?date=' + depois);
    assert.deepStrictEqual(dispDepois.data.fullTimes, []);

    // cancelada libera a vaga
    const cancela = await req(s.base, 'PATCH', '/api/panel/orders/' + ids[0],
      { body: { status: 'cancelada' }, cookie: dono, panel: true });
    assert.strictEqual(cancela.status, 200);
    const reposicao = await pedir(amanha, '08:30', 'Cliente Reposição');
    assert.strictEqual(reposicao.status, 201);
    assert.deepStrictEqual(
      (await req(s.base, 'GET', '/api/availability?date=' + amanha)).data.fullTimes, ['08:30']);

    // retirada continua ocupando a demanda daquele horário
    for (const status of ['confirmada', 'pronta', 'retirada']) {
      const r = await req(s.base, 'PATCH', '/api/panel/orders/' + ids[1],
        { body: { status }, cookie: dono, panel: true });
      assert.strictEqual(r.status, 200, status);
    }
    assert.strictEqual((await pedir(amanha, '08:30')).status, 400);

    // salvar capacidade pelo painel (aba Loja) muda o limite na hora
    const salvarLoja = (extra) => req(s.base, 'PUT', '/api/panel/store', {
      body: {
        whatsapp: '(41) 98888-7777', depositPercent: 50,
        hours: { segSab: { abre: '08:00', fecha: '19:30' },
                 domingo: { abre: '08:00', fecha: '12:30' } },
        ...extra,
      },
      cookie: dono, panel: true,
    });
    const salva5 = await salvarLoja({ slotCapacity: 5 });
    assert.strictEqual(salva5.status, 200);
    assert.strictEqual(salva5.data.store.slotCapacity, 5);
    assert.strictEqual(salva5.data.store.whatsapp, '41988887777');
    const disp5 = await req(s.base, 'GET', '/api/availability?date=' + amanha);
    assert.deepStrictEqual(disp5.data, { date: amanha, capacity: 5, fullTimes: [] });
    assert.strictEqual((await pedir(amanha, '08:30')).status, 201);
    assert.strictEqual((await pedir(amanha, '08:30')).status, 201);
    assert.strictEqual((await pedir(amanha, '08:30')).status, 400); // lotou em 5

    // capacidade inválida é recusada e não mexe no valor salvo
    for (const invalida of [0, 51, 2.5, '5', null]) {
      const r = await salvarLoja({ slotCapacity: invalida });
      assert.strictEqual(r.status, 400, String(invalida));
      assert.match(r.data.error, /Encomendas por horário/);
    }
    const lojaDepois = await req(s.base, 'GET', '/api/panel/store', { cookie: dono });
    assert.strictEqual(lojaDepois.data.store.slotCapacity, 5);

    // salvar a loja sem a capacidade (ou só ela) não apaga as outras configs
    const semCapacidade = await salvarLoja({});
    assert.strictEqual(semCapacidade.status, 200);
    assert.strictEqual(semCapacidade.data.store.slotCapacity, 5);
    const soCapacidade = await req(s.base, 'PUT', '/api/panel/store',
      { body: { slotCapacity: 4 }, cookie: dono, panel: true });
    assert.strictEqual(soCapacidade.status, 200);
    assert.strictEqual(soCapacidade.data.store.slotCapacity, 4);
    assert.strictEqual(soCapacidade.data.store.whatsapp, '41988887777');
    assert.strictEqual(soCapacidade.data.store.depositPercent, 50);
    assert.deepStrictEqual(soCapacidade.data.store.hours.segSab, { abre: '08:00', fecha: '19:30' });
  } finally {
    await stopServer(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('entrega + retirada: endereço, taxa do servidor e limite por horário', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acougue500-entrega-'));
  const s = await startServer({
    DATA_DIR: dir,
    OWNER_EMAIL: OWNER,
    SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres',
  });
  const spHoje = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const amanha = new Date(Date.parse(spHoje + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const endereco = {
    street: 'Rua das Flores', number: '123', neighborhood: 'Iguaçu',
    complement: 'Casa 2', reference: 'Perto da praça',
  };
  const pedir = (extra) => req(s.base, 'POST', '/api/orders', { body: {
    customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
    pickupDate: amanha, pickupTime: '10:00',
    items: [{ productId: 'kit-burguer', name: 'Kit burguer', qty: 1 }],
    ...extra,
  }});
  try {
    const cadastro = await req(s.base, 'POST', '/api/auth/register',
      { body: { email: OWNER, password: SENHA, termsAccepted: true } });
    assert.strictEqual(cadastro.status, 201);
    const dono = cadastro.cookie;

    // taxa inicial de demonstração exposta pra página e pro painel
    const lojaPublica = await req(s.base, 'GET', '/api/store');
    assert.strictEqual(lojaPublica.data.deliveryFee, 8);
    const lojaPainel = await req(s.base, 'GET', '/api/panel/store', { cookie: dono });
    assert.strictEqual(lojaPainel.data.store.deliveryFee, 8);

    // entrega sem endereço (ou incompleto) é recusada
    const semEndereco = await pedir({ fulfillmentType: 'entrega' });
    assert.strictEqual(semEndereco.status, 400);
    assert.match(semEndereco.data.error, /Endereço de entrega incompleto/);
    const semBairro = await pedir({ fulfillmentType: 'entrega',
      address: { street: 'Rua A', number: '1' } });
    assert.strictEqual(semBairro.status, 400);
    // entrega sem nome/WhatsApp também recusa
    const semNome = await req(s.base, 'POST', '/api/orders', { body: {
      customerPhone: '(41) 99999-0000', fulfillmentType: 'entrega', address: endereco,
      pickupDate: amanha, pickupTime: '10:00',
      items: [{ productId: 'kit-burguer', name: 'Kit burguer', qty: 1 }],
    }});
    assert.strictEqual(semNome.status, 400);
    assert.match(semNome.data.error, /nome/);
    // tipo inválido recusa
    assert.strictEqual((await pedir({ fulfillmentType: 'motoboy' })).status, 400);

    // entrega completa: taxa vem do servidor (cliente tentar mandar taxa é ignorado),
    // total = kit 69,90 + taxa 8,00; sinal 50% sobre o total com taxa
    const entrega = await pedir({ fulfillmentType: 'entrega', address: endereco, deliveryFee: 0 });
    assert.strictEqual(entrega.status, 201);
    const lista1 = await req(s.base, 'GET', '/api/panel/orders', { cookie: dono });
    const salvo = lista1.data.orders.find((o) => o.id === entrega.data.id);
    assert.strictEqual(salvo.fulfillmentType, 'entrega');
    assert.deepStrictEqual(salvo.address, endereco);
    assert.strictEqual(salvo.subtotal, 69.90);
    assert.strictEqual(salvo.deliveryFee, 8);
    assert.strictEqual(salvo.total, 77.90);
    assert.strictEqual(salvo.deposit, 38.95);

    // retirada continua igual: sem endereço, sem taxa, total só dos itens
    const retirada = await pedir({ fulfillmentType: 'retirada', pickupTime: '10:30' });
    assert.strictEqual(retirada.status, 201);
    // sem o campo (cliente antigo) também vale retirada
    const legada = await pedir({ pickupTime: '11:00' });
    assert.strictEqual(legada.status, 201);
    const lista2 = await req(s.base, 'GET', '/api/panel/orders', { cookie: dono });
    const ret = lista2.data.orders.find((o) => o.id === retirada.data.id);
    assert.strictEqual(ret.fulfillmentType, 'retirada');
    assert.strictEqual(ret.address, null);
    assert.strictEqual(ret.deliveryFee, 0);
    assert.strictEqual(ret.total, 69.90);
    assert.strictEqual(ret.deposit, 34.95);
    const leg = lista2.data.orders.find((o) => o.id === legada.data.id);
    assert.strictEqual(leg.fulfillmentType, 'retirada');
    assert.strictEqual(leg.total, 69.90);

    // mínimo das carnes continua valendo na entrega (taxa não completa mínimo)
    const carneBarata = await req(s.base, 'POST', '/api/orders', { body: {
      customerName: 'Cliente Teste', customerPhone: '(41) 99999-0000',
      fulfillmentType: 'entrega', address: endereco,
      pickupDate: amanha, pickupTime: '11:30',
      items: [{ productId: 'peito', name: 'Peito de frango sem osso', prep: 'Em filés', grams: 1000 }],
    }});
    assert.strictEqual(carneBarata.status, 400);
    assert.match(carneBarata.data.error, /Pedido mínimo/);

    // limite por horário vale pra entrega e retirada juntas (capacidade padrão 3)
    assert.strictEqual((await pedir({ fulfillmentType: 'entrega', address: endereco, pickupTime: '12:00' })).status, 201);
    assert.strictEqual((await pedir({ fulfillmentType: 'retirada', pickupTime: '12:00' })).status, 201);
    assert.strictEqual((await pedir({ fulfillmentType: 'entrega', address: endereco, pickupTime: '12:00' })).status, 201);
    const lotouEntrega = await pedir({ fulfillmentType: 'entrega', address: endereco, pickupTime: '12:00' });
    assert.strictEqual(lotouEntrega.status, 400);
    assert.match(lotouEntrega.data.error, /lotou/);
    assert.match(lotouEntrega.data.error, /horário de entrega/);
    assert.strictEqual((await pedir({ fulfillmentType: 'retirada', pickupTime: '12:00' })).status, 400);

    // taxa editável no painel muda a próxima entrega; inválida recusa sem mexer
    const salvaTaxa = await req(s.base, 'PUT', '/api/panel/store',
      { body: { deliveryFee: 12.5 }, cookie: dono, panel: true });
    assert.strictEqual(salvaTaxa.status, 200);
    assert.strictEqual(salvaTaxa.data.store.deliveryFee, 12.5);
    assert.strictEqual(salvaTaxa.data.store.slotCapacity, 3); // não apagou o resto
    for (const invalida of [-1, 1001, '8', null]) {
      const r = await req(s.base, 'PUT', '/api/panel/store',
        { body: { deliveryFee: invalida }, cookie: dono, panel: true });
      assert.strictEqual(r.status, 400, String(invalida));
      assert.match(r.data.error, /Taxa de entrega/);
    }
    const entregaNovaTaxa = await pedir({ fulfillmentType: 'entrega', address: endereco, pickupTime: '12:30' });
    assert.strictEqual(entregaNovaTaxa.status, 201);
    const lista3 = await req(s.base, 'GET', '/api/panel/orders', { cookie: dono });
    const nova = lista3.data.orders.find((o) => o.id === entregaNovaTaxa.data.id);
    assert.strictEqual(nova.deliveryFee, 12.5);
    assert.strictEqual(nova.total, 82.40);
    assert.strictEqual(nova.deposit, 41.20);
    // taxa zero também é válida (entrega grátis)
    const taxaZero = await req(s.base, 'PUT', '/api/panel/store',
      { body: { deliveryFee: 0 }, cookie: dono, panel: true });
    assert.strictEqual(taxaZero.status, 200);
    assert.strictEqual(taxaZero.data.store.deliveryFee, 0);
  } finally {
    await stopServer(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('produção sem SESSION_SECRET forte não sobe', async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(++portSeq), NODE_ENV: 'production', SESSION_SECRET: 'curto', DATA_DIR: dataDir + '-prod' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const code = await new Promise((r) => child.once('exit', r));
  assert.notStrictEqual(code, 0);
});
