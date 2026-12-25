# Formato dos dados

Contrato entre o comando `residuos` (nas máquinas) e o painel (GitHub Pages).

## Onde ficam

Repositório **privado** de dados (padrão `ElriCarai/residuos_dados`). Uma branch por
simulação, `sim/<id>`, com `<id>` = `<maquina>--<nome>` em minúsculas, só `[a-z0-9_-]`.
Cada envio troca a branch por **um único commit sem pai** (push forçado só dessa
branch), contendo só o arquivo `dados.json`. Assim o repositório não acumula histórico.

O painel lista `GET /repos/{dono}/{repo}/git/matching-refs/heads/sim/` e baixa
`dados.json` só das branches cujo SHA mudou.

## `dados.json`

```json
{
  "v": 1,
  "nome": "naca0012",
  "maquina": "Mac Studio",
  "solver": "simpleFoam",
  "estado": "rodando",
  "acompanhando": true,
  "atualizado": "2026-01-31T12:00:00Z",
  "log_modificado": "2026-01-31T11:59:58Z",
  "passos": 2,
  "tempo": "0.2",
  "relogio_s": 12,
  "tolerancia": null,
  "x": {"passo": [1, 2], "tempo": [0.1, 0.2]},
  "campos": [
    {"nome": "Ux", "inicial": [1, 0.12], "ultimo": {"inicial": 0.12, "final": 1.3e-6, "iteracoes": 2}}
  ],
  "fim_log": "Time = 0.2\n..."
}
```

- `estado`: `rodando`, `terminou` (achou `End`), `convergiu` (o log diz que convergiu),
  `divergiu` (nan/inf ou exceção de ponto flutuante) ou `erro` (`FOAM FATAL`).
- `acompanhando`: `false` quando o comando `residuos` parou de olhar o log.
  Em `rodando`, o comando reenvia ao menos a cada 5 min, mesmo sem novidade; se
  `atualizado` tem mais de 12 min, o painel mostra "sem sinal"; se `log_modificado` é mais
  de 30 min anterior a `atualizado`, mostra "log parado".
- `passos`: total de passos completos lidos. `x.passo` são os números de passo (a partir
  de 1) dos pontos enviados; todas as listas `inicial` têm o mesmo tamanho de `x.passo`.
- Pontos: os últimos 500 passos inteiros, mais até 1000 espaçados por igual dos anteriores.
- `inicial`: resíduo inicial da **primeira** vez que o campo é resolvido no passo, com 3
  algarismos significativos; `null` se o campo não foi resolvido ou deu nan/inf.
- `ultimo`: valores do último passo completo, também da primeira resolução.
- `relogio_s`: `ClockTime` (na falta dele, `ExecutionTime`), ou `null`.
- `tolerancia`: só existe se o usuário passar `--tolerancia`; o log não traz esse valor.
- `fim_log`: linhas do último passo, só de tipos conhecidos (tempo, Courant, resíduos,
  continuidade, tempo de execução, convergência, `FOAM FATAL`), no máximo 100.
  Nunca o cabeçalho nem caminhos de pasta.
