'use strict';
(function () {
  const API = 'https://api.github.com';
  const CORES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  const PREFERIDOS = ['Ux', 'Uy', 'Uz', 'p', 'p_rgh', 'h', 'e', 'T', 'k', 'epsilon', 'omega', 'nuTilda'];
  const ESTADOS = {
    rodando: ['▶', 'rodando', 'Rodando, ao vivo'],
    terminou: ['■', 'terminou', 'Terminou'],
    convergiu: ['✓', 'convergiu', 'Convergiu'],
    divergiu: ['✕', 'divergiu', 'Divergiu'],
    erro: ['!', 'erro', 'Erro no solver'],
    semsinal: ['?', 'sem sinal', 'Sem sinal'],
    logparado: ['‖', 'log parado', 'Log parado'],
    parada: ['‖', 'não acompanhada', 'Não acompanhada'],
  };
  const SEM_SINAL_MS = 12 * 60 * 1000;
  const LOG_PARADO_MS = 30 * 60 * 1000; // log sem escrita nova: solver morto ou passo muito lento
  const INTERVALO_MS = 30000;
  const DEMOS = ['mac-studio--naca0012_alfa8', 'workstation--mistura_especies', 'cluster--duto_curva90', 'mac-studio--barragem_malha_fina'];
  const DEMO_REF = Date.parse('2026-01-01T12:00:00Z');

  const { el, sci } = window.Grafico;
  const $ = (id) => document.getElementById(id);
  const demo = new URLSearchParams(location.search).has('demo');

  const guarda = {
    ler(k) { try { return localStorage.getItem(k); } catch { return null; } },
    gravar(k, v) { try { localStorage.setItem(k, v); } catch { /* sem armazenamento */ } },
    apagar(k) { try { localStorage.removeItem(k); } catch { /* sem armazenamento */ } },
  };

  let sessao = null; // { repo, chave, sims: Map(id -> {sha, dados, ruim}), carregado, controle }
  let selecionada = null;
  let trecho = 'tudo';
  let mostrarTodos = false;
  let relogio = null;
  const escolhas = new Map(); // id -> [[campo, índice da cor]]

  // ---------- dados ----------

  const numero = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const positivo = (v) => (numero(v) !== null && v > 0 ? v : null);
  const texto = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

  // Lança erro se o dados.json não servir.
  function normalizar(d) {
    if (!d || d.v !== 1) throw new Error('versão');
    if (typeof d.nome !== 'string' || typeof d.maquina !== 'string' || !(d.estado in ESTADOS)) throw new Error('formato');
    if (!d.x || !Array.isArray(d.x.passo) || !Array.isArray(d.campos) || Number.isNaN(Date.parse(d.atualizado))) throw new Error('formato');
    const passo = d.x.passo;
    if (!passo.every((p) => numero(p) !== null)) throw new Error('formato');
    const tempo = Array.isArray(d.x.tempo) ? d.x.tempo : [];
    const vistos = new Set();
    const campos = [];
    for (const c of d.campos) {
      if (!c || typeof c.nome !== 'string' || !Array.isArray(c.inicial)) throw new Error('formato');
      if (vistos.has(c.nome)) continue;
      vistos.add(c.nome);
      const valores = passo.map((_, i) => positivo(c.inicial[i]));
      const u = c.ultimo || {};
      campos.push({
        nome: c.nome, valores, vazio: !valores.some((v) => v !== null) && !positivo(u.inicial),
        ultimo: { inicial: numero(u.inicial), final: numero(u.final), iteracoes: numero(u.iteracoes) },
      });
    }
    return {
      nome: d.nome, maquina: d.maquina, solver: texto(d.solver), estado: d.estado,
      acompanhando: d.acompanhando !== false, atualizado: Date.parse(d.atualizado),
      semEscrita: Date.parse(d.atualizado) - Date.parse(d.log_modificado) || 0,
      passos: numero(d.passos), tempo: texto(d.tempo), relogio: numero(d.relogio_s),
      tolerancia: positivo(d.tolerancia), passo, tempos: passo.map((_, i) => numero(tempo[i])),
      campos, log: texto(d.fim_log),
    };
  }

  class Falha extends Error {
    constructor(tipo, mensagem, ate) { super(mensagem); this.tipo = tipo; this.ate = ate; }
  }

  async function pedir(s, caminho, opcoes, aceita) {
    let r;
    try {
      r = await fetch(API + caminho, {
        ...opcoes,
        signal: s.controle.signal,
        headers: { Authorization: 'Bearer ' + s.chave, Accept: aceita },
      });
    } catch {
      throw new Falha('temporaria', 'Sem conexão com o GitHub. Tentando de novo.');
    }
    if (r.ok || r.status === 409) return r;
    if (r.status === 401) throw new Falha('chave', 'Chave inválida ou vencida. Crie outra no GitHub.');
    if (r.status === 404) throw new Falha('repo', 'Repositório não encontrado, ou a chave não tem permissão nele.');
    if (r.status === 403 || r.status === 429) {
      const espera = Number(r.headers.get('retry-after'));
      const zerou = r.headers.get('x-ratelimit-remaining') === '0';
      let corpo = '';
      try { corpo = String((await r.json()).message); } catch { /* sem corpo */ }
      if (r.status === 429 || zerou || espera || /rate limit/i.test(corpo)) {
        const ate = espera ? Date.now() + espera * 1000 : zerou ? Number(r.headers.get('x-ratelimit-reset')) * 1000 : 0;
        throw new Falha('temporaria', 'Limite de consultas do GitHub atingido. Aguarde alguns minutos.', ate);
      }
      throw new Falha('repo', 'Sem permissão. Confira se a chave tem “Contents: Read-only” neste repositório.');
    }
    throw new Falha('temporaria', 'O GitHub não respondeu (erro ' + r.status + '). Tentando de novo.');
  }

  async function consultar(s) {
    const base = '/repos/' + s.repo.split('/').map(encodeURIComponent).join('/');
    const r = await pedir(s, base + '/git/matching-refs/heads/sim/', { cache: 'no-store' }, 'application/vnd.github+json');
    let refs = [];
    if (r.status !== 409) {
      try { refs = await r.json(); } catch { refs = null; }
      if (!Array.isArray(refs)) throw new Falha('temporaria', 'Resposta inesperada do GitHub. Tentando de novo.');
    }
    const vivas = new Map();
    for (const ref of refs) {
      const m = /^refs\/heads\/sim\/(.+)$/.exec(ref && ref.ref);
      if (m && ref.object && typeof ref.object.sha === 'string') vivas.set(m[1], ref.object.sha);
    }
    for (const id of s.sims.keys()) if (!vivas.has(id)) s.sims.delete(id);

    const novas = [...vivas].filter(([id, sha]) => s.sims.get(id)?.sha !== sha);
    const resultados = await Promise.allSettled(novas.map(async ([id, sha]) => {
      const resposta = await pedir(s, base + '/contents/dados.json?ref=' + encodeURIComponent(sha), {}, 'application/vnd.github.raw+json');
      let corpo;
      try { corpo = await resposta.text(); } catch { throw new Falha('temporaria', 'Sem conexão com o GitHub. Tentando de novo.'); }
      try {
        s.sims.set(id, { sha, dados: normalizar(JSON.parse(corpo)), ruim: false });
      } catch {
        s.sims.set(id, { sha, dados: s.sims.get(id)?.dados || null, ruim: true });
      }
    }));
    const falhas = resultados.filter((x) => x.status === 'rejected').map((x) => x.reason);
    if (falhas.length) {
      // 404 num arquivo (branch sem dados.json) não é problema da chave
      const grave = falhas.find((f) => f.tipo === 'chave');
      if (grave) throw grave;
      const passageira = falhas.find((f) => f.tipo === 'temporaria');
      if (passageira) throw passageira;
    }
  }

  async function carregarDemo(s) {
    await Promise.all(DEMOS.map(async (id) => {
      if (s.sims.has(id)) return;
      try {
        const r = await fetch('demo/' + id + '.json');
        const dados = normalizar(await r.json());
        s.sims.set(id, { dados, original: dados.atualizado });
      } catch {
        throw new Falha('temporaria', 'Não foi possível carregar a demonstração.');
      }
    }));
    // datas relativas a agora
    for (const sim of s.sims.values()) sim.dados.atualizado = sim.original + (Date.now() - DEMO_REF);
  }

  async function atualizar() {
    clearTimeout(relogio);
    const s = sessao;
    if (!s || document.hidden) return;
    if (s.ocupada) return;
    s.ocupada = true;
    try {
      if (s.esperarAte > Date.now()) return;
      await (demo ? carregarDemo(s) : consultar(s));
      if (s !== sessao) return;
      s.carregado = true;
      s.erro = '';
    } catch (e) {
      if (s !== sessao) return;
      if (e.tipo === 'chave' || e.tipo === 'repo') { telaChave(e.message); return; }
      s.erro = e.tipo ? e.message : 'Falha ao atualizar. Tentando de novo.';
      s.esperarAte = e.ate || 0;
    } finally {
      s.ocupada = false;
      if (s === sessao && !document.hidden) {
        desenharTudo();
        relogio = setTimeout(atualizar, INTERVALO_MS);
      }
    }
  }

  // ---------- apresentação ----------

  function estadoDe(d) {
    if (d.estado !== 'rodando') return d.estado;
    if (!d.acompanhando) return 'parada';
    if (Date.now() - d.atualizado > SEM_SINAL_MS) return 'semsinal';
    return d.semEscrita > LOG_PARADO_MS ? 'logparado' : 'rodando';
  }

  function ha(quando) {
    const s = Math.max(0, Math.round((Date.now() - quando) / 1000));
    if (s < 60) return 'há ' + s + ' s';
    if (s < 3600) return 'há ' + Math.floor(s / 60) + ' min';
    if (s < 48 * 3600) return 'há ' + Math.floor(s / 3600) + ' h';
    return 'há ' + Math.floor(s / 86400) + ' dias';
  }

  function duracao(s) {
    if (s === null) return '—';
    s = Math.round(s);
    if (s >= 3600) return Math.floor(s / 3600) + ' h ' + Math.floor((s % 3600) / 60) + ' min';
    if (s >= 60) return Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
    return s + ' s';
  }

  const ordenadas = () => [...sessao.sims]
    .filter(([, s]) => s.dados)
    .sort(([, a], [, b]) => (estadoDe(b.dados) === 'rodando') - (estadoDe(a.dados) === 'rodando') || b.dados.atualizado - a.dados.atualizado);

  // troca o conteúdo sem perder o foco do teclado
  function trocar(caixa, filhos) {
    const foco = caixa.contains(document.activeElement) ? document.activeElement.dataset.chave : null;
    caixa.replaceChildren(...filhos);
    if (foco !== null) [...caixa.querySelectorAll('[data-chave]')].find((e) => e.dataset.chave === foco)?.focus();
  }

  function miniatura(d) {
    const NS = 'http://www.w3.org/2000/svg';
    const pontos = d.passo.map((p, i) => {
      let pior = 0;
      for (const c of d.campos) if (c.valores[i] > pior) pior = c.valores[i];
      return pior ? [p, Math.log10(pior)] : null;
    });
    const ys = pontos.filter(Boolean).map((p) => p[1]);
    const lo = ys.reduce((a, b) => Math.min(a, b), Infinity);
    const hi = ys.reduce((a, b) => Math.max(a, b), -Infinity);
    const x0 = d.passo[0];
    const x1 = d.passo[d.passo.length - 1];
    let traco = '';
    let solto = true;
    for (const ponto of pontos) {
      if (!ponto) { solto = true; continue; }
      const x = x1 > x0 ? ((ponto[0] - x0) / (x1 - x0)) * 64 : 32;
      const y = hi > lo ? 2 + ((hi - ponto[1]) / (hi - lo)) * 20 : 12;
      traco += (solto ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
      solto = false;
    }
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of [['width', 64], ['height', 24], ['viewBox', '0 0 64 24'], ['fill', 'none'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', traco);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    svg.append(path);
    return svg;
  }

  function selo(estado, longo) {
    const [icone, curto, grande] = ESTADOS[estado];
    const s = el('span', 'st-' + estado);
    const i = el('span', '', icone);
    i.setAttribute('aria-hidden', 'true');
    s.append(i, ' ' + (longo ? grande : curto));
    return s;
  }

  function desenharLista(lista) {
    trocar($('lista'), lista.map(([id, { dados: d }]) => {
      const b = el('button', 'sim');
      b.type = 'button';
      b.dataset.chave = id;
      const ligada = id === selecionada;
      b.setAttribute('aria-pressed', String(ligada));
      const nome = el('span', 'sim-nome');
      const marca = el('span', 'sim-marca', ligada ? '>' : '');
      marca.setAttribute('aria-hidden', 'true');
      nome.append(marca, el('span', 'quebra', d.nome));
      const meio = el('span', 'sim-meio');
      meio.append(selo(estadoDe(d)), miniatura(d));
      b.append(nome, meio, el('span', 'sim-maq', d.maquina));
      b.addEventListener('click', () => escolher(id));
      return b;
    }));
    const rodando = lista.filter(([, s]) => estadoDe(s.dados) === 'rodando').length;
    $('contagem').textContent = rodando + ' rodando de ' + lista.length;
  }

  function desenharMaquinas(lista) {
    const ultimas = new Map();
    for (const [, { dados: d }] of lista) ultimas.set(d.maquina, Math.max(d.atualizado, ultimas.get(d.maquina) || 0));
    $('maquinas').replaceChildren(...[...ultimas].sort(([a], [b]) => a.localeCompare(b)).map(([nome, quando]) =>
      el('li', '', Date.now() - quando <= SEM_SINAL_MS ? '● ' + nome : '○ ' + nome + ', sem sinal ' + ha(quando))));
  }

  // ---------- campos ----------

  const chaveEscolha = (id) => 'residuos:campos:' + (demo ? 'demo' : sessao.repo) + ':' + id;

  function escolhaDe(id, d) {
    let salva = escolhas.get(id);
    if (!salva) {
      try {
        const j = JSON.parse(guarda.ler(chaveEscolha(id)));
        if (Array.isArray(j)) salva = j.filter((p) => Array.isArray(p) && CORES[p[1]]);
      } catch { /* escolha ilegível */ }
      if (salva) escolhas.set(id, salva);
    }
    const podem = new Set(d.campos.filter((c) => !c.vazio).map((c) => c.nome));
    if (salva) return salva.filter(([n]) => podem.has(n)).slice(0, CORES.length);
    let inicio = PREFERIDOS.filter((n) => podem.has(n));
    if (!inicio.length) inicio = [...podem].slice(0, 6);
    return inicio.slice(0, CORES.length).map((n, i) => [n, i]);
  }

  function alternar(id, d, nome) {
    const atual = escolhaDe(id, d);
    let nova;
    if (atual.some(([n]) => n === nome)) {
      nova = atual.filter(([n]) => n !== nome);
    } else {
      if (atual.length >= CORES.length) {
        $('limite').textContent = 'Máximo de 8 campos. Desligue um para ligar outro.';
        $('limite').hidden = false;
        return;
      }
      const usadas = new Set(atual.map((p) => p[1]));
      nova = [...atual, [nome, CORES.findIndex((_, i) => !usadas.has(i))]];
    }
    $('limite').hidden = true;
    escolhas.set(id, nova);
    guarda.gravar(chaveEscolha(id), JSON.stringify(nova));
    desenharSim();
  }

  function comCor(nome, cor) {
    const s = el('span', 'com-cor');
    const t = el('span', 'traco');
    if (cor) t.style.background = cor;
    s.append(t, el('span', '', nome));
    return s;
  }

  function botaoCampo(id, d, campo, cor) {
    const b = el('button', 'campo-bt');
    b.type = 'button';
    b.dataset.chave = campo.nome;
    b.setAttribute('aria-pressed', String(Boolean(cor)));
    b.disabled = campo.vazio;
    b.append(...comCor(campo.nome, cor).childNodes);
    if (campo.vazio) b.append(el('span', 'fraco', 'sempre zero'));
    b.addEventListener('click', () => alternar(id, d, campo.nome));
    return b;
  }

  // ---------- simulação selecionada ----------

  function desenharSim() {
    const sim = sessao.sims.get(selecionada);
    if (!sim?.dados) return;
    const id = selecionada;
    const d = sim.dados;
    const estado = estadoDe(d);
    const cores = new Map(escolhaDe(id, d).map(([n, i]) => [n, CORES[i]]));

    $('nome-sim').textContent = d.nome;
    $('sub-sim').textContent = (d.solver ? d.solver + ' em ' : '') + d.maquina;
    $('estado-sim').replaceChildren(selo(estado, true));

    const preferidos = PREFERIDOS.map((n) => d.campos.find((c) => c.nome === n)).filter(Boolean);
    const outros = d.campos.filter((c) => !PREFERIDOS.includes(c.nome));
    const topo = [...preferidos, ...outros.filter((c) => cores.has(c.nome))];
    trocar($('campos'), topo.map((c) => botaoCampo(id, d, c, cores.get(c.nome))));
    $('abrir-outros').hidden = !outros.length;
    $('abrir-outros').textContent = 'Outros campos (' + outros.length + ')';
    if (!outros.length) fecharOutros();
    const busca = $('busca').value.trim().toLowerCase();
    trocar($('lista-outros'), outros.filter((c) => c.nome.toLowerCase().includes(busca)).map((c) => botaoCampo(id, d, c, cores.get(c.nome))));
    if (!$('lista-outros').children.length) $('lista-outros').append(el('span', 'fraco', 'Nenhum campo com esse nome.'));

    window.Grafico.desenhar({
      passo: d.passo, tempo: d.tempos, trecho, tolerancia: d.tolerancia,
      series: d.campos.filter((c) => cores.has(c.nome)).map((c) => ({ nome: c.nome, cor: cores.get(c.nome), valores: c.valores })),
    });

    let pior = null;
    for (const c of d.campos) if (c.ultimo.inicial !== null && (!pior || c.ultimo.inicial > pior.ultimo.inicial)) pior = c;
    $('numeros').replaceChildren(...[
      ['Passo', d.passos === null ? '—' : String(d.passos)],
      ['Tempo simulado', d.tempo || '—'],
      ['Maior resíduo agora', pior ? pior.nome + ' ' + sci(pior.ultimo.inicial) : '—'],
      ['Tempo de relógio', duracao(d.relogio)],
      ['Atualizado', ha(d.atualizado)],
      ...(estadoDe(d) === 'logparado' ? [['Última escrita no log', ha(d.atualizado - d.semEscrita)]] : []),
    ].map(([k, v]) => {
      const div = el('div');
      div.append(el('dt', '', k), el('dd', '', v));
      return div;
    }));

    $('titulo-tabela').textContent = d.passos === null ? 'Último passo' : 'Passo ' + d.passos;
    $('todos').setAttribute('aria-pressed', String(mostrarTodos));
    $('caixa-tabela').classList.toggle('todos', mostrarTodos);
    $('linhas-tabela').replaceChildren(...d.campos.filter((c) => mostrarTodos || cores.has(c.nome)).map((c) => {
      const tr = el('tr');
      const th = el('th');
      th.scope = 'row';
      th.append(comCor(c.nome, cores.get(c.nome)));
      const u = c.ultimo;
      tr.append(th, el('td', '', sci(u.inicial)), el('td', '', sci(u.final)), el('td', '', u.iteracoes === null ? '—' : String(u.iteracoes)));
      return tr;
    }));

    $('titulo-log').textContent = 'tail -f log.' + (d.solver || 'solver');
    if ($('log').textContent !== d.log) $('log').textContent = d.log;
  }

  function desenharTudo() {
    const s = sessao;
    const lista = ordenadas();
    const ruins = [...s.sims].filter(([, x]) => x.ruim).map(([id]) => id);
    const avisos = [];
    if (s.erro) avisos.push(s.erro);
    if (ruins.length) avisos.push('Dados ilegíveis em: ' + ruins.join(', ') + '.');
    $('aviso').textContent = avisos.join(' ');
    $('aviso').hidden = !avisos.length;
    $('carregando').hidden = s.carregado || lista.length > 0 || Boolean(s.erro);
    $('vazio').hidden = !(s.carregado && !s.sims.size);
    $('conteudo').hidden = !lista.length;
    desenharMaquinas(lista);
    if (!lista.length) return;
    const pedida = location.hash.slice(1);
    if (s.sims.get(pedida)?.dados) selecionada = pedida;
    else if (!s.sims.get(selecionada)?.dados) selecionada = lista[0][0];
    desenharLista(lista);
    desenharSim();
  }

  function fecharOutros() {
    $('outros').hidden = true;
    $('abrir-outros').setAttribute('aria-expanded', 'false');
  }

  function escolher(id) {
    if (location.hash.slice(1) !== id) location.hash = id; // hashchange redesenha
  }

  function trocouSelecao() {
    if (!sessao) return;
    window.Grafico.esconder();
    $('busca').value = '';
    $('limite').hidden = true;
    fecharOutros();
    desenharTudo();
  }

  // ---------- telas ----------

  function encerrar() {
    clearTimeout(relogio);
    sessao?.controle.abort();
    sessao = null;
    selecionada = null;
    escolhas.clear();
  }

  function telaChave(erro) {
    const repo = sessao?.repo || guarda.ler('residuos:repo');
    encerrar();
    if ($('novo').open) $('novo').close();
    $('painel').hidden = true;
    $('tela-chave').hidden = false;
    if (repo) $('repo').value = repo;
    $('chave').value = '';
    $('erro-chave').textContent = erro || '';
    $('erro-chave').hidden = !erro;
  }

  function abrirPainel(repo, chave) {
    encerrar();
    sessao = { repo, chave, sims: new Map(), carregado: false, erro: '', esperarAte: 0, controle: new AbortController() };
    $('tela-chave').hidden = true;
    $('painel').hidden = false;
    $('aviso-demo').hidden = !demo;
    $('sair').textContent = demo ? 'Sair da demonstração' : 'Sair';
    desenharTudo();
    atualizar();
  }

  function aspas(v) {
    if (/^[A-Za-z0-9_./-]+$/.test(v)) return v;
    if (v.startsWith('~/')) return '~/' + aspas(v.slice(2));
    return "'" + v.replaceAll("'", "'\\''") + "'";
  }

  function montarComando() {
    let log = $('novo-log').value.trim() || 'log.simpleFoam';
    if (log.startsWith('-')) log = './' + log;
    const nome = $('novo-nome').value.trim() || 'novo_caso';
    $('comando').textContent = 'residuos ' + aspas(log) + ' --nome ' + aspas(nome);
    $('copiar').textContent = 'Copiar comando';
  }

  function iniciar() {
    window.Grafico.iniciar();
    $('form-chave').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const repo = $('repo').value.trim();
      const chave = $('chave').value.trim();
      const problema = !/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')
        ? 'Escreva o repositório como dono/nome.'
        : !/^[\x21-\x7e]+$/.test(chave) ? 'Cole a chave do GitHub.' : '';
      if (problema) {
        $('erro-chave').textContent = problema;
        $('erro-chave').hidden = false;
        return;
      }
      guarda.gravar('residuos:repo', repo);
      guarda.gravar('residuos:chave', chave);
      $('chave').value = '';
      abrirPainel(repo, chave);
    });
    $('sair').addEventListener('click', () => {
      if (demo) { location.href = location.pathname; return; }
      guarda.apagar('residuos:chave');
      history.replaceState(null, '', location.pathname);
      telaChave('');
    });
    $('abrir-outros').addEventListener('click', () => {
      const abrir = $('outros').hidden;
      $('outros').hidden = !abrir;
      $('abrir-outros').setAttribute('aria-expanded', String(abrir));
      if (abrir) $('busca').focus();
    });
    $('busca').addEventListener('input', desenharSim);
    $('faixa-x').addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      trecho = b.dataset.faixa;
      for (const x of $('faixa-x').children) x.setAttribute('aria-pressed', String(x === b));
      desenharSim();
    });
    $('todos').addEventListener('click', () => { mostrarTodos = !mostrarTodos; desenharSim(); });

    $('abrir-novo').addEventListener('click', () => { montarComando(); $('novo').showModal(); });
    $('fechar-novo').addEventListener('click', () => $('novo').close());
    $('novo-log').addEventListener('input', montarComando);
    $('novo-nome').addEventListener('input', montarComando);
    $('copiar').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('comando').textContent);
        $('copiar').textContent = 'Copiado ✓';
      } catch {
        getSelection().selectAllChildren($('comando'));
        $('copiar').textContent = 'Selecionado: copie';
      }
    });

    window.addEventListener('hashchange', trocouSelecao);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(relogio);
      else atualizar();
    });
    window.addEventListener('online', atualizar);

    if (demo) { abrirPainel('', ''); return; }
    const repo = guarda.ler('residuos:repo');
    const chave = guarda.ler('residuos:chave');
    if (repo && chave) abrirPainel(repo, chave);
    else telaChave('');
  }

  iniciar();
})();
