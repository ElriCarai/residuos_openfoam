# Mapa do sistema

Máquina (`agente/`) envia para um repositório git privado; o painel (`docs/`) só lê.

- `instalar.sh`: cria o link `~/.local/bin/residuos` para `agente/residuos.py`.
- `FORMATO.md`: contrato do `dados.json` entre a máquina e o painel.
- `agente/residuos.py`: CLI. `main`, `interpretar` (argumentos), `cmd_acompanhar`, `cmd_configurar`, `cmd_listar`, `cmd_remover`.
- `agente/residuos.py` (envio): `enviar` (branch `sim/<id>` com um commit sem pai), `branches_remotas`, `travar` (um por id).
- `agente/residuos.py` (laço): `acompanhar` (lê, envia no intervalo), `envio_final` (insiste ao parar), `Parada` (Ctrl+C/SIGTERM).
- `agente/residuos.py` (git): `git` (com tempo limite), `explicar` (dica de erro de acesso), `ler_config`/`salvar_config`.
- `agente/leitor.py`: `LeitorLog` (leitura incremental do log), `ler`, `dados` (monta o `dados.json`), `indices_amostra` (pontos enviados).
- `docs/index.html`: tela da chave e estrutura do painel.
- `docs/app.js`: lógica do painel. `consultar` e `atualizar` (GitHub), `carregarDemo`, `estadoDe`, `desenharLista`, `desenharSim`, `telaChave`, `abrirPainel`, `montarComando`.
- `docs/grafico.js`: gráfico de resíduos. `desenhar`, `mostrar` (tooltip), `iniciar`.
- `docs/estilo.css`: estilos do painel.
- `docs/demo/gerar.py`: gera as simulações fictícias do modo `?demo`; `docs/demo/*.json` são os dados.
- `testes/test_residuos.py`, `testes/test_leitor.py`: testes unitários da CLI, envio e leitor (`python3 -m unittest discover -s testes`).
- `testes/painel.js`: testes do painel com Playwright, API do GitHub interceptada (`node testes/painel.js`).
- `README.md`: instalação, uso e privacidade.
