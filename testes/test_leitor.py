"""Testes do leitor com logs sintéticos."""

import gzip
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agente"))

import leitor  # noqa: E402
from leitor import LeitorLog, indices_amostra  # noqa: E402

CABECALHO = """Build  : 0
Exec   : {solver} -parallel
Date   : Jan 01 2000
Time   : 00:00:00
Host   : "maquina-secreta"
Case   : /caminho/secreto/caso
sigFpe : Enabling floating point exception trapping (FOAM_SIGFPE).
sigFpe : Floating point exception trapping - not supported on this platform
Create time
PIMPLE: No convergence criteria found
"""


def residuo(campo, inicial, final=1e-9, it=2, solver="smoothSolver"):
    return ("%s:  Solving for %s, Initial residual = %s, Final residual = %s, "
            "No Iterations %d\n" % (solver, campo, inicial, final, it))


def passo(tempo, inicial=0.1, sufixo="", relogio=None):
    return ("Time = %s%s\n\n" % (tempo, sufixo)
            + residuo("Ux", inicial)
            + residuo("p", inicial, solver="GAMG")
            + "ExecutionTime = 1.2 s  ClockTime = %s s\n\n"
            % (relogio if relogio is not None else tempo))


def cabecalho(solver="simpleFoam"):
    return CABECALHO.format(solver=solver)


class Base(unittest.TestCase):
    def setUp(self):
        self.pasta = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.pasta)
        self.log = os.path.join(self.pasta, "log.simpleFoam")

    def escrever(self, texto, modo="a"):
        with open(self.log, modo, newline="") as arquivo:
            arquivo.write(texto)

    def lido(self, texto):
        self.escrever(texto, "w")
        leitura = LeitorLog(self.log)
        leitura.ler()
        return leitura

    def campos(self, leitura):
        return {c["nome"]: c for c in leitura.dados("n", "m")["campos"]}


class Incremental(Base):
    def test_log_inexistente_espera(self):
        leitura = LeitorLog(self.log)
        self.assertFalse(leitura.ler())
        self.assertIsNone(leitura.log_modificado)
        self.escrever(cabecalho() + passo(1) + passo(2))
        self.assertTrue(leitura.ler())
        self.assertEqual(leitura.passos, 1)

    def test_passo_so_conta_quando_completo(self):
        leitura = self.lido(cabecalho() + passo(1))
        self.assertEqual(leitura.passos, 0)
        self.escrever("Time = 2\n")
        leitura.ler()
        self.assertEqual((leitura.passos, leitura.tempo), (1, "1"))
        self.escrever(residuo("Ux", 0.5) + "End\n")
        leitura.ler()
        self.assertEqual((leitura.passos, leitura.estado), (2, "terminou"))

    def test_linha_incompleta_e_blocos_pequenos(self):
        texto = cabecalho() + passo(1) + passo(2) + "End\n"
        with mock.patch.object(leitor, "BLOCO", 7):
            leitura = LeitorLog(self.log)
            for i in range(0, len(texto), 11):
                self.escrever(texto[i:i + 11])
                leitura.ler()
        self.assertEqual((leitura.passos, leitura.estado), (2, "terminou"))
        self.assertEqual(self.campos(leitura)["p"]["inicial"], [0.1, 0.1])

    def test_so_le_o_que_e_novo(self):
        leitura = self.lido(cabecalho() + passo(1))
        self.assertFalse(leitura.ler())

    def test_arquivo_encolheu(self):
        leitura = self.lido(cabecalho() + passo(1) + passo(2) + passo(3))
        self.escrever(cabecalho() + passo(7) + "End\n", "w")
        leitura.ler()
        self.assertEqual((leitura.passos, leitura.tempo), (1, "7"))

    def test_reescrito_e_maior_no_mesmo_inode(self):
        leitura = self.lido(cabecalho() + passo(1) + passo(2))
        self.escrever(cabecalho("pisoFoam") + passo(5) * 5 + "End\n", "w")
        leitura.ler()
        self.assertEqual((leitura.passos, leitura.solver), (5, "pisoFoam"))

    def test_inode_trocado(self):
        leitura = self.lido(cabecalho() + passo(1) + passo(2))
        novo = self.log + ".novo"
        with open(novo, "w") as arquivo:
            arquivo.write(cabecalho() + passo(9) * 4 + "End\n")
        os.replace(novo, self.log)
        leitura.ler()
        self.assertEqual((leitura.passos, leitura.tempo), (4, "9"))

    def test_log_nao_e_alterado(self):
        texto = cabecalho() + passo(1) + "End\n"
        self.escrever(texto)
        os.chmod(self.log, 0o400)
        leitura = LeitorLog(self.log)
        leitura.ler()
        with open(self.log) as arquivo:
            self.assertEqual(arquivo.read(), texto)


class Interpretacao(Base):
    def test_solver_e_tempo_com_s(self):
        leitura = self.lido(cabecalho("/opt/x/bin/foamRun")
                            + passo("0.5", sufixo="s", relogio=3) + "End\n")
        self.assertEqual(leitura.solver, "foamRun")
        self.assertEqual(leitura.tempo, "0.5")

    def test_campo_com_parenteses_e_primeira_resolucao(self):
        leitura = self.lido(
            cabecalho() + "Time = 1\n"
            + residuo("CH2(S)", 0.123456, 1e-7, 4)
            + residuo("p", 0.4) + residuo("p", 0.001) + "End\n")
        campos = self.campos(leitura)
        self.assertEqual(campos["CH2(S)"]["ultimo"],
                         {"inicial": 0.123, "final": 1e-7, "iteracoes": 4})
        self.assertEqual(campos["p"]["inicial"], [0.4])

    def test_campo_ausente_em_um_passo(self):
        leitura = self.lido(
            cabecalho() + passo(1) + "Time = 2\n" + residuo("k", 0.2)
            + passo(3) + "End\n")
        campos = self.campos(leitura)
        self.assertEqual(campos["k"]["inicial"], [None, 0.2, None])
        self.assertEqual(campos["Ux"]["inicial"], [0.1, None, 0.1])
        self.assertIsNone(campos["k"]["ultimo"])

    def test_tempo_de_execucao_colado(self):
        leitura = self.lido(
            cabecalho() + "Time = 1\nExecutionTime = 4.5 s ClockTime = 12 "
            "sTotalTime combustion model = 0 s,  TotalTime = 3 s\nEnd\n")
        self.assertEqual(leitura.dados("n", "m")["relogio_s"], 12)
        self.assertNotIn("combustion", leitura.dados("n", "m")["fim_log"])

    def test_so_execution_time(self):
        leitura = self.lido(
            cabecalho() + "Time = 1\nExecutionTime = 4.5 s\nEnd\n")
        self.assertEqual(leitura.relogio, 4.5)
        self.assertIsNone(self.lido(cabecalho()).relogio)

    def test_multi_regiao(self):
        leitura = self.lido(
            cabecalho("chtMultiRegionFoam") + "Time = 1\n"
            + "\nSolving for fluid region ar\n" + residuo("T", 0.1)
            + "\nSolving for solid region metal\n" + residuo("T", 0.2)
            + "Time = 2\nSolving for fluid region ar\n" + residuo("T", 0.3)
            + "End\n")
        campos = self.campos(leitura)
        self.assertEqual(sorted(campos), ["ar:T", "metal:T"])
        self.assertEqual(campos["ar:T"]["inicial"], [0.1, 0.3])


class Estados(Base):
    def estado(self, final):
        return self.lido(cabecalho() + passo(1) + final).estado

    def test_rodando_apesar_do_cabecalho(self):
        leitura = self.lido(cabecalho() + passo(1) + passo(2))
        self.assertEqual((leitura.estado, leitura.fim), ("rodando", False))

    def test_terminou(self):
        self.assertEqual(self.estado("End\n\nFinalising parallel run\n"),
                         "terminou")

    def test_convergiu(self):
        for nome in ("SIMPLE", "PIMPLE", "PISO"):
            texto = "\n%s solution converged in 8 iterations\n\n" % nome
            self.assertEqual(self.estado(texto), "convergiu")
            self.assertEqual(self.estado(texto + "End\n"), "convergiu")

    def test_laco_externo_nao_e_convergencia(self):
        self.assertEqual(
            self.estado("PIMPLE: Converged in 3 iterations\n"), "rodando")

    def test_nan_e_inf(self):
        for valor in ("nan", "-nan", "inf", "-inf"):
            leitura = self.lido(cabecalho() + passo(1) + "Time = 2\n"
                                + residuo("Ux", valor) + "End\n")
            self.assertEqual(leitura.estado, "divergiu", valor)
            dados = leitura.dados("n", "m")
            json.dumps(dados, allow_nan=False)
            self.assertIsNone(self.campos(leitura)["Ux"]["inicial"][-1])

    def test_nan_no_residuo_final(self):
        self.assertEqual(
            self.estado("Time = 2\n" + residuo("p", 0.1, "nan")), "divergiu")

    def test_excecao_de_ponto_flutuante(self):
        for texto in (
                "#1  Foam::sigFpe::sigHandler(int) at ??:?\n",
                "[2] #1  Foam::sigFpe::sigHandler(int) in \"/a/b.so\"\n",
                "Floating point exception (core dumped)\n"):
            leitura = self.lido(cabecalho() + passo(1) + "Time = 2\n" + texto)
            self.assertEqual(
                (leitura.estado, leitura.fim, leitura.passos),
                ("divergiu", True, 2), texto)

    def test_erro_fatal(self):
        leitura = self.lido(
            cabecalho() + passo(1) + "--> FOAM FATAL IO ERROR: \n"
            "file: /caminho/secreto/fvSchemes\n")
        self.assertEqual((leitura.estado, leitura.fim), ("erro", True))
        fim = leitura.dados("n", "m")["fim_log"]
        self.assertIn("FOAM FATAL IO ERROR", fim)
        self.assertNotIn("secreto", fim)

    def test_nova_execucao_no_mesmo_log(self):
        leitura = self.lido(cabecalho() + passo(1) + "End\n")
        self.escrever(cabecalho() + passo(2) + passo(3))
        leitura.ler()
        self.assertEqual((leitura.estado, leitura.fim), ("rodando", False))


class Saida(Base):
    def test_formato(self):
        leitura = self.lido(
            cabecalho() + "Courant Number mean: 0.1 max: 0.5\n"
            + "Time = 1\nCourant Number mean: 0.1 max: 0.5 /caminho/secreto\n"
            + residuo("Ux", 0.1)
            + "time step continuity errors : sum local = 1e-9, global = "
              "-1e-10, cumulative = 2e-9\n"
            + "surfaceFieldValue write: /caminho/secreto\nEnd\n")
        dados = leitura.dados("caso", "Mac Studio", 1e-5, False, agora=0)
        self.assertEqual(set(dados), {
            "v", "nome", "maquina", "solver", "estado", "acompanhando",
            "atualizado", "log_modificado", "passos", "tempo", "relogio_s",
            "tolerancia", "x", "campos", "fim_log"})
        self.assertEqual(
            (dados["v"], dados["nome"], dados["maquina"], dados["tolerancia"],
             dados["acompanhando"], dados["atualizado"]),
            (1, "caso", "Mac Studio", 1e-5, False, "1970-01-01T00:00:00Z"))
        self.assertEqual(dados["x"], {"passo": [1], "tempo": [1.0]})
        self.assertIn("continuity errors", dados["fim_log"])
        self.assertIn("Courant Number", dados["fim_log"])
        texto = json.dumps(dados)
        self.assertNotIn("secret", texto)
        self.assertNotIn("/", texto)

    def test_fim_log_tem_no_maximo_100_linhas(self):
        leitura = self.lido(
            cabecalho() + "Time = 1\n"
            + "".join(residuo("c%d" % i, 0.1) for i in range(150)) + "End\n")
        self.assertEqual(
            len(leitura.dados("n", "m")["fim_log"].splitlines()), 100)

    def test_amostragem(self):
        self.assertEqual(indices_amostra(3), [0, 1, 2])
        self.assertEqual(indices_amostra(1500), list(range(1500)))
        indices = indices_amostra(20000)
        self.assertEqual(len(indices), 1500)
        self.assertEqual(indices[-500:], list(range(19500, 20000)))
        self.assertEqual((indices[0], indices[999]), (0, 19499))
        saltos = {b - a for a, b in zip(indices[:999], indices[1:1000])}
        self.assertLessEqual(max(saltos) - min(saltos), 1)

    def test_muitos_passos_e_campos(self):
        nomes = ["c%d" % i for i in range(64)]
        with open(self.log, "w") as arquivo:
            arquivo.write(cabecalho())
            for t in range(1, 2001):
                arquivo.write("Time = %d\n" % t)
                arquivo.write("".join(
                    residuo(n, "%.9g" % (1.2345678 / t)) for n in nomes))
            arquivo.write("End\n")
        leitura = LeitorLog(self.log)
        leitura.ler()
        dados = leitura.dados("n", "m")
        self.assertEqual((leitura.passos, len(dados["campos"])), (2000, 64))
        self.assertEqual(len(dados["x"]["passo"]), 1500)
        self.assertEqual({len(c["inicial"]) for c in dados["campos"]}, {1500})
        self.assertLess(len(gzip.compress(json.dumps(dados).encode())), 300000)


if __name__ == "__main__":
    unittest.main()
