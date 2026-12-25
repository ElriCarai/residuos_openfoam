#!/usr/bin/env python3
"""residuos: acompanha um log do OpenFOAM e envia os resíduos a um git privado."""

import argparse
import fcntl
import glob
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import unicodedata

from leitor import LeitorLog

REPOSITORIO_PADRAO = "https://github.com/ElriCarai/residuos_dados.git"
SUBCOMANDOS = ("configurar", "listar", "remover")

INTERVALO_PADRAO = 60
INTERVALO_MINIMO = 20
BATIMENTO = 300
ESPERA_LEITURA = 2
ESPERA_FIM = 1
ESPERA_MAXIMA = 300
ESPERAS_FINAIS = (5, 10, 20, 40, 60, 60, 60)   # cerca de 4 minutos
TEMPO_GIT = 60

USO = """uso:
  residuos LOG|PASTA [--nome N] [--tolerancia 1e-5] [--intervalo 60]
  residuos configurar [--repositorio URL] [--maquina NOME]
  residuos listar
  residuos remover NOME [--sim]"""


class Erro(Exception):
    pass


def avisar(mensagem):
    print(mensagem, flush=True)


# ----- configuração -----

def pasta_base():
    base = os.environ.get("RESIDUOS_HOME") or os.path.join("~", ".residuos")
    base = os.path.abspath(os.path.expanduser(base))
    os.makedirs(base, mode=0o700, exist_ok=True)
    return base


def maquina_padrao():
    return socket.gethostname().split(".")[0] or "maquina"


def ler_config():
    caminho = os.path.join(pasta_base(), "config.json")
    config = {}
    try:
        with open(caminho, encoding="utf-8") as arquivo:
            config = json.load(arquivo)
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        raise Erro("não consegui ler %s; apague-o e rode: residuos configurar"
                   % caminho)
    return {
        "repositorio": config.get("repositorio") or REPOSITORIO_PADRAO,
        "maquina": config.get("maquina") or maquina_padrao(),
    }


def salvar_config(config):
    caminho = os.path.join(pasta_base(), "config.json")
    temporario = "%s.%d" % (caminho, os.getpid())
    descritor = os.open(temporario, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descritor, "w", encoding="utf-8") as arquivo:
        json.dump(config, arquivo, ensure_ascii=False, indent=2)
    os.replace(temporario, caminho)
    return caminho


def limpar_id(texto):
    """Só [a-z0-9_-], sem '--' (que separa máquina e nome)."""
    texto = unicodedata.normalize("NFKD", texto)
    texto = texto.encode("ascii", "ignore").decode().lower()
    texto = re.sub(r"[^a-z0-9_-]+", "-", texto)
    texto = re.sub(r"-{2,}", "-", texto).strip("-")
    return texto[:80].strip("-") or "sem-nome"


def id_simulacao(maquina, nome):
    return "%s--%s" % (limpar_id(maquina), limpar_id(nome))


# ----- git -----

def ambiente_git():
    ambiente = dict(os.environ)
    for variavel in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
                     "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR",
                     "GIT_NAMESPACE"):
        ambiente.pop(variavel, None)
    ambiente["GIT_TERMINAL_PROMPT"] = "0"
    if "GIT_SSH_COMMAND" not in ambiente and "GIT_SSH" not in ambiente:
        # respeita um core.sshCommand do usuário
        proprio = subprocess.run(
            ["git", "config", "--get", "core.sshCommand"], cwd=pasta_base(),
            env=ambiente, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            universal_newlines=True).stdout.strip()
        if not proprio:
            ambiente["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes"
    for papel in ("AUTHOR", "COMMITTER"):
        ambiente["GIT_%s_NAME" % papel] = "residuos"
        ambiente["GIT_%s_EMAIL" % papel] = "residuos@localhost"
    return ambiente


def git(argumentos, entrada=None):
    """Roda git fora da pasta do caso, com tempo limite. Devolve a saída."""
    try:
        comando = ["git", "-c", "core.hooksPath=/dev/null",
                   "-c", "push.gpgSign=false"] + argumentos
        processo = subprocess.Popen(
            comando, cwd=pasta_base(), env=ambiente_git(),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, start_new_session=True)
    except FileNotFoundError:
        raise Erro("git não encontrado; instale o git")
    try:
        saida, erro = processo.communicate(entrada, timeout=TEMPO_GIT)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(processo.pid, signal.SIGKILL)   # inclui o ssh
        except OSError:
            pass
        processo.communicate()
        raise Erro("git demorou demais (rede?)")
    if processo.returncode:
        raise Erro(explicar(erro.decode("utf-8", "replace")))
    return saida.decode("utf-8", "replace").strip()


def explicar(erro):
    """Uma linha sobre a falha do git, com a dica quando for de acesso."""
    erro = re.sub(r"(\w+://)[^/@\s]+@", r"\1", erro)   # sem senha/token
    linhas = [l.strip() for l in erro.splitlines() if l.strip()]
    principal = next(
        (l for l in linhas
         if l.startswith(("fatal:", "error:", "ERROR:", "remote:"))
         or "Permission denied" in l),
        linhas[0] if linhas else "git falhou")
    if "Permission denied (publickey" in erro:
        dica = "cadastre sua chave SSH no GitHub (teste: ssh -T git@github.com)"
    elif ("could not read Username" in erro or "Authentication failed" in erro
          or "terminal prompts disabled" in erro):
        dica = ("sem login no git; rode 'gh auth login' e 'gh auth setup-git', "
                "ou use a URL SSH (residuos configurar --repositorio git@...)")
    elif "Repository not found" in erro or "error: 403" in erro:
        dica = "confira a URL e se sua conta tem acesso ao repositório"
    else:
        return principal
    return "%s | %s" % (principal, dica)


def repositorio_envio(identificador):
    caminho = os.path.join(pasta_base(), "envio", identificador)
    if not os.path.isfile(os.path.join(caminho, "HEAD")):
        os.makedirs(caminho, exist_ok=True)
        git(["init", "--quiet", "--bare", "--template=", caminho])
    return caminho


def enviar(repositorio, identificador, dados):
    """Troca a branch sim/<id> por um commit sem pai com dados.json."""
    local = "--git-dir=" + repositorio_envio(identificador)
    conteudo = json.dumps(dados, ensure_ascii=False, separators=(",", ":"),
                          allow_nan=False).encode("utf-8")
    try:
        blob = git([local, "hash-object", "-w", "--stdin"], conteudo)
        arvore = git([local, "mktree"],
                     ("100644 blob %s\tdados.json\n" % blob).encode())
        commit = git([local, "commit-tree", arvore, "-m", "residuos"])
        git([local, "push", "--quiet", "--force", "--", repositorio,
             "%s:refs/heads/sim/%s" % (commit, identificador)])
    finally:
        try:
            git([local, "prune", "--expire=now"])
        except Erro:
            pass


def branches_remotas(repositorio):
    saida = git(["ls-remote", "--", repositorio, "refs/heads/sim/*"])
    prefixo = "refs/heads/sim/"
    return sorted(linha.split("\t", 1)[1][len(prefixo):]
                  for linha in saida.splitlines() if "\t" in linha)


def travar(identificador):
    """Impede dois residuos com o mesmo id de se sobrescreverem."""
    pasta = os.path.join(pasta_base(), "envio")
    os.makedirs(pasta, exist_ok=True)
    arquivo = open(os.path.join(pasta, identificador + ".lock"), "w")
    try:
        fcntl.flock(arquivo, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        arquivo.close()
        raise Erro("já existe um residuos enviando '%s'; use --nome outro"
                   % identificador)
    return arquivo


# ----- acompanhamento -----

class Parada:
    """Ctrl+C, SIGTERM e terminal fechado: o primeiro encerra, o segundo desiste do envio."""

    def __init__(self):
        self.pedida = threading.Event()
        self.desistir = threading.Event()
        self._anteriores = {}

    def _sinal(self, numero, quadro):
        if self.pedida.is_set():
            self.desistir.set()
        self.pedida.set()

    def __enter__(self):
        if threading.current_thread() is threading.main_thread():
            for numero in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                if (numero == signal.SIGHUP
                        and signal.getsignal(numero) == signal.SIG_IGN):
                    continue   # nohup: segue rodando com o terminal fechado
                self._anteriores[numero] = signal.signal(numero, self._sinal)
        return self

    def __exit__(self, *excecao):
        for numero, anterior in self._anteriores.items():
            signal.signal(numero, anterior)


def envio_final(leitor, mandar, parada):
    """Insiste por alguns minutos. Devolve True se enviou."""
    ja_pedida = parada.pedida.is_set()
    for espera in ESPERAS_FINAIS + (None,):
        try:
            mandar(False)
            return True
        except (Erro, OSError) as erro:
            if espera is None or parada.desistir.is_set():
                avisar("Falha no envio final: %s" % erro)
                return False
            avisar("Falha no envio final, tento em %ds (Ctrl+C desiste): %s"
                   % (espera, erro))
        # um pedido de parada novo, durante o envio final, desiste
        sinal = parada.desistir if ja_pedida else parada.pedida
        if sinal.wait(espera):
            return False


def acompanhar(leitor, mandar, intervalo, parada, relogio=time.monotonic):
    """Lê o log e chama mandar(acompanhando) até o log acabar ou parar."""
    enviado = None            # (passos, estado) do último envio que deu certo
    ultimo_envio = 0.0
    proximo = 0.0
    falhas = 0
    esperando = False
    erro_leitura = None

    def ler():
        nonlocal erro_leitura
        try:
            leitor.ler()
            erro_leitura = None
        except OSError as erro:
            if str(erro.strerror) != erro_leitura:
                erro_leitura = str(erro.strerror)
                avisar("Não consegui ler o log: %s" % erro_leitura)

    while not parada.pedida.is_set():
        ler()
        if leitor.fim:
            parada.pedida.wait(ESPERA_FIM)   # o resto da mensagem de erro
            ler()
            if leitor.fim:
                break
        if leitor.log_modificado is None:
            if not esperando:
                avisar("Esperando o log aparecer...")
                esperando = True
        else:
            agora = relogio()
            atual = (leitor.passos, leitor.estado)
            if agora >= proximo and (atual != enviado
                                     or agora - ultimo_envio >= BATIMENTO):
                try:
                    mandar(True)
                except (Erro, OSError) as erro:
                    falhas += 1
                    espera = min(intervalo * 2 ** min(falhas - 1, 10),
                                 ESPERA_MAXIMA)
                    avisar("Falha no envio, tento em %ds: %s" % (espera, erro))
                    proximo = relogio() + espera
                else:
                    avisar("Enviado: %d passos, %s" % atual)
                    enviado, falhas = atual, 0
                    ultimo_envio = relogio()
                    # o batimento não pode esperar um --intervalo maior
                    proximo = ultimo_envio + min(intervalo, BATIMENTO)
        parada.pedida.wait(ESPERA_LEITURA)

    if parada.pedida.is_set() and not leitor.fim:
        ler()
    if leitor.log_modificado is None:
        avisar("Parado; o log não apareceu, nada foi enviado.")
        return 0
    if not envio_final(leitor, mandar, parada):
        avisar("Não enviado. Rode o mesmo comando de novo para reenviar.")
        return 1
    motivo = "Fim do log" if leitor.fim else "Parado"
    avisar("%s: %s, %d passos. Enviado." % (motivo, leitor.estado,
                                            leitor.passos))
    return 0


def achar_log(caminho):
    if not os.path.isdir(caminho):
        return os.path.abspath(caminho)
    logs = [p for p in glob.glob(os.path.join(glob.escape(caminho), "log.*"))
            if os.path.isfile(p) and not p.endswith(".gz")]
    if not logs:
        raise Erro("nenhum log.* em %s" % caminho)
    return os.path.abspath(max(logs, key=os.path.getmtime))


def cmd_acompanhar(args):
    log = achar_log(args.log)
    config = ler_config()
    nome = args.nome or os.path.basename(os.path.dirname(log)) or "sem-nome"
    nome = nome.encode("utf-8", "replace").decode("utf-8")   # JSON válido
    intervalo = args.intervalo
    if intervalo < INTERVALO_MINIMO:
        avisar("Intervalo mínimo: %d s." % INTERVALO_MINIMO)
        intervalo = INTERVALO_MINIMO
    identificador = id_simulacao(config["maquina"], nome)
    trava = travar(identificador)
    leitor = LeitorLog(log)

    def mandar(acompanhando):
        enviar(config["repositorio"], identificador, leitor.dados(
            nome, config["maquina"], args.tolerancia, acompanhando))

    avisar("Acompanhando %s como sim/%s" % (os.path.basename(log),
                                            identificador))
    with trava, Parada() as parada:
        return acompanhar(leitor, mandar, intervalo, parada)


# ----- outros comandos -----

def cmd_configurar(args):
    config = ler_config()
    if args.repositorio:
        url = args.repositorio
        if url.startswith("-"):
            raise Erro("URL de repositório inválida")
        if os.path.exists(os.path.expanduser(url)):
            url = os.path.abspath(os.path.expanduser(url))
        config["repositorio"] = url
    if args.maquina:
        config["maquina"] = args.maquina
    avisar("Salvo em %s (máquina: %s)" % (salvar_config(config),
                                          config["maquina"]))
    try:
        git(["ls-remote", "--", config["repositorio"]])
    except Erro as erro:
        raise Erro("sem acesso ao repositório: %s" % erro)
    avisar("Acesso ao repositório OK.")
    return 0


def cmd_listar(args):
    nomes = branches_remotas(ler_config()["repositorio"])
    avisar("\n".join(nomes) if nomes else "Nenhuma simulação.")
    return 0


def cmd_remover(args):
    config = ler_config()
    maquina = limpar_id(config["maquina"])
    nome = args.nome
    if nome.startswith(maquina + "--"):        # id copiado do 'listar'
        nome = nome[len(maquina) + 2:]
    identificador = id_simulacao(maquina, nome)
    if identificador not in branches_remotas(config["repositorio"]):
        raise Erro("sim/%s não existe (veja: residuos listar)" % identificador)
    if not args.sim:
        try:
            resposta = input("Apagar sim/%s? [s/N] " % identificador)
        except (EOFError, KeyboardInterrupt):
            resposta = ""
        if resposta.strip().lower() not in ("s", "sim"):
            avisar("Nada apagado.")
            return 1
    with travar(identificador):
        local = repositorio_envio(identificador)
        git(["--git-dir=" + local, "push", "--quiet", "--",
             config["repositorio"], ":refs/heads/sim/" + identificador])
        shutil.rmtree(local, ignore_errors=True)
    avisar("Apagado: sim/%s" % identificador)
    return 0


def interpretar(argv):
    if argv and argv[0] in SUBCOMANDOS:
        analisador = argparse.ArgumentParser(prog="residuos " + argv[0])
        if argv[0] == "configurar":
            analisador.add_argument("--repositorio", metavar="URL")
            analisador.add_argument("--maquina", metavar="NOME")
            funcao = cmd_configurar
        elif argv[0] == "listar":
            funcao = cmd_listar
        else:
            analisador.add_argument("nome")
            analisador.add_argument("--sim", action="store_true",
                                    help="não pede confirmação")
            funcao = cmd_remover
        return funcao, analisador.parse_args(argv[1:])
    analisador = argparse.ArgumentParser(prog="residuos", usage=USO[5:])
    analisador.add_argument("log", help="arquivo de log ou pasta do caso")
    analisador.add_argument("--nome")
    analisador.add_argument("--tolerancia", type=float)
    analisador.add_argument("--intervalo", type=int, default=INTERVALO_PADRAO)
    args = analisador.parse_args(argv)
    if args.tolerancia is not None and not 0 < args.tolerancia < float("inf"):
        analisador.error("--tolerancia deve ser um número positivo")
    return cmd_acompanhar, args


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if not argv:
        print(USO)
        return 2
    funcao, args = interpretar(argv)
    try:
        return funcao(args)
    except (Erro, OSError) as erro:
        print("Erro: %s" % erro, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
