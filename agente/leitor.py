"""Leitura incremental de um log do OpenFOAM. Não usa rede; o log só é lido."""

import datetime
import math
import os
import re
from array import array
from collections import deque

BLOCO = 1 << 20
LINHA_MAXIMA = 1 << 20
PONTOS_FINAIS = 500
PONTOS_ANTIGOS = 1000
LINHAS_FIM_LOG = 100

_NUM = r"[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?"
_VALOR = r"(?:%s|[-+]?(?:nan|inf)[\w()]*)" % _NUM

_TEMPO = re.compile(r"^Time = (%s)s?(?=\s|$)" % _NUM)
_RESIDUO = re.compile(
    r"([\w:<>]+):\s+Solving for ([^,/\\]+), Initial residual = (%s), "
    r"Final residual = (%s), No Iterations ([0-9]+)" % (_VALOR, _VALOR))
_REGIAO = re.compile(r"Solving for (?:fluid|solid) region ([\w.\-]+)")
_EXECUCAO = re.compile(r"ExecutionTime = (%s) s" % _NUM)
_RELOGIO = re.compile(r"ClockTime = (%s) s" % _NUM)
_EXEC = re.compile(r"^Exec\s+:\s+(\S+)")
_CONVERGIU = re.compile(
    r"^(?:SIMPLEC?|PIMPLE|PISO):? solution converged in [0-9]+ iterations")
_LACO = re.compile(
    r"^PIMPLE: (?:Converged|Not converged) (?:in|within) [0-9]+ iterations")
_PILHA_FPE = re.compile(r"^(?:\[[0-9]+\]\s*)?#[0-9]+\s+.*sigFpe")
_FATAL = re.compile(r"(?:--> )?FOAM FATAL(?: IO)? ERROR|FOAM FATAL")
_COURANT = re.compile(
    r"^(?:Region: [\w.\-]+ )?Courant Number mean: %s max: %s" % (_VALOR, _VALOR))
_CONTINUIDADE = re.compile(
    r"^time step continuity errors : sum local = %s, global = %s, "
    r"cumulative = %s" % (_VALOR, _VALOR, _VALOR))
_DELTAT = re.compile(r"^deltaT = %s" % _NUM)


def _numero(texto):
    """float do texto; formas estranhas de nan/inf viram nan."""
    try:
        return float(texto)
    except ValueError:
        return math.nan


def _tres(valor):
    """3 algarismos significativos, ou None para nan/inf/ausente."""
    if not math.isfinite(valor):
        return None
    return float("%.3g" % valor)


def _iso(segundos):
    quando = datetime.datetime.fromtimestamp(segundos, datetime.timezone.utc)
    return quando.strftime("%Y-%m-%dT%H:%M:%SZ")


def indices_amostra(total):
    """Índices enviados: os 500 últimos e até 1000 iguais dos anteriores."""
    antigos = max(0, total - PONTOS_FINAIS)
    if antigos <= PONTOS_ANTIGOS:
        inicio = list(range(antigos))
    else:
        inicio = [i * (antigos - 1) // (PONTOS_ANTIGOS - 1)
                  for i in range(PONTOS_ANTIGOS)]
    return inicio + list(range(antigos, total))


class LeitorLog:
    def __init__(self, caminho):
        self.caminho = caminho
        self._zerar()

    def _zerar(self):
        self._posicao = 0
        self._resto = b""
        self._descartando = False
        self._identidade = None
        self._cabeca = b""
        self.log_modificado = None
        self.solver = None
        self.estado = "rodando"
        self.fim = False          # o log acabou: End, erro fatal ou exceção
        self.passos = 0
        self.tempo = None         # texto do tempo do último passo completo
        self.relogio = None
        self._tem_clock = False
        self._tempos = array("d")
        self._campos = {}         # nome -> array('d'), um valor por passo
        self._ultimo = {}
        self._fim_log = deque(maxlen=LINHAS_FIM_LOG)
        self._passo = None        # (tempo, resíduos, linhas) em andamento
        self._regiao = None

    # ----- leitura do arquivo -----

    def ler(self):
        """Lê o que há de novo. Devolve True se leu algo ou recomeçou."""
        try:
            arquivo = open(self.caminho, "rb")
        except FileNotFoundError:
            return False
        with arquivo:
            info = os.fstat(arquivo.fileno())
            identidade = (info.st_dev, info.st_ino)
            mudou = False
            if self._identidade is not None and (
                    identidade != self._identidade
                    or info.st_size < self._posicao
                    or arquivo.read(len(self._cabeca)) != self._cabeca):
                # solver reiniciado: arquivo novo ou reescrito
                self._zerar()
                mudou = True
            self._identidade = identidade
            self.log_modificado = info.st_mtime
            if len(self._cabeca) < 512:
                arquivo.seek(0)
                self._cabeca = arquivo.read(min(512, info.st_size))
            arquivo.seek(self._posicao)
            while self._posicao < info.st_size:
                bloco = arquivo.read(min(BLOCO, info.st_size - self._posicao))
                if not bloco:
                    break
                self._posicao += len(bloco)
                self._processar(bloco)
                mudou = True
        return mudou

    def _processar(self, bloco):
        linhas = (self._resto + bloco).split(b"\n")
        self._resto = linhas.pop()
        if self._descartando and linhas:
            del linhas[0]
            self._descartando = False
        if len(self._resto) > LINHA_MAXIMA:
            self._resto = b""
            self._descartando = True
        for linha in linhas:
            self._linha(linha)

    # ----- interpretação -----

    def _linha(self, bruta):
        if b"Initial residual" in bruta:
            self._residuo(_texto(bruta))
        elif bruta.startswith(b"Time = "):
            achou = _TEMPO.match(_texto(bruta))
            if achou:
                self._fechar_passo()
                tempo = achou.group(1)
                self._passo = (tempo, {}, deque(maxlen=LINHAS_FIM_LOG))
                self._regiao = None
                self._guardar("Time = " + tempo)
        elif b"ExecutionTime = " in bruta:
            self._tempo_execucao(_texto(bruta))
        elif bruta.startswith(b"End") and bruta.rstrip() == b"End":
            self._encerrar("terminou")
        elif b"FOAM FATAL" in bruta:
            self._guardar(_FATAL.search(_texto(bruta)).group(0))
            self._encerrar("erro")
        elif b"Floating point exception" in bruta or b"sigFpe" in bruta:
            texto = _texto(bruta)
            # o cabeçalho "sigFpe : ... exception trapping" não é erro
            if "exception trapping" not in texto and (
                    "Floating point exception" in texto
                    or _PILHA_FPE.match(texto)):
                self._encerrar("divergiu")
        elif b"solution converged" in bruta:
            achou = _CONVERGIU.match(_texto(bruta))
            if achou:
                self._guardar(achou.group(0))
                self._fechar_passo()
                if self.estado in ("rodando", "terminou"):
                    self.estado = "convergiu"
        elif bruta.startswith(b"PIMPLE: "):
            achou = _LACO.match(_texto(bruta))
            if achou:
                self._guardar(achou.group(0))
        elif b"Courant Number" in bruta:
            self._copiar(_COURANT, bruta)
        elif bruta.startswith(b"time step continuity"):
            self._copiar(_CONTINUIDADE, bruta)
        elif bruta.startswith(b"deltaT = "):
            self._copiar(_DELTAT, bruta)
        elif bruta.startswith(b"Exec "):
            achou = _EXEC.match(_texto(bruta))
            if achou:
                nome = achou.group(1).replace("\\", "/").rsplit("/", 1)[-1]
                self.solver = re.sub(r"[^\w.+\-]", "", nome) or None
                # outra execução acrescentada ao mesmo log
                self._fechar_passo()
                self.estado = "rodando"
                self.fim = False
        elif b"Solving for " in bruta:
            achou = _REGIAO.search(_texto(bruta))
            if achou:
                self._regiao = achou.group(1)

    def _copiar(self, padrao, bruta):
        """Guarda em fim_log só o trecho reconhecido da linha."""
        achou = padrao.match(_texto(bruta))
        if achou:
            self._guardar(achou.group(0))

    def _guardar(self, linha):
        if self._passo is not None:
            self._passo[2].append(linha)
        else:
            self._fim_log.append(linha)

    def _residuo(self, texto):
        achou = _RESIDUO.search(texto)
        if not achou:
            return
        solver, campo, inicial, final, iteracoes = achou.groups()
        a, b = _numero(inicial), _numero(final)
        if not (math.isfinite(a) and math.isfinite(b)):
            self.estado = "divergiu"
        self._guardar(achou.group(0))
        if self._passo is None:
            return
        if self._regiao:
            campo = self._regiao + ":" + campo
        # vale a primeira resolução do campo no passo
        self._passo[1].setdefault(campo, (a, b, int(iteracoes)))

    def _tempo_execucao(self, texto):
        execucao = _EXECUCAO.search(texto)
        if not execucao:
            return
        relogio = _RELOGIO.search(texto)
        linha = "ExecutionTime = %s s" % execucao.group(1)
        if relogio:
            linha += "  ClockTime = %s s" % relogio.group(1)
            self.relogio = float(relogio.group(1))
            self._tem_clock = True
        elif not self._tem_clock:
            self.relogio = float(execucao.group(1))
        self._guardar(linha)

    def _encerrar(self, estado):
        self._fechar_passo()
        self.fim = True
        if estado == "divergiu":
            self.estado = estado
        elif self.estado == "rodando" or (
                estado == "erro" and self.estado != "divergiu"):
            self.estado = estado

    def _fechar_passo(self):
        if self._passo is None:
            return
        tempo, residuos, linhas = self._passo
        self._passo = None
        for nome, valores in residuos.items():
            serie = self._campos.get(nome)
            if serie is None:
                serie = self._campos[nome] = array("d")
            # passos em que o campo não apareceu
            faltam = self.passos - len(serie)
            if faltam:
                serie.extend(array("d", [math.nan]) * faltam)
            serie.append(valores[0])
        self.passos += 1
        self._tempos.append(float(tempo))
        self.tempo = tempo
        self._ultimo = residuos
        self._fim_log = linhas

    # ----- saída -----

    def dados(self, nome, maquina, tolerancia=None, acompanhando=True,
              agora=None):
        """Dicionário no formato de FORMATO.md."""
        if agora is None:
            agora = datetime.datetime.now(datetime.timezone.utc).timestamp()
        indices = indices_amostra(self.passos)
        campos = []
        for campo, serie in self._campos.items():
            tamanho = len(serie)
            ultimo = self._ultimo.get(campo)
            if ultimo is not None:
                ultimo = {"inicial": _tres(ultimo[0]),
                          "final": _tres(ultimo[1]),
                          "iteracoes": ultimo[2]}
            campos.append({
                "nome": campo,
                "inicial": [_tres(serie[i]) if i < tamanho else None
                            for i in indices],
                "ultimo": ultimo,
            })
        relogio = self.relogio
        if relogio is not None and relogio.is_integer():
            relogio = int(relogio)
        return {
            "v": 1,
            "nome": nome,
            "maquina": maquina,
            "solver": self.solver,
            "estado": self.estado,
            "acompanhando": acompanhando,
            "atualizado": _iso(agora),
            "log_modificado": (None if self.log_modificado is None
                               else _iso(self.log_modificado)),
            "passos": self.passos,
            "tempo": self.tempo,
            "relogio_s": relogio,
            "tolerancia": tolerancia,
            "x": {"passo": [i + 1 for i in indices],
                  "tempo": [self._tempos[i] for i in indices]},
            "campos": campos,
            "fim_log": "\n".join(self._fim_log),
        }


def _texto(bruta):
    return bruta.decode("utf-8", "replace").rstrip("\r")
