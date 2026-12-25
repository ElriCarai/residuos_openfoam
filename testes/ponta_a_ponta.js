// Ponta a ponta: 3 logs crescendo -> 3 comandos `residuos` -> git bare local -> painel.
// Uso: node testes/ponta_a_ponta.js   (nada sai para a rede; leva ~30 s)
'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const RAIZ = path.join(__dirname, '..');
const DOCS = path.join(RAIZ, 'docs');
const SCRIPT = path.join(RAIZ, 'agente', 'residuos.py');
const CHAVE = 'github_pat_TESTE123';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'residuos-e2e-'));
const BARE = path.join(TMP, 'dados.git');
const env = {
  ...process.env, HOME: TMP, RESIDUOS_HOME: path.join(TMP, 'casa'), GIT_CONFIG_GLOBAL: os.devnull,
  GIT_CONFIG_NOSYSTEM: '1', PYTHONDONTWRITEBYTECODE: '1',
};
const git = (...a) => execFileSync('git', ['--git-dir=' + BARE, ...a], { env, encoding: 'utf8', maxBuffer: 1 << 26 });
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
async function ate(cond, oque, ms = 40000) {
  const fim = Date.now() + ms;
  while (!(await cond())) {
    assert.ok(Date.now() < fim, 'tempo esgotado: ' + oque);
    await dormir(100);
  }
}

// ---------- logs sintéticos, com o gabarito guardado à parte ----------

const CAMPOS = ['Ux', 'Uy', 'p', 'k'];
function caso(nome) {
  fs.mkdirSync(path.join(TMP, 'caminho-secreto', nome), { recursive: true });
  const arquivo = path.join(TMP, 'caminho-secreto', nome, 'log.simpleFoam');
  fs.writeFileSync(arquivo, 'Exec   : simpleFoam -parallel\nHost   : "host-secreto"\nCase   : ' + path.dirname(arquivo) +
    '\nsigFpe : Enabling floating point exception trapping (FOAM_SIGFPE).\n');
  return { nome, arquivo, passos: [] };
}

// acrescenta n passos; `nan` faz o último divergir
function crescer(c, n, nan = false) {
  let texto = '';
  for (let j = 0; j < n; j++) {
    const i = c.passos.length + 1;
    const campos = {};
    texto += 'Time = ' + i + 's\n\n';
    CAMPOS.forEach((nome, k) => {
      const ruim = nan && j === n - 1 && nome === 'p';
      const inicial = ruim ? 'nan' : ((1 + ((i * 7 + k * 13) % 89) / 10) * Math.pow(10, -1 - k - (i % 3))).toPrecision(11);
      const final = ruim ? 'nan' : (Number(inicial) / 997).toPrecision(11);
      const it = 1 + ((i + k) % 9);
      campos[nome] = { inicial: Number(inicial), final: Number(final), iteracoes: it };
      texto += 'smoothSolver:  Solving for ' + nome + ', Initial residual = ' + inicial + ', Final residual = ' + final + ', No Iterations ' + it + '\n';
      // segunda resolução no mesmo passo: deve ser ignorada
      if (nome === 'p' && !ruim) texto += 'GAMG:  Solving for p, Initial residual = 0.5, Final residual = 0.25, No Iterations 99\n';
    });
    texto += 'ExecutionTime = ' + i + '.5 s  ClockTime = ' + i + ' s\n\n';
    c.passos.push(campos);
  }
  fs.appendFileSync(c.arquivo, texto);
}

// ---------- o que o painel deve mostrar ----------

const sci = (v) => (!Number.isFinite(v) ? '—' : Number(v.toPrecision(3)).toExponential(2));

async function conferir(page, c, completos, estado) {
  await page.locator('.sim', { hasText: c.nome }).click();
  await page.waitForFunction((n) => document.getElementById('nome-sim').textContent === n, c.nome);
  assert.match(await page.locator('#estado-sim').innerText(), estado);
  const numeros = await page.locator('#numeros').innerText();
  assert.match(numeros, new RegExp('Passo\\n+' + completos + '\\n'));
  assert.match(numeros, new RegExp('Tempo simulado\\n+' + completos + '\\n'));
  const linhas = await page.locator('#linhas-tabela tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((x) => x.textContent)));
  const ultimo = c.passos[completos - 1];
  assert.deepEqual(linhas, CAMPOS.map((n) => [n, sci(ultimo[n].inicial), sci(ultimo[n].final), String(ultimo[n].iteracoes)]));
  // pontos do gráfico, lidos pela dica (início, amostra antiga, fim)
  await page.locator('#area').focus();
  for (const tecla of ['Home', 'ArrowRight', 'ArrowRight', 'End', 'ArrowLeft']) {
    await page.keyboard.press(tecla);
    const dica = await page.locator('#dica').innerText();
    const passo = Number(/Passo (\d+)/.exec(dica)[1]);
    for (const n of CAMPOS) {
      const visto = new RegExp('(?:^|\\n)' + n + '\\s+(\\S+)').exec(dica)[1];
      assert.equal(visto, sci(c.passos[passo - 1][n].inicial), `${c.nome} passo ${passo} ${n}`);
    }
  }
}

const servidor = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const arq = path.join(DOCS, path.normalize(p === '/' ? '/index.html' : p));
  fs.readFile(arq, (erro, corpo) => {
    const tipo = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(arq)];
    res.writeHead(erro ? 404 : 200, { 'Content-Type': tipo || 'application/octet-stream' });
    res.end(erro ? '' : corpo);
  });
});

const processos = [];
let browser;

async function principal() {
  execFileSync('git', ['init', '--quiet', '--bare', BARE], { env });
  execFileSync('python3', [SCRIPT, 'configurar', '--repositorio', BARE, '--maquina', 'Teste'], { env });

  const [fim, nan, vivo] = ['caso_fim', 'caso_nan', 'caso_vivo'].map(caso);
  crescer(fim, 5); crescer(nan, 5); crescer(vivo, 1800);
  for (const c of [fim, nan, vivo]) {
    // recebe a pasta do caso; o nome vem dela
    const p = spawn('python3', [SCRIPT, path.dirname(c.arquivo), '--intervalo', '20'], { env });
    c.saida = '';
    p.stdout.on('data', (d) => { c.saida += d; });
    p.stderr.on('data', (d) => { c.saida += d; });
    c.processo = p;
    c.codigo = new Promise((r) => p.on('exit', r));
    processos.push(p);
  }
  const ramos = () => git('for-each-ref', 'refs/heads/sim', '--format=%(refname) %(objectname)').split('\n').filter(Boolean).map((l) => l.split(' '));
  const ler = (nome) => JSON.parse(git('show', 'refs/heads/sim/teste--' + nome + ':dados.json'));
  await ate(() => ramos().length === 3, 'primeiro envio das 3');

  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  browser = await chromium.launch();
  const page = await browser.newPage();
  const erros = [];
  page.on('pageerror', (e) => erros.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') erros.push(m.text()); });
  await page.clock.install({ time: Date.now() });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://api.github.com/**', (rota) => {
    const pedido = rota.request();
    const u = new URL(pedido.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, accept' };
    if (pedido.method() === 'OPTIONS') return rota.fulfill({ status: 204, headers });
    assert.equal(pedido.headers().authorization, 'Bearer ' + CHAVE);
    if (u.pathname === '/repos/dono/dados/git/matching-refs/heads/sim/') {
      return rota.fulfill({ headers, json: ramos().map(([ref, sha]) => ({ ref, object: { sha } })) });
    }
    assert.equal(u.pathname, '/repos/dono/dados/contents/dados.json');
    const sha = u.searchParams.get('ref');
    assert.match(sha, /^[0-9a-f]{40}$/);
    return rota.fulfill({ headers, body: git('show', sha + ':dados.json') });
  });
  await page.addInitScript((chave) => {
    localStorage.setItem('residuos:repo', 'dono/dados');
    localStorage.setItem('residuos:chave', chave);
  }, CHAVE);
  await page.goto('http://127.0.0.1:' + servidor.address().port + '/');
  await page.locator('.sim').nth(2).waitFor();
  assert.equal(await page.locator('#contagem').innerText(), '3 rodando de 3');
  await page.locator('#todos').click();

  // os três crescem ao mesmo tempo, em pedaços que cortam linhas ao meio
  for (let i = 0; i < 4; i++) { crescer(fim, 3); crescer(nan, 2); crescer(vivo, 50); await dormir(150); }
  fs.appendFileSync(fim.arquivo, 'End\n\n');
  crescer(nan, 1, true);
  fs.appendFileSync(nan.arquivo, 'Floating point exception (core dumped)\n');
  crescer(vivo, 1);
  fs.appendFileSync(vivo.arquivo, 'Time = 9999s\n\nsmoothSolver:  Solving for Ux, Initial resi'); // linha parcial

  assert.equal(await fim.codigo, 0, fim.saida);
  assert.equal(await nan.codigo, 0, nan.saida);
  const completos = vivo.passos.length; // o passo 9999 fecha o último inteiro
  await ate(() => ler('caso_vivo').passos === completos, 'segundo envio do caso vivo');

  await page.clock.fastForward(31000); // só o temporizador do próprio painel
  await page.waitForFunction(() => document.getElementById('contagem').textContent === '1 rodando de 3');
  await conferir(page, fim, fim.passos.length, /Terminou/);
  await conferir(page, nan, nan.passos.length, /Divergiu/);
  await conferir(page, vivo, completos, /Rodando/);

  vivo.processo.kill('SIGINT');
  assert.equal(await vivo.codigo, 0, vivo.saida);
  await page.clock.fastForward(31000);
  await page.waitForFunction(() => document.getElementById('estado-sim').textContent.includes('Não acompanhada'));
  assert.deepEqual(erros, []);

  // no repositório: uma branch por caso, um commit sem pai, só dados.json, sem host nem caminho
  for (const [ref] of ramos()) {
    assert.equal(git('rev-list', '--count', ref).trim(), '1');
    assert.equal(git('ls-tree', '--name-only', ref).trim(), 'dados.json');
    assert.doesNotMatch(git('show', ref + ':dados.json'), /host-secreto|caminho-secreto|residuos-e2e/);
  }
}

const limite = setTimeout(() => { console.log('FALHOU: passou de 60 s'); processos.forEach((p) => p.kill('SIGKILL')); process.exit(1); }, 60000);
const inicio = Date.now();
principal()
  .then(() => console.log('ok     ponta a ponta (' + Math.round((Date.now() - inicio) / 1000) + ' s)'))
  .catch((e) => { process.exitCode = 1; console.log('FALHOU ponta a ponta\n' + e.stack); })
  .finally(async () => {
    clearTimeout(limite);
    processos.forEach((p) => p.kill('SIGKILL'));
    await browser?.close();
    servidor.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  });
