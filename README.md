# residuos_openfoam

Acompanha o log do solver OpenFOAM e mostra os resíduos num painel web, para ver as simulações de qualquer lugar. O comando `residuos` roda em cada máquina e envia os dados para um repositório privado; o painel só lê esse repositório.

## Como funciona

A máquina envia os dados (o comando `residuos` faz `git push` para o repositório `residuos_dados`). O site não acessa a máquina: ele só lê o repositório privado, com uma chave somente leitura.

## Primeira vez

**(a)** No GitHub, crie o repositório **privado** `residuos_dados`.

**(b)** Crie a chave de leitura (fine-grained token) em https://github.com/settings/personal-access-tokens/new:
- Repository access: *Only select repositories* > `residuos_dados`
- Permissions > *Contents*: *Read-only*

Essa chave é colada no painel. Ela não serve para enviar dados.

**(c)** Em cada máquina:

```bash
git clone https://github.com/ElriCarai/residuos_openfoam.git ~/residuos_openfoam
```

```bash
~/residuos_openfoam/instalar.sh
```

```bash
residuos configurar --maquina "Mac Studio"
```

O `git` da máquina precisa poder **enviar** para `residuos_dados` (SSH ou login do GitHub), porque é ele que publica os dados. O `configurar` só testa o acesso de leitura.

## Uso diário

Acompanhar uma simulação (a pasta do caso serve: o comando pega o `log.*` mais recente):

```bash
residuos log.simpleFoam --nome naca0012
```

Várias ao mesmo tempo, cada uma com um `--nome` diferente, em segundo plano:

```bash
nohup residuos log.simpleFoam --nome naca0012 > ~/residuos_naca0012.out 2>&1 &
```

Outras opções:
- `--tolerancia 1e-5`: marca no gráfico a tolerância de convergência (o log não traz esse valor).
- `--intervalo 60`: segundos entre envios (mínimo 20).

Listar e remover simulações do repositório:

```bash
residuos listar
```

```bash
residuos remover naca0012 --sim
```

Sem `--sim`, o comando pede confirmação. `remover` aceita o nome curto ou o id copiado do `listar`.

Painel: https://elricarai.github.io/residuos_openfoam/ (demonstração sem chave: `?demo` no fim do endereço).

## Privacidade

Enviado: nome da simulação e da máquina, estado, passos, tempo, resíduos por campo, nomes dos campos, tempo de relógio e as últimas linhas do solver (só linhas de tempo, Courant, resíduos, continuidade, tempo de execução, convergência e erros).

Não enviado: cabeçalho do log, caminhos de pastas, malha e resultados.

O nome padrão é o nome da pasta do caso. Para trocá-lo, use `--nome`. Se o nome da pasta for sigiloso, use outro.

Para revogar a chave de leitura, use https://github.com/settings/personal-access-tokens.

## Problemas comuns

- `residuos: command not found`: adicione `~/.local/bin` ao PATH (o `instalar.sh` mostra a linha) e abra um novo terminal.
- `instalar.sh` recusou por existir um `~/.local/bin/residuos`: ele não é o link deste projeto e não foi alterado. Confira o arquivo e remova-o manualmente, se puder.
- `sem acesso ao repositório`: confira a URL (`residuos configurar --repositorio URL`) e o login do git. Para SSH, teste com `ssh -T git@github.com`.
- `já existe um residuos enviando`: outra execução usa o mesmo nome. Use `--nome` com outro valor.
- `nenhum log.* em ...`: a pasta não tem log. Passe o arquivo de log direto.
- Painel mostra "sem sinal": o `residuos` parou de enviar. Verifique o processo e o arquivo `.out` do `nohup`.
- Painel mostra "log parado": o solver está há mais de 30 min sem escrever no log. Pode ter sido encerrado, ou o passo é muito lento.

## Testes

```bash
python3 -m unittest discover -s testes
```

```bash
node testes/painel.js
```

```bash
node testes/ponta_a_ponta.js
```

Os dois últimos precisam do pacote `playwright` instalado (`npm install playwright`).
