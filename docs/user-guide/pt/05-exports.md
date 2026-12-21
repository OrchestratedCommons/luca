<!-- SPDX-License-Identifier: Apache-2.0 -->

# Exportações

Esta página explica como tirar dados e relatórios do LUC Analytics (LUCA), e quando cada exportação não está disponível.

Nesta página, um controle ou um rótulo do aplicativo está em **negrito**. Uma mensagem do aplicativo está entre "aspas duplas".

## Resumo das exportações

| Exportação | Onde está o controle | Formato | Nome do arquivo |
| --- | --- | --- | --- |
| Resultados da lista, pós-2020 | O menu **⋯** da lista na página de listas, item **Exportar** | CSV | `<list name> - post2020.csv` |
| Resultados da lista, pós-2020 | A aba **AVALIAÇÃO DE RISCO PÓS-2020** de uma lista, botão **⬇ Baixar CSV** | CSV | `<list name> - post2020.csv` |
| Resultados da lista, alertas | A aba **ALERTAS RECENTES DE PERTURBAÇÃO** de uma lista, botão **⬇ Baixar CSV** | CSV | `<list name> - alerts.csv` |
| Resultados da lista, fatores de emissão | O menu **⋯** da lista na página de listas, item **Baixar fatores de emissões (CSV)** | CSV | `<list name> - ef.csv` |
| Resultados da lista, fatores de emissão | A aba **FATOR DE EMISSÕES** de uma lista, botão **⬇ Baixar CSV** | CSV | `<list name> - ef-<year>.csv` |
| Um local | O painel **Detalhes do local**, botão **⬇ Baixar CSV** | CSV | `<list name> - location <id> detail.csv` |
| Relatório de um local | O painel **Detalhes do local**, botão **Baixar PDF** | PDF | `location-<id>-report.pdf`, `location-<id>-post2020-alerts-report.pdf` ou `location-<id>-ef-report.pdf` |
| Dados usados | Vem com cada exportação CSV, como um segundo arquivo | CSV | `<CSV name>.data-used.csv` |
| Configuração de mapa | Um mapa, painel **Configuração**, botão **Baixar uma cópia** | `.mpky` (JSON) | O nome da configuração, por exemplo `mapkey_0001.mpky` |

Se o nome da lista não der um nome de arquivo utilizável, o aplicativo usa o ID da lista, por exemplo `list-<list id>-post2020.csv` ou `location-<id>-detail.csv`. O aplicativo substitui os caracteres que o Windows, o macOS ou o Linux não permitem em um nome de arquivo.

## Quando uma exportação está disponível

O navegador e o servidor fazem, cada um, uma verificação antes de uma exportação. As duas verificações usam a mesma regra:

- Uma exportação de uma lista completa está disponível somente quando a análise da lista está concluída.

- Uma exportação de um local está disponível somente quando a análise desse local está concluída.

| Exportação | Condição necessária |
| --- | --- |
| CSV da lista e o arquivo de dados usados dele (**Exportar** e os dois botões **⬇ Baixar CSV**) | O status da lista é concluído. Antes disso, a dica mostra "A exportação CSV ficará disponível quando a análise desta lista for concluída." |
| CSV do local e o arquivo de dados usados dele | Cada análise da lista está concluída para esse local. |
| CSV de fatores de emissão e o arquivo de dados usados dele (item do menu **Baixar fatores de emissões (CSV)** e o botão da aba **FATOR DE EMISSÕES**) | O status da lista é concluído, e nenhum local da lista ainda está processando seus fatores de emissão. Antes disso, o botão não fica disponível e a dica mostra o mesmo texto. |
| PDF do local | A análise pós-2020 desse local está concluída. O mapa também deve estar pronto para captura. Se a lista tem fatores de emissão, a análise de emissão desse local também deve estar concluída para um relatório que contém fatores de emissão. Antes disso, os itens de menu **Um relatório - todas as análises** e **Relatório FE** não ficam disponíveis. No painel aberto na guia **FATOR DE EMISSÕES**, você também pode obter o relatório FE quando somente a análise de emissões está concluída. |

Estes são os resultados das verificações:

- Você não pode exportar o CSV de uma lista que não está concluída. Uma lista com o rótulo **Incompleta** (por exemplo, depois de **Parar e confirmar**) fica nesta condição. Para uma lista assim, exporte cada local concluído.

- Você pode baixar o CSV ou o PDF de um local concluído. Os outros locais da lista não precisam estar concluídos.

- O PDF de um local em uma lista que não está concluída tem uma nota, por exemplo "Relatório gerado a partir de uma lista parcialmente analisada — 40/50 locais analisados (80%)". Se o aplicativo não conseguir contar os locais, a nota é "Relatório gerado a partir de uma lista parcialmente analisada — número de locais analisados não pôde ser confirmado".

- O aplicativo não escreve um zero no lugar de um valor que ele não calculou. Não há como ignorar estas verificações.

Se o servidor recusar uma exportação, o aplicativo mostra uma destas mensagens:

- "Exportação indisponível — nenhum local desta lista foi analisado ainda, então não há nada para exportar."

- "A exportação CSV ficará disponível quando a análise desta lista for concluída."

- "Exportação indisponível — a análise deste local ainda não foi concluída. A exportação ficará disponível quando todas as análises dele estiverem concluídas."

- "Exportação de PDF indisponível — nenhum local foi analisado para esta lista ainda."

Para mais dados sobre os estados da análise, consulte [03-analysis-and-results.md](03-analysis-and-results.md).

## Exportar os resultados de uma lista como CSV

Você pode iniciar a exportação pós-2020 na página de listas ou na lista. Os dois controles dão o mesmo arquivo.

Na página de listas:

1. Vá para a página de listas (**Listas**).
2. Na linha da lista, pressione **⋯**.
3. Selecione **Exportar**.

Na lista:

1. Abra a lista.
2. Selecione a aba **AVALIAÇÃO DE RISCO PÓS-2020** ou a aba **ALERTAS RECENTES DE PERTURBAÇÃO**.
3. Se você usar a aba de alertas, defina as datas dos alertas no chip de datas **Alertas**. O CSV usa as mesmas datas.
4. Pressione **⬇ Baixar CSV**.

O navegador baixa dois arquivos: o CSV e o arquivo de dados usados dele. Para o arquivo de dados usados, consulte "O arquivo de dados usados" abaixo.

### Conteúdo do CSV pós-2020

O CSV tem uma linha para cada local. As colunas são:

- A identidade do local: `location_id`, `location_name`, `load_order`, `status`, `centroid_lat`, `centroid_lon`.

- A data da análise e a versão do conjunto de dados: `post2020_analysis_date`, `post2020_dataset_version`.

- As áreas em hectares: `total_area_ha`, `sbtn_area_ha`, `jrc_area_ha`, e os indicadores `sbtn_flag` e `jrc_flag`.

- A perda depois de 2020 para cada mapa florestal de base: `sbtn_loss_ha_post2020`, `jrc_loss_ha_post2020`. Também há uma coluna para cada ano de perda, por exemplo `sbtn_loss_ha_2021`.

- Os fatores da perda de cobertura arbórea: uma coluna `driver_<name>_ha` para cada fator. Depois, `dominant_driver`, `dominant_share`, `dominant_is_mixed` e `dominant_is_none`.

- Os erros: `error_code`, `error_number` e `explanation`. O número em `error_number` é o número padrão do erro, e a explicação começa com esse número, no idioma da exportação. Para o significado de cada número e a ação que o corrige, consulte [07-troubleshooting.md](07-troubleshooting.md#códigos-de-erro), seção "Códigos de erro".

- O estado: `finished_state`, `list_status`, `list_locations_computed`, `list_locations_total`.

A coluna de terras indígenas (`indig_area`) que o script da WRI adiciona para os usuários com acesso aos
dados privados da WRI não é fornecida.

### Conteúdo do CSV de fatores de emissão

O CSV de fatores de emissão tem uma linha para cada local, para um ano de referência. O item do menu dá o ano mais recente. O botão da aba **FATOR DE EMISSÕES** dá o ano que você selecionou em **Ano de referência**. O arquivo tem as mesmas colunas de identidade, erro e estado do CSV pós-2020. Ele também tem estas colunas:

- A data da análise e a versão do conjunto de dados: `ef_analysis_date`, `ef_dataset_version`.

- A área em hectares: `total_area_ha`.

- O ano e o produto básico: `reporting_year`, `commodity`, `commodity_code`.

- A produtividade e a produção: `yield_kg_ha`, `production_Mg`.

- Os fatores: `ef_total_MgCO2e_per_Mg_production`, `ef_co2_MgCO2e_per_Mg_production`, `ef_ch4_MgCO2e_per_Mg_production` e `ef_n2o_MgCO2e_per_Mg_production`.

Um local sem uma produtividade tem células vazias para a produção e os fatores. A coluna `explanation` dele diz, por exemplo: "Sem produtividade para 2025: adicione uma para calcular o fator de emissão." O arquivo não tem uma linha para o total da lista. Cada fator é para um local.

### Conteúdo do CSV de alertas

O CSV de alertas tem uma linha para cada local. Ele tem as mesmas colunas de identidade, área, erro e estado do CSV pós-2020. Ele também tem estas colunas: `alerts_analysis_date`, `alerts_dataset_version`, `alert_area_ha`, `alert_sbtn_area_ha`, `alert_jrc_area_ha`, `window_start` e `window_end`. As duas colunas de janela mostram as datas dos alertas que o arquivo conta.

## Exportar um local como CSV

1. Abra a lista.
2. Na linha do local, pressione **DETALHES**. O painel **Detalhes do local** abre.
3. Pressione **⬇ Baixar CSV**.

O CSV tem uma linha. Ele contém as colunas de identidade, área, perda e fatores do CSV pós-2020, e as colunas de alertas do CSV de alertas. Ele também contém a coluna `annotation`, que é a sua nota sobre o local. Se a lista tiver fatores de emissão, o CSV também tem a coluna `ef_total_area_ha`. Para cada ano de referência ele tem as colunas `yield_kg_ha_<year>`, `production_Mg_<year>`, `ef_total_MgCO2e_per_Mg_production_<year>` e as três colunas dos gases para esse ano. O navegador também baixa o arquivo de dados usados desse local.

## Baixar um relatório PDF de um local

1. Abra a lista.
2. Na linha do local, pressione **DETALHES**.
3. Aguarde até que o mapa no painel **Detalhes do local** esteja totalmente desenhado.
4. Pressione **Baixar PDF**.
5. Se a lista tiver fatores de emissão, um menu abre. Pressione um destes itens:
   - **Um relatório - todas as análises**: um PDF com todas as análises do local (`location-<id>-report.pdf`).
   - **Relatório Pós-2020 e Alertas**: somente as partes pós-2020 e de alertas (`location-<id>-post2020-alerts-report.pdf`).
   - **Relatório FE**: somente os fatores de emissão (`location-<id>-ef-report.pdf`).

Se a análise de emissões do local não estiver concluída, **Um relatório - todas as análises** e **Relatório FE** não ficam disponíveis. Se você abrir o painel na guia **FATOR DE EMISSÕES** e somente a análise de emissões estiver concluída, **Baixar PDF** cria o relatório FE.

Enquanto o aplicativo cria o PDF, o mapa mostra "Preparando o relatório...". Antes de criar o PDF, o aplicativo aguarda os blocos do mapa base e as camadas de análise. Se eles não estiverem prontos, o aplicativo não cria o arquivo. Ele mostra uma mensagem que informa a causa. Por exemplo: "Exportação de PDF indisponível — ainda aguardando: o carregamento dos blocos do mapa base (6 de 9 carregados). Aguarde e tente novamente." Se a análise de emissões não estiver concluída, a mensagem é "Fatores de emissão ainda está sendo processado para este local."

O PDF está na orientação paisagem. O relatório de todas as análises contém estes itens:

1. Um título: o nome e o ID do local.
2. Uma nota, somente se a lista não estiver concluída. A nota informa o número de locais concluídos. Consulte "Quando uma exportação está disponível" acima.
3. Duas imagens de mapa: "Limite no mapa base" e "Limite + camadas de análise ativas no mapa base".
4. "Configurações de camada usadas nestas imagens". Esta parte informa a cor e a opacidade de cada camada, os anos de perda, as datas dos alertas e a resolução do mapa.
5. Os detalhes do local: o nome, a área e as suas notas.
6. A tabela de perda florestal para cada ano, para o mapa florestal SBTN e o mapa florestal JRC.
7. Os alertas, se a lista tiver a análise de alertas.
8. Os fatores da perda de cobertura arbórea, como um gráfico de pizza com uma legenda. Se não houver dados de fatores, o PDF informa isso.
9. Os fatores de emissão, apenas se a lista tiver fatores de emissão. Antes desta página, uma página mostra duas imagens de mapa do grupo de mapas **FE**, com a camada **Janela de pixels de retrospectiva do FE** e a legenda dela. O título é "Fatores de emissões (mudança direta no uso da terra)". A linha de unidade mostra "t CO2e / t". Uma tabela mostra uma linha para cada ano de referência, com as colunas **Ano de referência**, **Total (soma dos gases)**, CO2, CH4 e N2O. Uma linha dá o nome, o produto básico, a área, a produtividade e a produção do ano mais recente. Uma anotação informa o método. Um ano sem uma produtividade mostra "Produtividade necessária" no lugar de números.
10. "Dados usados": os conjuntos de dados e as versões deles. Se o relatório tiver fatores de emissão, uma segunda parte "Dados usados" informa os conjuntos de dados da análise de emissões.
11. "Como citar os dados": o texto de atribuição.

O **Relatório Pós-2020 e Alertas** contém os itens 1 a 8, 10 e 11, sem os fatores de emissão.

O **Relatório FE** contém estes itens:

1. Um título: o nome e o ID do local, e a nota se a lista não estiver concluída.
2. Duas imagens de mapa do grupo de mapas **FE** e a legenda da camada **Janela de pixels de retrospectiva do FE**.
3. Os fatores de emissão, como no item 9 acima.
4. "Dados usados": somente os conjuntos de dados da análise de emissões.
5. "Como citar os dados": o texto de atribuição.

O relatório FE não tem os detalhes do local, a perda florestal, os alertas e os fatores da perda.

**NOTA:** As imagens de mapa podem ser maiores que na tela. Então o PDF informa a escala, por exemplo "Painéis de mapa ampliados ×2.00 da resolução da tela para este relatório."

Para os controles do mapa que alteram as imagens, consulte [04-maps.md](04-maps.md).

## O arquivo de dados usados

Cada exportação CSV vem com um segundo arquivo. O nome dele é o nome do CSV com `.data-used.csv` no lugar de `.csv`. Ele contém uma linha para cada conjunto de dados de origem, com estas colunas: `dataset`, `version_id`, `date`, `date_kind`, `local_or_s3`, `profile`, `currency_at_run`, `hash`, `location`.

O arquivo de dados usados é escrito da mesma forma que o CSV com que ele vem: UTF-8 com uma marca de ordem de bytes (BOM), as linhas terminam com CR LF, e o separador é o que o CSV usa (`;` na forma com ponto e vírgula). Leia-o com `encoding="utf-8-sig"` (ou `utf-8-sig` no pandas) para que a marca não faça parte do nome da primeira coluna.

Se a análise foi executada antes de o aplicativo registrar a vigência (as datas dos conjuntos de dados e o perfil), o arquivo ainda tem uma linha para cada conjunto de dados de origem, com a versão, a data, o tipo de data, local ou S3, o hash e a localização que a execução registrou. Onde a execução não registrou uma data, a linha diz `data não registrada`; a coluna do perfil diz `nenhum`.

O arquivo de dados usados do CSV de fatores de emissão nomeia somente os conjuntos de dados que a análise de emissões lê: `pixel_area`, `filtered_tcl_year`, `emis_co2`, `emis_ch4` e `emis_n2o`. Ele não nomeia Florestas naturais SBTN e Cobertura florestal global JRC 2020.

O arquivo tem uma linha com o texto `vigência não registrada` somente quando a execução não registrou nenhum conjunto de dados (por exemplo, a lista de demonstração).

O CSV pode ser baixado quando o arquivo de dados usados não é. Então o aplicativo mostra "O CSV foi baixado, mas o arquivo complementar "Dados usados" (as datas dos conjuntos de dados de origem) não pôde ser baixado." Pressione o botão novamente para obter os dois arquivos.

## Formato dos arquivos CSV

- O texto está em UTF-8 com uma marca de ordem de bytes (BOM). As linhas terminam com CR LF.

- A primeira linha é um cabeçalho legível por máquina (consulte "Ler este arquivo em código" abaixo). Depois dela vêm as linhas de atribuição. A linha de títulos da tabela vem depois delas.

- As linhas de atribuição são linhas de comentário: cada uma começa com `# `. Cada linha é escrita como UMA célula entre aspas, nas duas formas da tabela e em todas as linhas, mesmo em uma linha que não tem separador. Assim, uma planilha mantém cada linha na coluna A, e um programa que lê o arquivo com qualquer um dos separadores ainda obtém um campo por linha de comentário. Uma citação tem vírgulas (as listas de autores), e sem as aspas uma planilha dividiria a citação em muitas células acima da tabela. O texto da citação em si não muda. A hierarquia aparece com recuo: um conjunto de dados é uma linha de título com o nome e a licença dele, e as citações dele vêm depois com dois espaços na frente (o nome de um componente e a citação dele ficam na mesma linha, por exemplo `#   GLAD-L: Hansen, M.C., ...`).

- Os números não têm separador de milhares. As áreas têm no máximo 4 casas decimais.

- Uma célula fica vazia quando o aplicativo não tem valor para ela, por exemplo um local com um erro. O aplicativo não escreve um zero no lugar de um valor que ele não calculou.

**NOTA:** Se uma célula de texto começar com `=`, `+`, `-`, `@` ou uma tabulação, o aplicativo coloca `'` antes do texto. Assim, um programa de planilhas não lê o texto como uma fórmula.

### Vírgula ou ponto e vírgula

Uma planilha em uma região que escreve uma vírgula decimal (por exemplo pt-BR, es-CO ou fr) espera `;` entre os valores e `,` nos números. O aplicativo escreve duas formas da mesma tabela:

| Forma | Separador | Marca decimal | Exemplo |
| --- | --- | --- | --- |
| Vírgula (o padrão) | `,` | `.` | `3043.26` |
| Ponto e vírgula | `;` | `,` | `3043,26` |

Em **Configurações**, em **CSV para planilhas**, escolha **Automático (idioma deste navegador)**, **Vírgula + ponto decimal** ou **Ponto e vírgula + vírgula decimal**. **Automático (idioma deste navegador)** segue a localidade do seu navegador, não o idioma do aplicativo: um navegador configurado para uma região com vírgula decimal recebe a forma com ponto e vírgula, e um navegador configurado para o México (um ponto decimal) mantém a forma com vírgula.

O cabeçalho de máquina de cada arquivo informa a forma que o arquivo usa, então um programa não precisa saber. O comando `luc-analytics export --csv-format semicolon` escreve a forma com ponto e vírgula, e a API aceita `?csv_format=semicolon` nas três rotas de exportação.

### As colunas de versão do conjunto de dados

As colunas `post2020_dataset_version`, `alerts_dataset_version` e `ef_dataset_version` contêm um carimbo curto, por exemplo:

```
recorded=2026-10-20T05:36:26Z | data-used: tcl_year=v5 | jrc_area=v4
```

Cada par `<dataset>=<version_id>` nomeia exatamente uma linha do arquivo de dados usados que vem com a exportação (consulte "O arquivo de dados usados" acima): compare o par com as colunas `dataset` e `version_id` desse arquivo. A declaração completa — a data, o tipo de data, local ou S3, o perfil, a atualidade no momento da execução, o hash e a localização — está somente no arquivo de dados usados, então o mesmo texto não se repete em cada linha da tabela. O carimbo em `ef_dataset_version` nomeia somente os conjuntos de dados da análise de emissões.

Uma execução que o aplicativo registrou antes de a vigência ser guardada escreve o mesmo carimbo, sem nada depois de `recorded=`:

```
recorded= | data-used: tcl_year=v5 | jrc_area=v4
```

A versão, a data, o tipo de data, local ou S3, o hash e a localização dessa execução estão nas linhas do arquivo de dados usados, como descrito acima.

## Ler este arquivo em código

Não diga ao seu programa para ignorar as linhas que começam com `#`. As aspas vêm primeiro nessas linhas, então um leitor que procura um `#` no início (por exemplo `pandas.read_csv(..., comment="#")`) não as ignora e lê as citações como linhas de dados.

Em vez disso, leia a primeira linha. Ela é uma linha de comentário escrita como uma célula entre aspas, e informa o número de linhas a ignorar e o separador e a marca decimal do arquivo:

```
# luc-analytics-csv | format=1 | preamble=12 | delimiter=',' | decimal='.' | lang=en
```

`preamble` conta as linhas iniciais a ignorar, incluindo esta linha de cabeçalho. Assim, o cabeçalho das colunas é a primeira linha depois das linhas ignoradas. O valor depende da análise: mais conjuntos de dados (e mais componentes de alertas) adicionam linhas.

Os valores são separados por ` | `, e `delimiter` e `decimal` estão entre aspas porque os próprios valores são pontuação. Um arquivo exportado por uma versão anterior tem as mesmas chaves separadas por espaços e sem aspas; os trechos abaixo leem a nova forma (o leitor do próprio aplicativo, `csv_format.read_export`, lê as duas).

Com o módulo `csv` do Python:

```python
import csv

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }
    for _ in range(int(fields["preamble"]) - 1):
        f.readline()
    rows = list(csv.reader(f, delimiter=fields["delimiter"]))
```

Com o pandas:

```python
import pandas as pd

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }

df = pd.read_csv(
    path,
    encoding="utf-8-sig",
    sep=fields["delimiter"],
    decimal=fields["decimal"],
    skiprows=int(fields["preamble"]),
)
```

Nos dois trechos, `path` é o caminho do arquivo CSV. `fields["delimiter"]` e `fields["decimal"]` são os dois valores que o arquivo declara, então o mesmo código lê a forma com vírgula e a forma com ponto e vírgula.

## Atribuição e licenças

Os "Termos de Uso Especiais do WRI para GNW Self-Hosted Monitoring" se aplicam aos dados. Você deve atribuir os dados quando compartilhar um resultado. Você não pode sugerir que o WRI endossa, patrocina, certifica ou aprova você ou o seu uso dos dados.

O aplicativo adiciona o texto de atribuição a cada exportação CSV e a cada relatório PDF. O texto tem estas partes:

1. A citação do GNW, com a data de acesso: "Global Nature Watch. [ano]. World Resources Institute. Acessado em [data]." A data de acesso é a data em que a última execução da lista terminou.
2. A citação de cada conjunto de dados que a exportação usa, com a licença dele.
3. "Calculado com o LUC Analytics, um projeto independente, usando métodos adaptados dos scripts publicados pelo WRI (post2020.py, GNW Self-Hosted Monitoring). O WRI não endossa este projeto nem seus resultados."
4. "O uso destes dados está sujeito aos Termos de Uso Especiais do WRI para GNW Self-Hosted Monitoring: https://www.wri.org/about/legal/gnw-shm-tos"

Os conjuntos de dados de cada exportação são:

| Exportação | Conjuntos de dados |
| --- | --- |
| CSV pós-2020 | Perda de cobertura arbórea, Florestas naturais SBTN, Cobertura florestal global JRC 2020, Causas dominantes da perda florestal |
| CSV de alertas | Alertas integrados de perturbação globais, Florestas naturais SBTN, Cobertura florestal global JRC 2020 |
| CSV de fatores de emissão | Perda de cobertura arbórea, Emissões brutas (modelo de fluxo de carbono florestal) |
| CSV do local e PDF do local | Todos os cinco conjuntos de dados acima. Para uma lista que tiver fatores de emissão, também Emissões brutas (modelo de fluxo de carbono florestal). |
| Relatório FE (PDF) | Perda de cobertura arbórea, Emissões brutas (modelo de fluxo de carbono florestal) |

As licenças são:

| Licença | Conjuntos de dados |
| --- | --- |
| CC BY 4.0 | Perda de cobertura arbórea, Florestas naturais SBTN, Causas dominantes da perda florestal, Alertas integrados de perturbação globais, Emissões brutas (modelo de fluxo de carbono florestal) |
| Gratuito, sem restrição de uso (Regulamento Copernicus da Comissão Europeia) | Cobertura florestal global JRC 2020 |

Para uma lista com dados de demonstração sintéticos, o texto de atribuição é diferente. Ele diz "Dados sintéticos de demonstração gerados pelo LUC Analytics. Nenhum conjunto de dados do WRI foi lido para estes números."

Para ler o texto de atribuição no aplicativo, pressione **Fontes de dados e licenças** na parte de baixo da página. O texto completo está no arquivo `DATA-ATTRIBUTION.md` no repositório do projeto.

**CUIDADO:** Mantenha as linhas de atribuição quando você copiar dados de um CSV para outro arquivo. Se você removê-las, o novo arquivo não informa aos leitores a fonte e a licença dos dados.

## Baixar uma configuração de mapa

Uma configuração de mapa guarda os ajustes dos seus mapas em um arquivo, para que você possa usá-los novamente. Ela não é uma exportação de resultados.

1. Em um mapa, pressione **Configuração**.
2. Em **Configurações salvas**, selecione a configuração.
3. Pressione **Baixar uma cópia**.

O arquivo é um documento JSON com a extensão `.mpky`. Para adicionar o arquivo a uma instalação diferente, pressione **Adicionar deste computador…** em um mapa dessa instalação. Para mais dados, consulte [04-maps.md](04-maps.md).

## Exportação pela linha de comando

O programa também tem o comando `luc-analytics export` para administradores. Ele escreve o CSV de uma lista (`--analysis post2020` ou `--analysis alerts`) ou de um local (`--analysis detail --location-id <id>`). Os argumentos `--start` e `--end` definem as datas dos alertas. O argumento `--output` define o arquivo. Sem `--output`, o comando escreve na saída padrão.

O comando usa as mesmas verificações que o aplicativo. Para uma lista inteira, a lista deve estar concluída. Para um único local, esse local deve estar concluído. Se a verificação falhar, o comando não escreve nenhum arquivo. Ele mostra uma mensagem que começa com `export_refused:` e para com o código de saída 1. O comando não escreve o arquivo de dados usados. O comando escreve o texto de atribuição em inglês.
