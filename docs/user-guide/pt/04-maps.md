# Mapas

Esta página explica como usar os mapas do LUC Analytics.

## Os dois mapas

O LUC Analytics tem dois mapas:

- O mapa de todos os locais. O título dele é **Polígonos — todos os locais**. Ele mostra os limites de todos os locais de uma lista.
- O mapa de um local. O título dele é **Mapa do local — <nome>**. Ele mostra o limite de um local e as camadas de análise desse local.

O mapa de todos os locais não mostra camadas de análise. Ele não tem filtros de tempo, nem comparação por deslize, nem o controle **Limpar dados de mapa**.

### Abrir o mapa de todos os locais

1. Abra uma lista.
2. Pressione **Ver todos os locais** na barra de ferramentas acima da tabela.

O mapa mostra o limite de cada local. Acima do mapa, o aplicativo mostra o nome e o status de cada local.

Para encontrar o nome de um local, pressione o limite dele no mapa. Uma caixa **Local** mostra o nome. Se houver mais de um local nesse ponto, a caixa mostra a posição, por exemplo "1 de 3". Pressione **Mostrar o próximo local neste ponto** para ver o próximo nome. Pressione **Dispensar nome do local** para fechar a caixa.

A caixa **Local** tem dois botões. Pressione **Aproximar do local** para abrir o mapa desse local. Pressione **Detalhes do local** para abrir o painel **Detalhes do local** desse local.

Quando você abre o mapa de um local com **Aproximar do local**, uma linha acima desse mapa tem dois botões. Pressione **Todos os locais** para voltar ao mapa de todos os locais. O mapa mostra a mesma vista e destaca o local. Pressione **Detalhes do local** para abrir o painel **Detalhes do local**.

### Abrir o mapa de um local

1. Abra uma lista.
2. Encontre a linha do local na tabela.
3. Pressione **MAPA** nessa linha.

O título mostra o nome do local. Se a lista tiver um número de ordem para a linha, o título também o mostra, por exemplo "· Ordem 4".

Você não pode abrir um mapa para a linha de todos os locais.

### Fechar um mapa

Pressione **×** no canto superior direito do mapa.

## Controles do mapa

Os controles do mapa estão na borda do mapa. Eles têm estes botões:

- **+** (**Aproximar**)
- **−** (**Afastar**)
- **⤢** (**Enquadrar local(is)**). Este botão move o mapa para que todos os limites caibam na vista.

## Chips e painéis

Pequenos botões no mapa abrem painéis. Este guia chama esses botões de "chips". Quando você pressiona um chip, o painel dele abre. Se o mapa for estreito, os chips mostram somente um ícone.

| Chip | Canto | Conteúdo do painel |
|---|---|---|
| **Camadas** | Superior esquerdo | As linhas das camadas e a legenda |
| **Períodos de data** | Superior esquerdo | Os filtros de tempo (somente no mapa de um local) |
| **Versões dos conjuntos de dados** | Superior esquerdo | As versões dos dados das camadas (somente no mapa de um local) |
| **Limpar dados de mapa** | Superior esquerdo | Os controles que removem os dados de mapa guardados (somente no mapa de um local) |
| **Mapa base e comparação** | Superior direito | Os mapas base, a data das imagens e **Comparar A / B** |
| **Estilo** | Inferior direito | As cores e as linhas |
| **Configuração** | Inferior direito | Os modelos da legenda do mapa |

No mapa de um local, o canto inferior esquerdo tem mais três chips: **Camadas de análise**, **Detalhe da célula** e o chip de zoom (**Zoom ao vivo <z>**).

No mapa de todos os locais, o chip **Mapa base e comparação** aparece somente se você puder selecionar mais de um mapa base, ou se o mapa base tiver datas.

## Camadas de análise

O chip **Camadas de análise** mostra ou oculta todas as camadas de análise ao mesmo tempo.

1. Pressione **Camadas de análise** para ocultar as camadas de análise.
2. Pressione **Camadas de análise** novamente para mostrá-las.

**NOTA:** Olhe o chip cada vez que você abrir um mapa. As camadas de análise ficam ativadas cada vez que você abre um mapa ou vai para outro local.

## Camadas e a legenda do mapa

O painel **Camadas** é a legenda do mapa. Ele tem uma linha para cada camada. Cada linha tem uma caixa de seleção, uma amostra de cor e o nome da camada.

O mapa de um local tem estas camadas:

- **Janela de pixels JRC**
- **Janela de pixels SBTN**
- **Janela de pixels de alertas**
- **Janela de pixels TCL**
- **Limites das parcelas**
- **Halo de seleção**

O mapa de um local aberto na guia **FATOR DE EMISSÕES** tem somente **Janela de pixels de retrospectiva do FE**, **Limites das parcelas** e **Halo de seleção**. Consulte [A guia FATOR DE EMISSÕES e seu mapa](#a-guia-fator-de-emissões-e-seu-mapa).

O mapa de todos os locais tem somente **Limites das parcelas** e **Halo de seleção**.

### Grupos de mapas

O aplicativo guarda as configurações do mapa em dois grupos:

- **Pós-2020 e alertas**: os mapas da guia **AVALIAÇÃO DE RISCO PÓS-2020** e da guia **ALERTAS RECENTES DE PERTURBAÇÃO**, e o mapa de todos os locais.
- **FE**: os mapas da guia **FATOR DE EMISSÕES**.

Cada grupo guarda as suas próprias camadas visíveis, as suas próprias intensidades e o seu próprio mapa base. Uma alteração em um grupo não altera o outro grupo.

### Mostrar ou ocultar uma camada

1. Pressione **Camadas**.
2. Marque a caixa de seleção da camada para mostrá-la.
3. Desmarque a caixa de seleção da camada para ocultá-la.

Se o aplicativo não puder mostrar uma camada, você não pode marcar a caixa de seleção dela. Uma nota substitui o nome da camada, por exemplo **[Nenhum dado de TCL capturado]**.

### Alterar a intensidade de uma camada

Cada camada de janela de pixels tem um controle de intensidade de 0 a 100 %.

1. Pressione **Camadas**.
2. Mova o controle deslizante na linha da camada. Você também pode digitar um número de 0 a 100 na caixa.

### Outros controles na legenda do mapa

- **Mostrar limites das células** mostra uma linha ao redor de cada célula.
- **Mostrar densidade** mostra um quadrado em cada célula quando você afasta o zoom. O tamanho do quadrado mostra a parte dos pixels que têm perda ou alertas.

### A legenda

A **Legenda** no painel **Camadas** informa o que as marcas no mapa significam:

- **Cinza: ainda não totalmente calculado**
- **Linha tracejada: limite da área mapeada**
- **Sem cor no interior: neutro, todos os pixels calculados, nenhum positivo para esta seleção.**
- **Tamanho do quadrado: fração de pixels com perda/alertas (vistas com zoom afastado)**. Esta linha aparece somente quando as células são maiores que os pixels de origem.

Para a camada de alertas, a legenda do mapa mostra **Alertas: confiança máxima** e **Alertas: confiança alta** na vista nativa. Em uma vista com células maiores, ela mostra **Alertas (alta + máxima)**.

## Estilo

O painel **Estilo** permite alterar as cores e as linhas das camadas.

- Selecione uma cor para cada camada. Uma paleta e **Cores rápidas** estão disponíveis. Pressione **Editar cores rápidas** para alterar as cores rápidas.
- Altere a **Espessura** da **Linha de limite**. A **Opacidade** dela é sempre 100 %.
- Altere a cor, a **Espessura** e a **Opacidade** do **Halo de seleção**.

Se uma cor estiver próxima da cor de uma camada de dados, o painel mostra um aviso. Pode ser difícil ver a diferença entre duas camadas que têm cores próximas.

A **Legenda de matiz e confiança de alertas** mostra as cores dos dois níveis de confiança dos alertas.

## Configurações salvas

Uma configuração guarda os ajustes dos seus mapas em um arquivo. O nome do arquivo termina em ".mpky". Uma configuração guarda estes itens:

- As camadas visíveis, a intensidade delas e **Mostrar limites das células**.

- As cores, as espessuras e a opacidade das linhas.

- O mapa base que o mapa mostra, a data das imagens e o zoom.

- Os anos de perda e as datas dos alertas.

Cada configuração guarda os ajustes dos dois grupos de mapas, **Pós-2020 e alertas** e **FE**. Para cada grupo, ela guarda as camadas visíveis, a intensidade delas e o mapa base. Consulte [Grupos de mapas](#grupos-de-mapas).

### Onde o aplicativo guarda as configurações

O aplicativo guarda cada configuração como um arquivo em uma pasta no computador que executa o aplicativo. A lista **Configurações salvas** mostra os arquivos dessa pasta. A lista é a mesma para cada pessoa que usa o aplicativo, em cada navegador e em cada dispositivo.

O painel mostra a pasta depois de "Pasta:". Pressione **Copiar** para copiar o caminho da pasta.

Para usar uma pasta diferente, defina `ui.map_configurations_dir` no arquivo de configuração e depois inicie o aplicativo novamente. Em uma instalação com Docker, a pasta padrão fica no volume `/data`.

### Salvar uma configuração

1. Pressione **Configuração**.
2. Pressione **Salvar como nova…**.
3. Digite um nome em **Nome da nova configuração**, ou mantenha o nome que o aplicativo fornece.
4. Pressione **Salvar**.

O aplicativo grava o arquivo na pasta imediatamente. O navegador não baixa um arquivo. Se existir uma configuração com o mesmo nome, o aplicativo pergunta a você. Pressione **Substituir** ou **Cancelar**.

### Usar uma configuração

1. Pressione **Configuração**.
2. Em **Configurações salvas**, selecione a configuração.
3. Pressione **Usar**.

O aplicativo aplica os ajustes de cada grupo aos mapas desse grupo. O painel então mostra o nome e os grupos, por exemplo "Em uso mapkey_0001.mpky: Pós-2020 e alertas, FE". A lista mostra "em uso" ao lado dessa configuração.

Um arquivo de uma versão anterior pode ter ajustes para apenas um grupo de mapas. Se ele não tiver ajustes para o grupo deste mapa, o painel mostra "<name> não tem configurações para este mapa. Abrange: <groups>".

### Salvar alterações em uma configuração

Depois que você usa uma configuração, o chip **Configuração** mostra o nome dele. Se você então alterar as camadas, a intensidade, o mapa base, as cores ou as linhas, o chip mostra "<nome> - alterações não salvas". O aplicativo não compara o zoom, a data das imagens e os filtros de tempo.

Para guardar as alterações na mesma configuração, pressione **Configuração** e depois pressione **Salvar alterações em <nome>**.

### Renomear ou excluir uma configuração

1. Pressione **Configuração**.
2. Em **Configurações salvas**, selecione a configuração.
3. Pressione **Renomear** ou **Excluir**.
4. Para **Renomear**, digite o novo nome e depois pressione **Renomear**. Para **Excluir**, leia a mensagem "Excluir este arquivo? <path>" e depois pressione **Excluir**.

**Excluir** remove o arquivo da pasta. O mapa mantém os ajustes atuais.

### Copiar uma configuração para o seu computador ou a partir dele

- Para obter uma cópia de uma configuração como arquivo, selecione-a na lista e depois pressione **Baixar uma cópia**. O navegador baixa o arquivo.

- Para adicionar um arquivo de configuração do seu computador, pressione **Adicionar deste computador…** e selecione o arquivo. O aplicativo copia o arquivo para a pasta e o usa. Se existir uma configuração com o mesmo nome e ajustes diferentes, o aplicativo pergunta a você antes de substituí-la.

Se o arquivo não for um arquivo de configuração correto, o mapa não muda. O painel mostra um erro, por exemplo "Este não é um arquivo de modelo da legenda do mapa."

### Configurações de uma versão anterior

Uma versão anterior guardava as configurações no navegador. Se o navegador tiver configurações desse tipo, o painel mostra "Configurações que uma versão anterior guardava neste navegador: <n>." Pressione **Movê-las para a pasta** para gravá-las na pasta.

## Mapas base

O mapa base é a imagem do mapa abaixo dos limites e das camadas. O painel **Mapa base e comparação** mostra somente os mapas base que você pode usar.

| Mapa base | Credencial necessária | Datas | Mapa |
|---|---|---|---|
| **OpenStreetMap** | Nenhuma | Não | Os dois mapas |
| **Satélite** | Uma chave do seu provedor de blocos, fora da página **Configurações**. Consulte [O mapa base Satélite](#o-mapa-base-satélite). | Não | Os dois mapas |
| **Google Maps** | Google Maps | Não | Os dois mapas |
| **Google Satellite** | Google Maps | Não | Os dois mapas |
| **Planet** | Planet | Mês | Somente o mapa de um local |
| **Sentinel-2 (Copernicus Data Space)** | Copernicus (CDSE) | Dia | Os dois mapas |
| **Mapa claro** | Sua própria chave gratuita da CARTO, fora da página **Configurações**. Consulte [O mapa base Mapa claro](#o-mapa-base-mapa-claro). | Não | Os dois mapas |

Adicione as credenciais do Google Maps, do Planet e do Copernicus (CDSE) em **Configurações > Credenciais**. Consulte [Configurações](06-settings.md).

### O mapa base Sentinel-2

Na imagem Docker, **Sentinel-2 (Copernicus Data Space)** fica ativado quando o contêiner inicia pela primeira vez. O contêiner cria `/data/config.yaml` a partir de `config.example.yaml`, e esse arquivo ativa o provedor Copernicus. Você somente adiciona o **ID da instância** no cartão **Copernicus (CDSE)** em **Configurações > Credenciais**. Depois, o mapa base aparece no painel **Mapa base e comparação**.

**NOTA:** Uma instalação de uma imagem anterior mantém o seu `/data/config.yaml` antigo, porque o contêiner nunca altera um arquivo de configuração que existe. Nesse arquivo, o provedor Copernicus está desativado (`cdse_enabled: false`) e o modelo de blocos está vazio. O mapa base não aparece até que você altere o arquivo. Copie as linhas `cdse_` abaixo de `maps:` de `/app/config.example.yaml` no contêiner. Consulte [O arquivo de configuração](06-settings.md#o-arquivo-de-configuração).

### O mapa base Satélite

Nenhuma parte da página **Configurações** pode definir a chave do mapa base **Satélite**. O aplicativo mostra este mapa base somente se você fizer estas etapas:

1. Coloque a chave na variável de ambiente `SATELLITE_TILES_API_KEY`. Você também pode colocá-la em um segredo do Docker com o mesmo nome ou, quando o aplicativo é executado em um computador com Windows (diretamente ou no WSL), fora do Docker, no Gerenciador de Credenciais do Windows. Na imagem Docker, use a variável de ambiente ou o segredo do Docker.
2. No arquivo de configuração, defina `maps.satellite_tiles_url_template`. O valor deve conter `__APIKEY__` no lugar da chave.
3. No arquivo de configuração, defina `maps.satellite_tiles_attribution`.
4. Reinicie o aplicativo.

**NOTA:** O aplicativo não usa uma chave que você escreve em `maps.satellite_tiles_api_key`.

### O mapa base Mapa claro

O mapa base **Mapa claro** é um mapa cinza-claro (CARTO Positron) em que as camadas coloridas ficam fáceis de ver. O aplicativo não inclui nenhuma chave e só mostra este mapa base depois que você adiciona a sua própria chave. Até lá, o OpenStreetMap continua como mapa padrão. Quando a chave estiver definida, **Mapa claro** é o mapa base padrão do grupo de mapas **FE**. O grupo de mapas **Pós-2020 e alertas** mantém o OpenStreetMap como padrão. Consulte [Grupos de mapas](#grupos-de-mapas). Para usá-lo:

1. Obtenha uma chave gratuita da CARTO basemaps em <https://carto.com/basemaps/apikey/>.
2. Coloque a chave na variável de ambiente `LIGHT_TILES_API_KEY`. Você também pode colocá-la em um segredo do Docker com o mesmo nome, no Gerenciador de Credenciais do Windows (somente quando o aplicativo é executado em um computador com Windows (diretamente ou no WSL), fora do Docker) ou no armazenamento criptografado de segredos (como em **Satélite**). Na imagem Docker, use a variável de ambiente ou o segredo do Docker. Nenhuma parte da página **Configurações** define esta chave.
3. No arquivo de configuração, defina `maps.light_tiles_url_template` como `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png?key=__APIKEY__`. Mantenha `__APIKEY__` onde a chave vai.
4. No arquivo de configuração, defina `maps.light_tiles_attribution` como `© OpenStreetMap contributors, © CARTO`. O mapa deve sempre mostrar este crédito (<https://carto.com/attribution/>).
5. Reinicie o aplicativo.

**Uso gratuito.** Termos lidos em 2026-11-12 em <https://carto.com/legal/basemap-terms> (última atualização: 2026-09-29): a CARTO oferece o mapa base sem custo a quem usa uma chave emitida pela CARTO, até 5.000.000 de solicitações de tiles por mês civil para uso não comercial e 1.000.000 por mês civil para uso comercial. Acima desses limites, é necessário um plano pago do CARTO Basemaps. Leia os termos atuais antes de implantar, porque a CARTO pode alterá-los.

### Selecionar um mapa base

1. Pressione **Mapa base e comparação**.
2. Pressione o nome do mapa base.

O aplicativo guarda a sua seleção para o próximo mapa do mesmo grupo de mapas. Se você não selecionou um mapa base para um grupo de mapas, o aplicativo usa o mapa base padrão desse grupo. Se o seu mapa base não estiver disponível, o mapa mostra **OpenStreetMap**. Para o grupo de mapas **FE**, o mapa base padrão é **OpenStreetMap**.

Se os blocos do mapa base não carregarem, o mapa mostra uma destas mensagens:

- Para um mapa base sem datas: "Os blocos do mapa base não estão disponíveis — verifique a chave do provedor."

- Para um mapa base com datas: "Os blocos do mapa base não estão disponíveis — verifique a chave do provedor ou o período selecionado."

### Selecionar a data das imagens

Um mapa base com datas não mostra imagem até ter uma data.

Para **Planet**, o mapa mostra "Selecione um ano e um mês para carregar as imagens." Faça estas etapas:

1. Pressione **Escolher data** na mensagem. Você também pode pressionar **Mapa base e comparação**.
2. Mova o controle deslizante **Imagens em**. Você também pode digitar o mês na caixa como AAAA.MM, por exemplo 2024.03.

Para **Sentinel-2 (Copernicus Data Space)**, a data é hoje quando você abre o mapa. Para alterá-la, digite uma data em **Imagens em**. O mapa mostra as imagens mais recentes nessa data ou antes dela.

## Comparação por deslize

A comparação por deslize mostra duas datas de imagens em um mapa. O momento A fica à esquerda. O momento B fica à direita. Você pode usar a comparação por deslize somente no mapa de um local, com um mapa base que tenha datas.

1. Pressione **Mapa base e comparação**.
2. Pressione **Comparar A / B**.
3. Selecione a data para **Momento A**.
4. Selecione a data para **Momento B**.
5. Pressione **Aplicar**.

Até você pressionar **Aplicar**, o mapa não muda, e o painel mostra "Defina o Momento A e o Momento B e clique em Aplicar." Quando você pressiona **Aplicar**, uma linha vertical divide o mapa. Para alterar as datas, selecione as novas datas e pressione **Aplicar** novamente. Uma alça na linha mostra as duas datas, por exemplo "◀ 2024.03 │ 2025.03 ▶". O chip **Mapa base e comparação** também mostra as duas datas.

Para mover a linha, faça uma destas etapas:

- Mova a alça com o ponteiro.

- Pressione a alça e depois pressione as teclas de seta. A linha se move 5 % cada vez que você pressiona uma tecla de seta.

- Pressione **Home** ou **End** para mover a linha para a borda esquerda ou para a borda direita.

Para parar a comparação por deslize, pressione **Comparar A / B** novamente.

Se o mapa base não tiver datas, **Comparar A / B** não está disponível. O painel mostra "A comparação não está disponível: este mapa base não tem datas para escolher."

## Filtros de tempo no mapa

O chip **Períodos de data** abre os **Filtros de tempo**. Estes filtros alteram somente o mapa. Eles não alteram a tabela.

Quando você abre o mapa, ele usa os anos de perda e as datas dos alertas da aba.

Se a área for grande demais para a análise local, o painel mostra "Este painel ainda não está preenchido."

### Selecionar os anos de perda

1. Pressione **Períodos de data**.
2. Selecione o primeiro ano na caixa da esquerda.
3. Selecione o último ano na caixa da direita.

Para selecionar todos os anos, pressione **Intervalo completo**.

Para selecionar anos que não estão em um intervalo contínuo, faça estas etapas:

1. Pressione **Escolher anos específicos…**.
2. Marque a caixa de seleção de cada ano que você quer.
3. Pressione **Concluído**.

Se os anos não forem contínuos, o painel mostra "Mostrando exatamente os anos selecionados — este não é um intervalo contínuo. Edite na visualização de lista." Para voltar os anos a um intervalo contínuo, pressione **Editar como intervalo**.

### Selecionar as datas dos alertas

O controle das datas dos alertas mostra **Datas dos alertas:** e o intervalo, ou **Datas dos alertas: qualquer**.

1. Pressione **Períodos de data**.
2. Pressione o controle das datas dos alertas.
3. Faça uma destas etapas:
   - Pressione **Pós-TCL** ou **Acumulado no ano**.
   - Digite uma data em **Data de início:** e em **Data de término:**, depois pressione **Aplicar intervalo**.

**Pós-TCL** seleciona todas as datas de alertas que os dados têm. **Acumulado no ano** seleciona as datas de 1 de janeiro deste ano até a última data de alerta.

### Reduzir os filtros de tempo

Pressione a seta ao lado de **Filtros de tempo** para reduzir o painel. Um resumo curto mostra os anos de perda e as datas dos alertas, por exemplo "Anos de perda 2021–2023" e "Alertas: qualquer data".

## A aba de alertas

A aba **ALERTAS RECENTES DE PERTURBAÇÃO** mostra os alertas de cada local da lista. A barra de ferramentas tem o controle da janela de alertas, **⬇ Baixar CSV** e **Ver todos os locais**. Para o arquivo CSV, consulte [Exportações](05-exports.md).

### Alterar a janela de alertas

O controle da janela de alertas mostra **Alertas**, a data de início e a data de término. Se você definir as suas próprias datas, ele também mostra **(personalizado)**.

1. Pressione o controle da janela de alertas.
2. Faça uma destas etapas:
   - Pressione **Pós-TCL** ou **Acumulado no ano**.
   - Digite uma data em **Data de início:** e em **Data de término:**, depois pressione **Aplicar intervalo**.
3. Pressione **×** para fechar o controle.

Você não pode selecionar datas antes da primeira data de alerta nem depois da última data de alerta. O controle mostra o intervalo no texto "Os alertas são contados de <data> a <data>, a última data dos dados de alertas. As duas datas estão incluídas." Se essa data não pôde ser confirmada, a linha informa isso. Quando você define sua própria data de término, a linha indica essa data. Se a lista não registra a origem da data de término, a linha não aparece.

Para voltar ao intervalo padrão, pressione **Redefinir para automático**.

Se ainda não houver dados para este ano, **Acumulado no ano** não está disponível.

A janela de alertas altera a tabela e o arquivo CSV. Quando você abre o mapa de um local a partir desta aba, o mapa usa as mesmas datas de alertas.

## A guia FATOR DE EMISSÕES e seu mapa

A guia **FATOR DE EMISSÕES** mostra os fatores de emissão para cada local. Para as colunas, consulte [03-analysis-and-results.md](03-analysis-and-results.md). A guia tem o botão **Ver todos os locais**. Ela também tem um botão **MAPA** na linha de cada local, mas apenas quando o aplicativo tem o conjunto de dados **Perda de cobertura arbórea para a contabilização de emissões (2001-2025)**. Consulte [06-settings.md](06-settings.md).

Quando você pressiona **MAPA** em uma linha desta guia, o mapa do local abre com a camada **Janela de pixels de retrospectiva do FE**. Este mapa não tem as camadas **Janela de pixels JRC**, **Janela de pixels SBTN**, **Janela de pixels TCL** e **Janela de pixels de alertas**. Para ver estas camadas, abra o mapa na guia **AVALIAÇÃO DE RISCO PÓS-2020** ou na guia **ALERTAS RECENTES DE PERTURBAÇÃO**.

A camada mostra os pixels de perda de cobertura arbórea que o fator de emissão pode contar. Ela mostra mais pixels do que aqueles que têm emissões maiores que zero. As informações sobre uma célula e a linha "Dados:" nomeiam a camada "TCL para emissões". Consulte "Informações sobre uma célula" abaixo.

O painel **Filtros de tempo** tem o controle **Anos de retrospectiva de emissões** para esta camada. No começo, ele mostra os 20 anos que o fator usa para o **Ano de referência** da guia. O painel recolhido mostra, por exemplo, "Retrospectiva de emissões 2006–2025". Você altera os anos da mesma forma que os anos de perda. Consulte "Selecionar os anos de perda" acima.

**NOTA:** O controle **Anos de retrospectiva de emissões** altera apenas o mapa. Ele não altera os fatores de emissão na tabela.

A legenda do mapa tem a mesma **Legenda** que os outros mapas. A camada **Janela de pixels de retrospectiva do FE** tem sua própria caixa de seleção e seu próprio controle de intensidade no painel **Camadas**.

## Detalhe da célula e resolução do mapa

O mapa de um local mostra os dados em células. Uma célula nativa é um pixel de origem. Na vista nativa, o mapa mostra a mensagem "Pixels de 10 m: os alertas mais escuros têm confiança máxima, os mais claros têm confiança alta."

O chip **Detalhe da célula** define o tamanho das células:

- **Resolução máxima** pede as menores células que o mapa pode mostrar.

- **Resolução automática** permite que o aplicativo selecione o tamanho das células para o zoom.

O chip mostra o modo e a razão entre o tamanho da célula e o pixel de origem. Por exemplo, **Detalhe da célula · Resolução máxima, 1x** mostra células nativas. **Detalhe da célula · Resolução automática, 4x** mostra células que têm 4 vezes o tamanho do pixel de origem.

Cada vez que você abre o mapa de um local, o modo é Max (resolução máxima).

### Alterar o detalhe da célula

Pressione **Detalhe da célula**. O modo muda de Max para Auto, ou de Auto para Max.

### Quando Max não é possível

Às vezes o mapa não consegue mostrar células nativas. Então o chip mostra Auto e uma marca de aviso. Pressione a marca de aviso ou coloque o ponteiro sobre ela para ler a causa:

- "As células nativas são menores que um pixel de tela neste zoom. Aproxime o zoom para a resolução máxima."

- "As células nativas não podem ser desenhadas para uma vista tão grande. Aproxime o zoom para a resolução máxima."

### Vistas com células maiores

Quando as células são maiores que os pixels de origem, cada célula é um resumo de muitos pixels. Uma célula com cor mostra que há perda ou alertas nessa célula. O tamanho do quadrado na célula mostra a parte dos pixels com perda ou alertas.

No mapa da guia **FATOR DE EMISSÕES**, o quadrado de uma célula também mostra os anos da perda. O tamanho do quadrado mostra a parte da célula com perda. O quadrado tem anéis em grupos de cinco anos. A perda mais antiga fica na parte externa e a perda mais recente fica no centro. A área de cada anel mostra a parte dele na perda.

Quando você afasta o zoom a partir da vista nativa, o mapa mostra "Zoom afastado: os alertas mostram densidade pelo tamanho do quadrado. Aproxime o zoom até pixels de 10 m para ver a confiança." A mensagem fecha depois de 8 segundos.

Se o servidor aumentar as células para ficar dentro dos limites dele, o mapa mostra "Reduzida para caber no orçamento — <n>x origem".

Se você afastar demais o zoom, o mapa mostra "Aproxime o zoom para ver os dados do mapa. Neste zoom, as células seriam menores que 2 pixels de tela."

### O chip de zoom

O chip de zoom mostra o nível de zoom, por exemplo **Zoom ao vivo 14**. Pressione-o para ver a escala:

- A distância no terreno de um pixel de tela, por exemplo "~9 m por pixel na tela".

- O tamanho no terreno de uma célula, por exemplo "células de ~10 m".

- A razão entre a célula e o pixel de origem, por exemplo "as células são 1x origem".

**NOTA:** Estes tamanhos são valores aproximados no equador. O tamanho leste-oeste no terreno muda com a latitude.

## Dados de uma célula

Coloque o ponteiro sobre uma célula para ver os dados dela. Você também pode mover o foco para o mapa. O mapa então informa os dados da célula no centro do mapa.

Os dados da célula mostram:

- A posição da célula, por exemplo "Célula 12 / 40".

- Uma linha para cada camada, por exemplo "TCL: perda" ou "Alertas: confiança máxima".

- Em uma vista com células maiores, a densidade: baixa, média ou alta.

- No mapa da guia **FATOR DE EMISSÕES**, em uma vista com células maiores, uma linha para cada grupo de cinco anos com perda, por exemplo "2016–2020: cerca de 1,16 ha (38 % da célula)". A área é um valor aproximado.

Outros estados de célula são "Neutro: todos os pixels calculados, nenhum positivo para esta seleção." e "Não mapeado: nada foi calculado aqui."

## Versões dos conjuntos de dados

O painel **Versões dos conjuntos de dados** mostra a versão dos dados de cada camada, por exemplo "TCL: <data>".

Se a lista não registrou as versões dos dados, o chip mostra **Dados mais recentes**. O painel informa que o mapa mostra os dados mais recentes disponíveis. Para registrar as versões, execute a lista novamente.

## Limpar os dados do mapa

O mapa de um local guarda os dados de mapa calculados no seu computador. Você pode remover estes dados. O mapa calcula os dados novamente na próxima vez que você o abrir.

**NOTA:** As duas ações de limpeza não removem o local, o limite dele nem os valores da tabela.

### Limpar os dados de um local

1. Pressione **Limpar dados de mapa**.
2. Pressione **Limpar**.

Esta ação remove os dados de mapa guardados do local. Ela mantém as células que outras listas também usam. O painel informa a quantidade de dados que ela removeu.

### Fazer a limpeza total dos dados de um local

**AVISO:** Leia os nomes das listas na caixa de diálogo. Uma limpeza total também remove os dados de mapa que outras listas usam, e os mapas delas devem calcular novamente.

1. Pressione **Limpar dados de mapa**.
2. Pressione **Limpeza total…**.
3. Leia a caixa de diálogo. Se outras listas usarem estes dados, a caixa de diálogo informa os nomes delas.
4. Pressione **Limpeza total** para continuar, ou pressione **Cancelar** para parar.

Para limpar os dados de mapa de muitas listas, use **Configurações**. Consulte [Configurações](06-settings.md).
