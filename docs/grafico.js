'use strict';
// Gráfico log10 em SVG; o eixo x segue o número do passo.
(function () {
  const SVG = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);
  const el = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  };
  const sci = (v) => (v === null || v === undefined ? '—' : v === 0 ? '0' : v.toExponential(2));
  const rotuloDecada = (k) => (k === 0 ? '1' : '1e' + k);

  let modelo = null; // { passo, tempo, series: [{nome, cor, valores}], indices, x0, x1 }
  let marcado = null; // número do passo sob o cursor

  function posX(p) {
    return modelo.x1 > modelo.x0 ? (p - modelo.x0) / (modelo.x1 - modelo.x0) : 0.5;
  }

  function caminho(pontos, x, y) {
    let d = '';
    let trecho = 0;
    const fecha = () => { if (trecho === 1) d += 'h0.01'; trecho = 0; };
    for (const [p, v] of pontos) {
      if (v === null) { fecha(); continue; }
      d += (trecho ? 'L' : 'M') + x(p).toFixed(1) + ' ' + y(v).toFixed(1);
      trecho++;
    }
    fecha();
    return d;
  }

  function desenhar({ passo, tempo, series, trecho, tolerancia }) {
    let indices = passo.map((_, i) => i);
    if (trecho === 'fim' && passo.length) {
      const corte = passo[passo.length - 1] - 500;
      indices = indices.filter((i) => passo[i] > corte);
    }
    let min = Infinity;
    let max = -Infinity;
    for (const s of series) {
      for (const i of indices) {
        const v = s.valores[i];
        if (v === null || v === undefined) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    const temPontos = min <= max;
    if (!temPontos) { min = 1e-6; max = 1; }
    if (tolerancia) { min = Math.min(min, tolerancia); max = Math.max(max, tolerancia); }
    const lo = Math.floor(Math.log10(min) + 1e-9);
    let hi = Math.ceil(Math.log10(max) - 1e-9);
    if (hi <= lo) hi = lo + 1;
    const frac = (v) => (hi - Math.log10(v)) / (hi - lo);

    modelo = {
      passo, tempo, series, indices,
      x0: indices.length ? passo[indices[0]] : 0,
      x1: indices.length ? passo[indices[indices.length - 1]] : 0,
    };

    const pulo = Math.ceil((hi - lo) / 9);
    const grade = [];
    for (let k = hi; k >= lo; k -= pulo) {
      const g = el('div', 'linha-grade');
      g.style.top = ((hi - k) / (hi - lo)) * 100 + '%';
      g.append(el('span', '', rotuloDecada(k)));
      grade.push(g);
    }
    $('grade').replaceChildren(...grade);

    $('linhas').replaceChildren(...series.map((s) => {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', caminho(indices.map((i) => [passo[i], s.valores[i] ?? null]), (x) => posX(x) * 1000, (v) => frac(v) * 400));
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', s.cor);
      p.setAttribute('stroke-width', '2');
      p.setAttribute('stroke-linejoin', 'round');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('vector-effect', 'non-scaling-stroke');
      p.setAttribute('data-campo', s.nome);
      return p;
    }));

    $('tol').hidden = !tolerancia;
    if (tolerancia) {
      $('tol').style.top = frac(tolerancia) * 100 + '%';
      $('tol').firstElementChild.textContent = 'tolerância ' + tolerancia.toExponential().replace('e+', 'e');
    }
    $('sem-pontos').hidden = temPontos;

    const marcas = [];
    if (indices.length) {
      const n = modelo.x1 > modelo.x0 ? 4 : 0;
      for (let q = 0; q <= n; q++) marcas.push(el('span', '', String(Math.round(modelo.x0 + (n ? q / n : 0) * (modelo.x1 - modelo.x0)))));
    }
    $('eixo-x').replaceChildren(...marcas);
    mostrar(marcado);
  }

  // índice (em modelo.indices) do ponto mais próximo do passo p
  function maisProximo(p) {
    const ids = modelo.indices;
    let a = 0;
    let b = ids.length - 1;
    while (a < b) {
      const m = (a + b) >> 1;
      if (modelo.passo[ids[m]] < p) a = m + 1; else b = m;
    }
    if (a > 0 && p - modelo.passo[ids[a - 1]] <= modelo.passo[ids[a]] - p) a--;
    return a;
  }

  function mostrar(p) {
    if (p === null || !modelo || !modelo.indices.length) {
      $('cursor').hidden = $('dica').hidden = true;
      return;
    }
    const i = modelo.indices[maisProximo(p)];
    marcado = modelo.passo[i];
    const x = posX(marcado);
    $('cursor').hidden = false;
    $('cursor').style.left = x * 100 + '%';
    const tempo = modelo.tempo[i];
    const dica = $('dica');
    dica.replaceChildren(
      el('div', 'dica-titulo', 'Passo ' + marcado),
      el('div', 'dica-tempo', tempo === null || tempo === undefined ? 'tempo —' : 'tempo ' + tempo),
      ...modelo.series.map((s) => {
        const linha = el('div', 'dica-linha');
        const nome = el('span', 'com-cor');
        const traco = el('span', 'traco');
        traco.style.background = s.cor;
        nome.append(traco, el('span', '', s.nome));
        linha.append(nome, el('span', '', sci(s.valores[i])));
        return linha;
      }),
    );
    dica.hidden = false;
    const largura = $('area').clientWidth;
    let esq = x * largura + 12;
    if (esq + dica.offsetWidth > largura) esq = x * largura - 12 - dica.offsetWidth;
    dica.style.left = Math.max(0, Math.min(esq, largura - dica.offsetWidth)) + 'px';
  }

  function esconder() {
    marcado = null;
    mostrar(null);
    $('leitura').textContent = '';
  }

  function iniciar() {
    const area = $('area');
    const aponta = (ev) => {
      if (!modelo || !modelo.indices.length) return;
      const r = area.getBoundingClientRect();
      const q = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      mostrar(modelo.x0 + q * (modelo.x1 - modelo.x0));
    };
    area.addEventListener('pointermove', aponta);
    area.addEventListener('pointerdown', aponta);
    area.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') esconder(); });
    area.addEventListener('blur', esconder);
    area.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { esconder(); return; }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key) || !modelo || !modelo.indices.length) return;
      ev.preventDefault();
      const ultimo = modelo.indices.length - 1;
      let k = marcado === null ? ultimo : maisProximo(marcado) + (ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowRight' ? 1 : 0);
      if (ev.key === 'Home') k = 0;
      if (ev.key === 'End') k = ultimo;
      mostrar(modelo.passo[modelo.indices[Math.max(0, Math.min(ultimo, k))]]);
      $('leitura').textContent = [...$('dica').children].map((c) => c.textContent).join(', ');
    });
  }

  window.Grafico = { iniciar, desenhar, esconder, el, sci };
})();
