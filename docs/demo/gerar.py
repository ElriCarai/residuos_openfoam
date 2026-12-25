#!/usr/bin/env python3
"""Gera as simulações fictícias do modo demonstração (formato de FORMATO.md).

As datas são relativas a REFERENCIA; o painel as desloca para o momento de abrir
(DEMO_REF em app.js).
"""
import json
import math
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

REFERENCIA = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
PASTA = Path(__file__).resolve().parent


def data(segundos_antes):
    return (REFERENCIA - timedelta(seconds=segundos_antes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def pontos(passos):
    """Últimos 500 passos inteiros, mais uma amostra espaçada dos anteriores."""
    corte = max(passos - 500, 0)
    salto = max(corte // 120, 1)
    return list(range(1, corte + 1, salto)) + list(range(corte + 1, passos + 1))


def sig(v):
    return float(f"{v:.2e}")


def simulacao(arquivo, nome, maquina, solver, estado, passos, dt, campos, idade,
              tipo="estacionario", tolerancia=None, relogio=0):
    rnd = random.Random(arquivo)
    x = pontos(passos)
    lista = []
    for j, campo in enumerate(campos):
        ruido, valores = 0.0, []
        for p in x:
            ruido = ruido * 0.85 + (rnd.random() - 0.5) * 0.1
            if tipo == "transiente":
                e = -1.6 - (j % 8) * 0.33 - 0.9 * (1 - math.exp(-p / 40)) + 0.2 * math.sin(p / 14 + j)
            else:
                queda = 4.6 + (j % 4) * 0.32
                e = -0.1 - (j % 8) * 0.13 - queda * (1 - math.exp(-p / (passos / 3.5))) \
                    + 0.08 * math.sin(p / 11 + j) * math.exp(-p / passos * 2)
            if tipo == "diverge" and p > passos * 0.6:
                e += ((p - passos * 0.6) / (passos * 0.13)) ** 2
            valores.append(sig(10 ** min(e + ruido, 0.3)))
        iteracoes = 7 if campo.startswith("p") else 2
        if campo.startswith("Y_inerte"):
            valores, iteracoes = [0] * len(x), 0
        ultimo = {"inicial": valores[-1], "final": sig(valores[-1] * 0.06), "iteracoes": iteracoes}
        lista.append({"nome": campo, "inicial": valores, "ultimo": ultimo})

    fim = [f"Time = {passos * dt:.10g}", ""]
    for c in lista[:8]:
        resolvedor = "GAMG" if c["nome"].startswith("p") else "smoothSolver"
        u = c["ultimo"]
        fim.append(f"{resolvedor}:  Solving for {c['nome']}, Initial residual = {u['inicial']:.2e}, "
                   f"Final residual = {u['final']:.2e}, No Iterations {u['iteracoes']}")
    fim.append(f"ExecutionTime = {relogio - 2} s  ClockTime = {relogio} s")
    if estado == "convergiu":
        fim += ["", f"SIMPLE solution converged in {passos} iterations"]
    if estado == "divergiu":
        fim += ["", "Floating point exception"]

    dados = {
        "v": 1, "nome": nome, "maquina": maquina, "solver": solver, "estado": estado,
        "acompanhando": True, "atualizado": data(idade), "log_modificado": data(idade + 2),
        "passos": passos, "tempo": f"{passos * dt:.10g}", "relogio_s": relogio,
        "tolerancia": tolerancia,
        "x": {"passo": x, "tempo": [float(f"{p * dt:.10g}") for p in x]},
        "campos": lista, "fim_log": "\n".join(fim),
    }
    (PASTA / f"{arquivo}.json").write_text(json.dumps(dados, separators=(",", ":")) + "\n", encoding="utf-8")


BASICOS = ["Ux", "Uy", "Uz", "p", "k", "omega"]
ESPECIES = ["Ux", "Uy", "Uz", "p", "h", "k", "epsilon"] + [f"Y_especie{i:02d}" for i in range(1, 56)] \
    + ["Y_inerte01", "Y_inerte02"]

simulacao("mac-studio--naca0012_alfa8", "naca0012_alfa8", "Mac Studio", "simpleFoam", "rodando",
          1840, 1, BASICOS, 20, tolerancia=1e-5, relogio=11780)
simulacao("workstation--mistura_especies", "mistura_especies", "Workstation Linux", "reactingFoam",
          "rodando", 620, 0.0002, ESPECIES, 90, tipo="transiente", relogio=5230)
simulacao("cluster--duto_curva90", "duto_curva90", "Cluster", "simpleFoam", "convergiu",
          842, 1, BASICOS, 7500, tolerancia=1e-5, relogio=2710)
simulacao("mac-studio--barragem_malha_fina", "barragem_malha_fina", "Mac Studio", "interFoam", "divergiu",
          424, 0.002, ["p_rgh", "k", "epsilon"], 2400, tipo="diverge", relogio=1356)
