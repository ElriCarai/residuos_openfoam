"""Testes da CLI e do envio. Sem rede: o destino é um repositório local."""

import contextlib
import io
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

AGENTE = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "agente"))
sys.path.insert(0, AGENTE)

import residuos  # noqa: E402

SCRIPT = os.path.join(AGENTE, "residuos.py")

PASSO = ("Time = %d\nsmoothSolver:  Solving for Ux, Initial residual = 0.1, "
         "Final residual = 1e-9, No Iterations 2\n"
         "ExecutionTime = 1 s  ClockTime = 1 s\n\n")


def texto_log(passos, fim="End\n"):
    return ("Exec   : simpleFoam\n"
            + "".join(PASSO % i for i in range(1, passos + 1)) + fim)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.casa = os.path.join(self.tmp, "casa")
        self.destino = os.path.join(self.tmp, "dados.git")
        ambiente = mock.patch.dict(os.environ, {
            "RESIDUOS_HOME": self.casa,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "HOME": self.tmp,
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        ambiente.start()
        self.addCleanup(ambiente.stop)
        for nome, valor in (("ESPERA_LEITURA", 0.01), ("ESPERA_FIM", 0.01),
                            ("ESPERAS_FINAIS", (0.05,) * 100)):
            troca = mock.patch.object(residuos, nome, valor)
            troca.start()
            self.addCleanup(troca.stop)

    def criar_destino(self):
        subprocess.run(["git", "init", "--quiet", "--bare", self.destino],
                       check=True)

    def configurar(self, maquina="Maq Um"):
        return self.rodar("configurar", "--repositorio", self.destino,
                          "--maquina", maquina)

    def rodar(self, *args):
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida), \
                contextlib.redirect_stderr(saida):
            codigo = residuos.main(list(args))
        return codigo, saida.getvalue()

    def caso(self, nome, texto, log="log.simpleFoam"):
        pasta = os.path.join(self.tmp, nome)
        os.makedirs(pasta, exist_ok=True)
        caminho = os.path.join(pasta, log)
        with open(caminho, "w") as arquivo:
            arquivo.write(texto)
        return caminho

    def git(self, *args):
        return subprocess.run(
            ["git", "--git-dir=" + self.destino] + list(args), check=True,
            stdout=subprocess.PIPE, universal_newlines=True).stdout

    def dados(self, ident):
        return json.loads(self.git("show", "sim/%s:dados.json" % ident))


class Configuracao(Base):
    def test_configurar_salva_e_testa(self):
        self.criar_destino()
        codigo, saida = self.configurar()
        self.assertEqual(codigo, 0, saida)
        config = residuos.ler_config()
        self.assertEqual(config,
                         {"repositorio": self.destino, "maquina": "Maq Um"})

    def test_sem_acesso(self):
        codigo, saida = self.configurar()
        self.assertEqual(codigo, 1)
        self.assertIn("sem acesso", saida)

    def test_padroes(self):
        with mock.patch("socket.gethostname", return_value="pc.exemplo.br"):
            config = residuos.ler_config()
        self.assertEqual(config["maquina"], "pc")
        self.assertEqual(config["repositorio"], residuos.REPOSITORIO_PADRAO)

    def test_mensagens_de_permissao(self):
        msg = residuos.explicar(
            "fatal: could not read Username for 'https://u:senha@github.com'")
        self.assertIn("gh auth login", msg)
        self.assertNotIn("senha", msg)
        self.assertIn("SSH", residuos.explicar(
            "git@github.com: Permission denied (publickey)."))

    def test_id(self):
        self.assertEqual(residuos.id_simulacao("Mac Studio", "Asa -- ÁÇ/1.2"),
                         "mac-studio--asa-ac-1-2")
        self.assertEqual(residuos.id_simulacao("...", ""),
                         "sem-nome--sem-nome")

    def test_ambiente_git(self):
        os.environ.pop("GIT_SSH_COMMAND", None)
        os.environ.pop("GIT_SSH", None)
        ambiente = residuos.ambiente_git()
        self.assertEqual(ambiente["GIT_TERMINAL_PROMPT"], "0")
        self.assertIn("BatchMode=yes", ambiente["GIT_SSH_COMMAND"])
        os.environ["GIT_SSH_COMMAND"] = "meu-ssh"
        self.assertEqual(residuos.ambiente_git()["GIT_SSH_COMMAND"], "meu-ssh")


class Envio(Base):
    def setUp(self):
        super().setUp()
        self.criar_destino()
        self.configurar()

    def test_envia_um_commit_sem_pai_e_sai(self):
        log = self.caso("asa", texto_log(3))
        antes = os.stat(log)
        for _ in range(2):
            codigo, saida = self.rodar(log, "--tolerancia", "1e-5")
            self.assertEqual(codigo, 0, saida)
        self.assertIn("Fim do log: terminou, 3 passos", saida)
        ident = "maq-um--asa"
        dados = self.dados(ident)
        self.assertEqual(
            (dados["nome"], dados["maquina"], dados["estado"],
             dados["passos"], dados["acompanhando"], dados["tolerancia"]),
            ("asa", "Maq Um", "terminou", 3, False, 1e-5))
        self.assertEqual(
            self.git("rev-list", "--count", "sim/" + ident).strip(), "1")
        self.assertEqual(self.git("ls-tree", "--name-only",
                                  "sim/" + ident).split(), ["dados.json"])
        self.assertEqual(
            self.git("log", "-1", "--format=%an <%ae>|%cn <%ce>",
                     "sim/" + ident).strip(),
            "residuos <residuos@localhost>|residuos <residuos@localhost>")
        # nada acumulado localmente e nada tocado na pasta do caso
        objetos = os.path.join(self.casa, "envio", ident, "objects")
        self.assertEqual(
            [f for _, _, arquivos in os.walk(objetos) for f in arquivos], [])
        self.assertEqual(os.listdir(os.path.dirname(log)), ["log.simpleFoam"])
        self.assertEqual(os.stat(log).st_mtime_ns, antes.st_mtime_ns)

    def test_pasta_usa_log_mais_recente_e_nome(self):
        velho = self.caso("caso", texto_log(1), "log.blockMesh")
        os.utime(velho, (1, 1))
        self.caso("caso", texto_log(4))
        codigo, saida = self.rodar(os.path.dirname(velho), "--nome", "Outro")
        self.assertEqual(codigo, 0, saida)
        self.assertEqual(self.dados("maq-um--outro")["passos"], 4)

    def test_pasta_sem_log(self):
        codigo, saida = self.rodar(self.tmp)
        self.assertEqual(codigo, 1)
        self.assertIn("nenhum log", saida)

    def test_nao_mexe_em_outras_branches(self):
        self.rodar(self.caso("a", texto_log(1)))
        self.rodar(self.caso("b", texto_log(2)))
        self.assertEqual(self.dados("maq-um--a")["passos"], 1)
        codigo, saida = self.rodar("listar")
        self.assertEqual(saida.split(), ["maq-um--a", "maq-um--b"])

    def test_dois_envios_simultaneos(self):
        logs = [self.caso(n, texto_log(2000)) for n in ("um", "dois")]
        processos = [subprocess.Popen(
            [sys.executable, SCRIPT, log], stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT) for log in logs]
        for processo in processos:
            saida = processo.communicate(timeout=30)[0]
            self.assertEqual(processo.returncode, 0, saida)
        for nome in ("um", "dois"):
            self.assertEqual(self.dados("maq-um--" + nome)["passos"], 2000)

    def test_mesmo_nome_ao_mesmo_tempo_e_recusado(self):
        log = self.caso("um", texto_log(1))
        with residuos.travar("maq-um--um"):
            codigo, saida = self.rodar(log)
        self.assertEqual(codigo, 1)
        self.assertIn("--nome", saida)

    def test_retoma_apos_falha(self):
        os.rename(self.destino, self.destino + ".fora")
        log = self.caso("asa", texto_log(2))
        original = residuos.enviar
        tentativas = []

        def enviar(*args):
            tentativas.append(1)
            if len(tentativas) == 3:          # a "rede" volta
                os.rename(self.destino + ".fora", self.destino)
            original(*args)

        with mock.patch.object(residuos, "enviar", enviar):
            codigo, saida = self.rodar(log)
        self.assertEqual(codigo, 0, saida)
        self.assertEqual(saida.count("Falha no envio final"), 2)
        self.assertEqual(self.dados("maq-um--asa")["passos"], 2)

    def test_desiste_depois_das_tentativas(self):
        shutil.rmtree(self.destino)
        with mock.patch.object(residuos, "ESPERAS_FINAIS", (0.01,)):
            codigo, saida = self.rodar(self.caso("asa", texto_log(1)))
        self.assertEqual(codigo, 1)
        self.assertIn("Não enviado", saida)

    def interromper(self, sinal):
        log = self.caso("asa", texto_log(3, fim=""))
        processo = subprocess.Popen(
            [sys.executable, SCRIPT, log], stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, universal_newlines=True)
        self.addCleanup(processo.stdout.close)
        self.addCleanup(processo.kill)
        linhas = []
        while True:                                  # até o primeiro envio
            linha = processo.stdout.readline()
            self.assertTrue(linha, linhas)
            linhas.append(linha)
            if linha.startswith("Enviado"):
                break
        self.assertTrue(self.dados("maq-um--asa")["acompanhando"])
        processo.send_signal(sinal)
        saida = processo.communicate(timeout=30)[0]
        self.assertEqual(processo.returncode, 0, saida)
        dados = self.dados("maq-um--asa")
        self.assertEqual((dados["acompanhando"], dados["estado"]),
                         (False, "rodando"))

    def test_ctrl_c(self):
        self.interromper(signal.SIGINT)

    def test_sigterm(self):
        self.interromper(signal.SIGTERM)

    def test_terminal_fechado(self):
        self.interromper(signal.SIGHUP)

    def test_nohup_ignora_terminal_fechado(self):
        anterior = signal.signal(signal.SIGHUP, signal.SIG_IGN)
        self.addCleanup(signal.signal, signal.SIGHUP, anterior)
        with residuos.Parada() as parada:
            os.kill(os.getpid(), signal.SIGHUP)
            self.assertFalse(parada.pedida.is_set())

    def test_remover(self):
        self.rodar(self.caso("a", texto_log(1)))
        self.rodar(self.caso("b", texto_log(1)))
        with mock.patch("builtins.input", return_value="n"):
            self.assertEqual(self.rodar("remover", "a")[0], 1)
        with mock.patch("builtins.input", return_value="s"):
            self.assertEqual(self.rodar("remover", "a")[0], 0)
        self.assertEqual(self.rodar("listar")[1].split(), ["maq-um--b"])
        # outra máquina não apaga o que é desta
        self.configurar("outra")
        self.assertEqual(self.rodar("remover", "b", "--sim")[0], 1)
        self.configurar()
        self.assertEqual(
            self.rodar("remover", "maq-um--b", "--sim")[0], 0)
        self.assertIn("Nenhuma", self.rodar("listar")[1])


class Leitor:
    passos, estado, fim, log_modificado = 1, "rodando", False, 1.0

    def ler(self):
        pass


class Politica(unittest.TestCase):
    """Quando enviar, com relógio simulado: cada volta do laço vale 1 s."""

    def simular(self, segundos, mudar=None, falhar=0, intervalo=60):
        leitor, parada = Leitor(), residuos.Parada()
        agora = [0]
        envios, tentativas = [], []

        def esperar(_):
            if parada.pedida.is_set():
                return True
            agora[0] += 1
            if mudar:
                mudar(leitor, agora[0])
            if agora[0] >= segundos:
                parada.pedida.set()
            return False

        def mandar(acompanhando):
            if acompanhando:
                tentativas.append(agora[0])
                if len(tentativas) <= falhar:
                    raise residuos.Erro("sem rede")
                envios.append(agora[0])

        parada.pedida.wait = esperar
        with contextlib.redirect_stdout(io.StringIO()):
            residuos.acompanhar(leitor, mandar, intervalo, parada,
                                relogio=lambda: agora[0])
        return envios, tentativas

    def test_sem_novidade_so_batimento(self):
        self.assertEqual(self.simular(700)[0], [0, 300, 600])

    def test_passos_novos_respeitam_o_intervalo(self):
        def mudar(leitor, t):
            leitor.passos = t
        self.assertEqual(self.simular(200, mudar)[0], [0, 60, 120, 180])

    def test_mudanca_de_estado(self):
        def mudar(leitor, t):
            if t == 100:
                leitor.estado = "divergiu"
        self.assertEqual(self.simular(200, mudar)[0], [0, 100])

    def test_espera_crescente_apos_falha(self):
        envios, tentativas = self.simular(1000, falhar=4)
        self.assertEqual(tentativas[:5], [0, 60, 180, 420, 720])
        self.assertEqual(envios[0], 720)

    def test_intervalo_longo_nao_atrasa_o_batimento(self):
        # o painel mostra "sem sinal" depois de 12 min sem envio
        self.assertEqual(self.simular(700, intervalo=900)[0], [0, 300, 600])
        self.assertEqual(self.simular(700, falhar=1, intervalo=900)[1][:3],
                         [0, 300, 600])

    def test_intervalo_minimo(self):
        with mock.patch.object(residuos, "acompanhar", return_value=0) as a, \
                mock.patch.object(residuos, "travar",
                                  return_value=contextlib.suppress()), \
                tempfile.TemporaryDirectory() as casa, \
                mock.patch.dict(os.environ, {"RESIDUOS_HOME": casa}), \
                contextlib.redirect_stdout(io.StringIO()):
            residuos.main([os.path.join(casa, "log.x"), "--intervalo", "1"])
        self.assertEqual(a.call_args[0][2], 20)


if __name__ == "__main__":
    unittest.main()
