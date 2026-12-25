// Testes do painel (docs/). Uso: node testes/painel.js [pasta-para-screenshots]
// A API do GitHub é sempre interceptada: nada sai para a rede.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const DOCS = path.join(__dirname, '..', 'docs');
const SHOTS = process.argv[2];
const TIPOS = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
const REPO = 'ElriCarai/residuos_dados';
const CHAVE = 'github_pat_TESTE123';

const servidor = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const arq = path.join(DOCS, path.normalize(p));
  fs.readFile(arq, (erro, corpo) => {
    res.writeHead(erro ? 404 : 200, { 'Content-Type': TIPOS[path.extname(arq)] || 'application/octet-stream' });
    res.end(erro ? '' : corpo);
  });
});

function dados(nome, extra = {}) {
  return {
    v: 1, nome, maquina: 'Mac Studio', solver: 'simpleFoam', estado: 'rodando', acompanhando: true,
    atualizado: new Date().toISOString(), passos: 3, tempo: '3', relogio_s: 12, tolerancia: null,
    x: { passo: [1, 2, 3], tempo: [1, 2, 3] },
    campos: [
      { nome: 'Ux', inicial: [1, 0.1, 0.01], ultimo: { inicial: 0.01, final: 1e-4, iteracoes: 2 } },
      { nome: 'p', inicial: [1, null, 0.02], ultimo: { inicial: 0.02, final: 1e-4, iteracoes: 7 } },
      { nome: 'Uz', inicial: [0, 0, 0], ultimo: { inicial: 0, final: 0, iteracoes: 0 } },
    ],
    fim_log: 'Time = 3', ...extra,
  };
}

let base;
let browser;
const testes = [];
const teste = (nome, fn) => testes.push([nome, fn]);

// Página nova, com fontes e API interceptadas. `gh` controla as respostas.
async function abrir({ url = '', viewport = { width: 1440, height: 1230 }, comChave = false, gh = {}, fontes = false } = {}) {
  const contexto = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await contexto.newPage();
  const registro = { erros: [], refs: 0, conteudos: [], pedidos: [] };
  page.on('console', (m) => { registro.pedidos.push(m.text()); if (m.type() === 'error') registro.erros.push(m.text()); });
  page.on('pageerror', (e) => registro.erros.push(String(e)));
  if (!fontes) await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://api.github.com/**', async (rota) => {
    const pedido = rota.request();
    const u = new URL(pedido.url());
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, accept', 'access-control-expose-headers': 'x-ratelimit-remaining, retry-after' };
    if (pedido.method() === 'OPTIONS') return rota.fulfill({ status: 204, headers: cors });
    assert.ok(!pedido.url().includes(CHAVE), 'chave na URL');
    assert.equal(pedido.headers().authorization, 'Bearer ' + CHAVE);
    if (gh.queda) return rota.abort('internetdisconnected');
    if (gh.status) return rota.fulfill({ status: gh.status, headers: { ...cors, ...gh.headers }, json: { message: gh.mensagem || 'x' } });
    if (u.pathname.endsWith('/git/matching-refs/heads/sim/')) {
      registro.refs++;
      return rota.fulfill({ headers: cors, json: Object.entries(gh.sims || {}).map(([id, s]) => ({ ref: 'refs/heads/sim/' + id, object: { sha: s.sha } })) });
    }
    assert.ok(u.pathname.endsWith('/contents/dados.json'), u.pathname);
    assert.equal(pedido.headers().accept, 'application/vnd.github.raw+json');
    const sha = u.searchParams.get('ref');
    registro.conteudos.push(sha);
    const sim = Object.values(gh.sims).find((s) => s.sha === sha);
    return rota.fulfill({ headers: cors, body: typeof sim.corpo === 'string' ? sim.corpo : JSON.stringify(sim.corpo) });
  });
  if (comChave) {
    await contexto.addInitScript(([repo, chave]) => {
      if (!sessionStorage.getItem('ja')) {
        localStorage.setItem('residuos:repo', repo);
        localStorage.setItem('residuos:chave', chave);
        sessionStorage.setItem('ja', '1');
      }
    }, [REPO, CHAVE]);
  }
  await page.goto(base + url);
  return { page, registro, contexto };
}

// simula a aba voltando a ficar visível (dispara uma consulta imediata)
const voltar = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const semLateral = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'rolagem lateral');
const textoDe = (page, sel) => page.locator(sel).innerText();

async function foto(page, nome) {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(SHOTS, nome + '.png'), fullPage: true });
}

teste('demo: 4 simulações e troca por clique', async () => {
  const { page, registro, contexto } = await abrir({ url: '?demo', fontes: Boolean(SHOTS) });
  await page.locator('.sim').nth(3).waitFor();
  assert.equal(await page.locator('.sim').count(), 4);
  assert.match(await textoDe(page, '#aviso-demo'), /dados fictícios/);
  assert.equal(await textoDe(page, '#contagem'), '2 rodando de 4');
  assert.match(await textoDe(page, '#maquinas'), /○ Cluster, sem sinal há 2 h/);
  assert.match(await textoDe(page, '#maquinas'), /● Mac Studio/);
  assert.equal(await textoDe(page, '#nome-sim'), 'naca0012_alfa8');
  assert.match(await textoDe(page, '.tol'), /tolerância 1e-5/);
  await page.locator('#area').hover({ position: { x: 500, y: 150 } });
  assert.match(await textoDe(page, '#dica'), /Passo \d+\ntempo \d+/);
  await foto(page, 'desktop');
  await page.mouse.move(0, 0);
  await page.locator('#area').focus();
  await page.keyboard.press('End');
  assert.match(await textoDe(page, '#dica'), /Passo 1840/);
  await page.keyboard.press('ArrowLeft');
  assert.match(await textoDe(page, '#dica'), /Passo 1839/);
  await page.keyboard.press('Home');
  assert.match(await textoDe(page, '#dica'), /Passo 1\n/);
  await page.getByRole('button', { name: 'Trecho final' }).click();
  assert.equal(await page.locator('#eixo-x span').first().innerText(), '1341');
  await page.locator('.sim', { hasText: 'barragem_malha_fina' }).click();
  await page.waitForFunction(() => document.getElementById('nome-sim').textContent === 'barragem_malha_fina');
  assert.equal(new URL(page.url()).hash, '#mac-studio--barragem_malha_fina');
  assert.match(await textoDe(page, '#estado-sim'), /✕ Divergiu/);
  assert.equal(await page.locator('.tol').isVisible(), false);
  await page.reload();
  await page.locator('.sim').nth(3).waitFor();
  assert.equal(await textoDe(page, '#nome-sim'), 'barragem_malha_fina');
  assert.deepEqual(registro.erros, []);
  await contexto.close();
});

teste('64 campos: busca, limite de 8, cor estável e sempre zero', async () => {
  const { page, registro, contexto } = await abrir({ url: '?demo#workstation--mistura_especies', fontes: Boolean(SHOTS) });
  await page.locator('#linhas path').first().waitFor();
  assert.equal(await page.locator('#linhas path').count(), 7);
  assert.equal(await textoDe(page, '#abrir-outros'), 'Outros campos (57)');
  await page.locator('#abrir-outros').click();
  await page.locator('#busca').fill('especie07');
  assert.equal(await page.locator('#lista-outros button').count(), 1);
  await page.locator('#lista-outros button').click();
  assert.equal(await page.locator('#linhas path').count(), 8);
  const cor = () => page.locator('#linhas path[data-campo="Y_especie07"]').getAttribute('stroke');
  assert.equal(await cor(), '#eb6263');
  await page.locator('#busca').fill('especie08');
  await page.locator('#lista-outros button').click();
  assert.match(await textoDe(page, '#limite'), /Máximo de 8/);
  assert.equal(await page.locator('#linhas path').count(), 8);
  await page.locator('#campos button', { hasText: 'Ux' }).click();
  assert.equal(await cor(), '#eb6263');
  await page.locator('#lista-outros button').click();
  assert.equal(await page.locator('#linhas path[data-campo="Y_especie08"]').getAttribute('stroke'), '#338ced');
  await page.locator('#busca').fill('inerte01');
  assert.ok(await page.locator('#lista-outros button').isDisabled());
  assert.match(await textoDe(page, '#lista-outros'), /sempre zero/);
  await page.locator('#busca').fill('');
  await foto(page, 'desktop-64');
  assert.equal(await page.locator('#linhas-tabela tr').count(), 8);
  await page.locator('#todos').click();
  assert.equal(await page.locator('#linhas-tabela tr').count(), 64);
  await page.reload();
  await page.locator('#linhas path[data-campo="Y_especie08"]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#linhas path[data-campo="Ux"]').count(), 0);
  assert.deepEqual(registro.erros, []);
  await contexto.close();
});

teste('tela de chave, entrar, estado vazio e sair', async () => {
  const gh = { sims: {} };
  const { page, registro, contexto } = await abrir({ gh, fontes: Boolean(SHOTS) });
  assert.ok(await page.locator('#tela-chave').isVisible());
  assert.ok(!(await page.locator('#painel').isVisible()));
  assert.equal(await page.locator('#repo').inputValue(), REPO);
  assert.equal(await page.locator('#chave').getAttribute('type'), 'password');
  await foto(page, 'chave');
  await page.locator('#chave').fill(CHAVE);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.locator('#vazio').waitFor();
  assert.match(await textoDe(page, '#vazio'), /residuos log\.simpleFoam/);
  assert.equal(await page.evaluate(() => localStorage.getItem('residuos:chave')), CHAVE);
  await page.getByRole('button', { name: 'Sair' }).click();
  assert.ok(await page.locator('#tela-chave').isVisible());
  assert.equal(await page.evaluate(() => localStorage.getItem('residuos:chave')), null);
  assert.ok(registro.pedidos.every((t) => !t.includes(CHAVE)), 'chave no console');
  assert.deepEqual(registro.erros, []);
  await contexto.close();
});

// O Chromium registra sozinho no console as respostas 4xx e as quedas de rede.
const soRede = (erros) => assert.deepEqual(erros.filter((e) => !e.startsWith('Failed to load resource')), []);

for (const [nome, gh, padrao] of [
  ['401', { status: 401 }, /inválida ou vencida/],
  ['404', { status: 404 }, /não encontrado/],
  ['403 sem permissão', { status: 403 }, /Sem permissão/],
]) {
  teste(nome + ' volta para a tela de chave com mensagem', async () => {
    const { page, registro, contexto } = await abrir({ comChave: true, gh });
    await page.locator('#erro-chave').waitFor();
    assert.match(await textoDe(page, '#erro-chave'), padrao);
    soRede(registro.erros);
    await contexto.close();
  });
}

for (const [nome, gh] of [
  ['403 com limite', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }],
  ['429', { status: 429 }],
]) {
  teste(nome + ' avisa sobre o limite', async () => {
    const { page, registro, contexto } = await abrir({ comChave: true, gh });
    await page.locator('#aviso').waitFor();
    assert.match(await textoDe(page, '#aviso'), /Limite de consultas/);
    soRede(registro.erros);
    await contexto.close();
  });
}

teste('409 (repositório vazio) mostra o estado vazio', async () => {
  const { page, registro, contexto } = await abrir({ comChave: true, gh: { status: 409 } });
  await page.locator('#vazio').waitFor();
  assert.ok(!(await page.locator('#aviso').isVisible()));
  soRede(registro.erros);
  await contexto.close();
});

teste('SHA inalterado não rebaixa; queda de rede mantém os dados; branch removida sai', async () => {
  const gh = { sims: { 'mac--a': { sha: 'a1', corpo: dados('caso_a') }, 'mac--b': { sha: 'b1', corpo: dados('caso_b') } } };
  const { page, registro, contexto } = await abrir({ comChave: true, gh });
  await page.locator('.sim').nth(1).waitFor();
  await Promise.all([page.waitForResponse(/matching-refs/), voltar(page)]);
  await page.waitForTimeout(150);
  assert.equal(registro.refs, 2);
  assert.deepEqual([...registro.conteudos].sort(), ['a1', 'b1']);

  gh.queda = true;
  await voltar(page);
  await page.locator('#aviso').waitFor();
  assert.match(await textoDe(page, '#aviso'), /Sem conexão/);
  assert.equal(await page.locator('.sim').count(), 2);

  gh.queda = false;
  gh.sims['mac--a'] = { sha: 'a2', corpo: dados('caso_a', { estado: 'terminou' }) };
  delete gh.sims['mac--b'];
  await voltar(page);
  await page.locator('#aviso').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelectorAll('.sim').length === 1);
  assert.deepEqual(registro.conteudos.slice(2), ['a2']);
  assert.match(await textoDe(page, '#estado-sim'), /Terminou/);
  soRede(registro.erros);
  await contexto.close();
});

teste('dados defeituosos, texto hostil, sem sinal e não acompanhada', async () => {
  const hostil = '<img src=x onerror=window.invadido=1>';
  const antigo = new Date(Date.now() - 13 * 60000).toISOString();
  const gh = {
    sims: {
      'mac--hostil': { sha: 'h', corpo: dados(hostil, { maquina: hostil, solver: hostil, fim_log: hostil }) },
      'mac--quebrado': { sha: 'q', corpo: '{nao é json' },
      'mac--futuro': { sha: 'f', corpo: dados('futuro', { v: 2 }) },
      'mac--velho': { sha: 'v', corpo: dados('velho', { atualizado: antigo }) },
      'mac--morto': { sha: 'm', corpo: dados('morto', { log_modificado: new Date(Date.now() - 2 * 3600000).toISOString() }) },
      'mac--solto': { sha: 's', corpo: dados('solto', { acompanhando: false }) },
    },
  };
  const { page, registro, contexto } = await abrir({ url: '#mac--hostil', comChave: true, gh });
  await page.locator('.sim').nth(3).waitFor();
  assert.equal(await page.locator('.sim').count(), 4);
  assert.equal(await textoDe(page, '#nome-sim'), hostil);
  assert.equal(await textoDe(page, '#log'), hostil);
  assert.equal(await page.locator('img').count(), 0);
  assert.equal(await page.evaluate(() => window.invadido), undefined);
  assert.match(await textoDe(page, '#aviso'), /ilegíveis em: mac--(quebrado|futuro), mac--(quebrado|futuro)/);
  assert.match(await textoDe(page, '.sim:has-text("velho")'), /sem sinal/);
  assert.match(await textoDe(page, '.sim:has-text("morto")'), /log parado/);
  assert.match(await textoDe(page, '.sim:has-text("solto")'), /não acompanhada/);
  assert.match(await page.locator('.sim').first().innerText(), /rodando/);
  assert.ok(await page.locator('#campos button', { hasText: 'Uz' }).isDisabled());
  assert.deepEqual(registro.erros, []);
  await contexto.close();
});

teste('diálogo monta o comando com aspas de shell', async () => {
  const { page, registro, contexto } = await abrir({ url: '?demo', fontes: Boolean(SHOTS) });
  await contexto.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('.sim').first().waitFor();
  await page.locator('#abrir-novo').click();
  assert.equal(await textoDe(page, '#comando'), 'residuos log.simpleFoam --nome novo_caso');
  await page.locator('#novo-log').fill('~/meu caso/log.pisoFoam');
  await page.locator('#novo-nome').fill("asa d'água");
  const esperado = "residuos ~/'meu caso/log.pisoFoam' --nome 'asa d'\\''água'";
  assert.equal(await textoDe(page, '#comando'), esperado);
  await page.locator('#copiar').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), esperado);
  await foto(page, 'dialogo');
  await page.locator('#fechar-novo').click();
  assert.deepEqual(registro.erros, []);
  await contexto.close();
});

teste('390 px sem rolagem lateral', async () => {
  const viewport = { width: 390, height: 844 };
  const { page, registro, contexto } = await abrir({ url: '?demo', viewport, fontes: Boolean(SHOTS) });
  await page.locator('.sim').nth(3).waitFor();
  await semLateral(page);
  await foto(page, 'celular');
  await page.locator('#area').click({ position: { x: 250, y: 100 } });
  await semLateral(page);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'celular-toque.png') });
  await page.locator('.sim', { hasText: 'mistura_especies' }).click();
  await page.locator('#abrir-outros').click();
  await page.locator('#todos').click();
  await semLateral(page);
  await foto(page, 'celular-64');
  await page.locator('#abrir-novo').click();
  await semLateral(page);
  assert.deepEqual(registro.erros, []);
  await contexto.close();
  const chave = await abrir({ viewport });
  await semLateral(chave.page);
  await chave.contexto.close();
});

(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + servidor.address().port + '/';
  browser = await chromium.launch();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let falhas = 0;
  for (const [nome, fn] of testes) {
    try {
      await fn();
      console.log('ok     ' + nome);
    } catch (e) {
      falhas++;
      console.log('FALHOU ' + nome + '\n' + e.stack);
    }
  }
  await browser.close();
  servidor.close();
  console.log(`${testes.length - falhas}/${testes.length} testes passaram`);
  process.exitCode = falhas ? 1 : 0;
})();
