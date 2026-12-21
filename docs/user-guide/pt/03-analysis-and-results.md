# Análise e resultados

Esta página explica como analisar uma lista e como ler os resultados da análise.

## Quando o aplicativo analisa uma lista

O aplicativo analisa uma lista em dois casos:

- Quando você pressiona **Enviar e analisar** na página **Criar uma nova lista**.
- Quando você pressiona **Executar novamente com dados atuais** para uma lista que você tem.

O aplicativo analisa cada local da lista, um de cada vez. Os resultados de um local aparecem somente quando a análise desse local está concluída. Consulte [A regra para resultados incompletos](#a-regra-para-resultados-incompletos).

## Acompanhar a análise de um envio

Depois que você pressiona **Enviar e analisar**, a página **Analisando envio…** aparece. Esta página mostra uma barra de progresso. Se o trabalho aguardar o servidor, a página também mostra "Aguardando na fila…".

Quando o aplicativo sabe o número de locais do arquivo, a página mostra uma contagem. Um exemplo é "57 / 278 parcelas analisadas". Esta contagem informa que o aplicativo analisou 57 dos 278 locais.

Você pode ir para outra página enquanto a análise continua. A página **Listas de locais** então mostra uma mensagem, por exemplo "Envio em andamento — 57 / 278 parcelas analisadas." Para voltar à página de progresso, pressione **Retomar**.

Se a lista tem fatores de emissões, a página mostra uma linha de progresso para cada análise. A primeira linha é **AVALIAÇÃO DE RISCO PÓS-2020 + ALERTAS RECENTES DE PERTURBAÇÃO**. A segunda linha é **FATOR DE EMISSÕES**. Cada linha tem uma contagem, por exemplo "57 / 278 parcelas analisadas". Quando todas as linhas estão completas, a página mostra "Salvando resultados…".

Se você pressiona **Parar e confirmar** durante a análise de emissões, a lista mantém os resultados de pós-2020 e de alertas para cada localização que o aplicativo analisou. A lista marca os fatores de emissões como não completos para as localizações que a análise não alcançou.

### Parar a análise de um envio

A página **Analisando envio…** tem dois botões que param a análise. Você pode pressioná-los somente enquanto a análise continua.

**AVISO:** Não pressione **Cancelar** se você quiser manter os resultados. **Cancelar** exclui o envio e todos os resultados dele.

- Pressione **Cancelar** para parar a análise e descartar o envio. A página então mostra "Envio cancelado."
- Pressione **Parar e confirmar** para parar a análise e manter os locais que o aplicativo analisou. A página então mostra "Interrompendo o envio e confirmando os locais analisados…".

**CUIDADO:** Não use uma lista de **Parar e confirmar** como um resultado completo. A lista não contém os locais que o aplicativo não analisou.

Depois de **Parar e confirmar**, a página **Lista criada** mostra uma nota, por exemplo "o carregamento da lista ficou incompleto em 57 de 278 locais". O aplicativo marca esta lista como incompleta. Consulte [A regra para resultados incompletos](#a-regra-para-resultados-incompletos).

### Revisar e confirmar a lista

Quando a análise de todos os locais está concluída, a página **Revisar registros analisados** aparece. A página **Listas de locais** então mostra "Um envio está aguardando sua revisão." e um botão **Revisar**.

A página **Revisar registros analisados** mostra três números:

- **Locais**: o número de locais do arquivo.

- **Analisado com sucesso**: o número de locais que o aplicativo analisou sem erro.

- **Erros**: o número de locais que têm um erro.

Uma tabela abaixo dos números mostra cada local. As colunas são **Ordem de carregamento**, **Nome**, **Fase**, **Situação** e **Explicação**. **Fase** informa se o erro ocorreu quando o aplicativo leu o arquivo (**Leitura**) ou durante a análise (**Análise**). **Situação** é **Concluído** ou **Erro**. **Explicação** informa a causa de um erro.

Para manter a lista, faça estas etapas:

1. Leia a tabela e verifique se os resultados estão corretos.
2. Pressione **Confirmar lista**.
3. Quando a página **Lista criada** aparecer, pressione **Ver lista**.

Se você não quiser a lista, pressione **Descartar**.

**NOTA:** Não espere muito tempo antes de pressionar **Confirmar lista**. O aplicativo mantém um envio que você não confirma somente por um tempo limitado. Depois desse tempo, o aplicativo mostra "Envio expirado".

## Executar uma lista novamente

Use **Executar novamente com dados atuais** para analisar uma lista novamente com as versões dos conjuntos de dados que o aplicativo usa agora. Este botão está na página de resultados da lista. Ele também está no menu **Ações** da lista na página **Listas de locais**.

Se um conjunto de dados mudou depois da última execução de uma lista, a coluna **Último processamento** da página **Listas de locais** mostra **Dados mais recentes disponíveis**.

Para o interruptor que escolhe os dados de uma execução, consulte "Atualizar uma lista" em [Listas de locais](02-lists.md). Ler a lista do WRI tem um pequeno custo, mostrado antes de você pressionar **Executar novamente**.

Para executar uma lista novamente, faça estas etapas:

1. Pressione **Executar novamente com dados atuais**.
2. Leia a caixa de diálogo. Ela lê as Configurações globais. A linha de status indica qual configuração a caixa de diálogo usa. Quando o interruptor está desativado, ela mostra um destes textos:

   - "Desativado. Esta execução lê as Configurações globais (nenhuma configuração em uso)."
   - "Desativado. Esta execução usa as Configurações globais: (nome), carregadas em (data)."
   - "Desativado. Esta execução usa as Configurações globais: (nome), edições até (asOf), carregadas em (data)."
   - "Desativado. Esta execução usa as Configurações globais: (nome), carregadas em (data), alteradas manualmente depois."

3. Leia os conjuntos de dados que mudaram depois da última análise. A caixa de diálogo mostra "Mudou desde a execução de (nome da lista):" e uma linha para cada conjunto de dados que mudou. Se nenhum conjunto de dados mudou, ela mostra "Nenhum conjunto de dados mudou desde a execução de (nome da lista).".

   **AVISO:** Leia a estimativa de custo antes de continuar. Uma execução que lê dados do WRI online gera uma cobrança na sua conta da AWS.

4. Escolha os dados para esta execução. O interruptor e sua linha de status são descritos em "Atualizar uma lista" em [Listas de locais](02-lists.md).
5. Se a caixa de diálogo mostrar "Lido do WRI online, cobrado na sua conta da AWS:", leia a estimativa de custo abaixo dessa linha. Depois, marque **Entendo que esta execução é cobrada na minha conta da AWS.**
6. Abaixo da pergunta "Como a nova execução deve ser aplicada?", selecione **Atualizar esta lista** ou **Criar uma nova cópia**:

   - **Atualizar esta lista**: a nova execução substitui os resultados desta lista. O nome, as notas e as datas da lista continuam.

   - **Criar uma nova cópia**: o aplicativo cria uma nova lista com os mesmos locais. A lista antiga não muda, portanto você pode comparar as duas listas.

7. Se você selecionou **Criar uma nova cópia** e a caixa de diálogo perguntar "Manter as etiquetas de visualização", marque ou desmarque **Sim**. Para as etiquetas de visualização, consulte [Mapas](04-maps.md).
8. Pressione **Executar novamente**.

Se você não quiser executar a lista novamente, pressione **Cancelar** na caixa de diálogo.

### Acompanhar uma nova execução

Se você selecionou **Atualizar esta lista**, a página de resultados mostra os resultados da execução anterior enquanto a nova execução continua. A página mostra duas linhas, por exemplo:

- "Mostrando a execução anterior, processada em 10/1/2026."

- "Atualizando esta lista: 57 de 278 locais analisados."

Durante este tempo, o botão **Executar novamente com dados atuais** não está na página. A página **Listas de locais** mostra **Atualizando** para esta lista. Se a atualização falhar, a página mostra "Esta atualização não terminou:" e a causa. O aplicativo mantém os resultados anteriores.

Se você selecionou **Criar uma nova cópia**, o aplicativo abre a nova lista. A página mostra uma linha, por exemplo "Executando com dados atuais: 57 / 278 locais analisados.". A nova lista fica incompleta até que a execução esteja concluída. Se a execução falhar, a página mostra "Esta execução não terminou:" e a causa.

**NOTA:** O aplicativo não tem um botão que para uma nova execução.

## A regra para resultados incompletos

O aplicativo não mostra um número para um local até que a análise desse local esteja concluída. O aplicativo não mostra um total para uma lista até que a análise de todos os locais dela esteja concluída. Esta regra impede um resultado que é somente uma parte do resultado completo.

O aplicativo também impede exportações até que a análise esteja concluída. Consulte [Exportações](05-exports.md).

A regra também se aplica aos fatores de emissão. Enquanto um local da lista não tiver a análise de emissão concluída, a guia **FATOR DE EMISSÕES** não mostra fator para nenhum local. A guia mostra este texto: "Calculando os fatores de emissões. Nenhum fator é exibido até que todas as localizações tenham terminado." A situação de cada local é **Processando…**. O botão **⬇ Baixar CSV** da guia não fica disponível até que todos os locais tenham terminado.

A etiqueta **Produtividade necessária** não é um estado da análise. Ela informa que o local não tem uma produtividade para o ano que você selecionou. Consulte "As colunas da guia FATOR DE EMISSÕES" abaixo.

### Os rótulos de estado

Se a análise de um local não estiver concluída, cada célula de resultado desse local mostra um rótulo de estado no lugar de um número. Os mesmos rótulos aparecem no painel **Detalhes do local**.

| Rótulo | Significado |
|---|---|
| **Ocioso** | O aplicativo não analisou este local. Por exemplo, **Parar e confirmar** parou a análise antes deste local. |
| **Solicitado** | O trabalho para este local está na fila. |
| **Processando…** | O aplicativo faz o trabalho para este local agora. |
| **Falhou** | A análise deste local teve um erro. O local não tem resultados. |
| **Desatualizado** | Os resultados de alertas deste local estão desatualizados. Este rótulo aparece somente para a análise de alertas. |
| **Indisponível** | O aplicativo não consegue ler o estado deste local. |

### As marcas de lista incompleta

Se a análise de uma lista não estiver concluída, o aplicativo mostra estas marcas:

- Na página de resultados, abaixo do nome da lista: uma nota. Um exemplo é "Incompleta — 57 de 278 locais analisados (20%)". A porcentagem fica em 99% ou menos até que a lista esteja concluída.

- Se o aplicativo não conseguir contar os locais analisados, a nota é "Incompleta — não foi possível confirmar quantos locais foram analisados".

- Na página **Listas de locais**: a marca **Incompleta** ao lado do nome da lista.

- Na linha **Todos os locais** da tabela de resultados: uma contagem no lugar dos totais, por exemplo "221 de 278 pendentes".

Quando a análise da lista está concluída e alguns locais têm um erro, os totais da linha **Todos os locais** não incluem esses locais. A linha mostra então um botão de informação (ⓘ) ao lado de cada total. Pressione-o para ler uma nota, por exemplo "Totais de 270 de 278 localizações: as localizações com erros (8) não estão incluídas." Se todos os locais tiverem um erro, a linha mostra "N de M sem dados" no lugar dos totais. Um exemplo é "278 de 278 sem dados". Estes locais não vão mudar, porque a análise deles parou com um erro.

A página de resultados mostra mais duas linhas somente depois que a análise da lista está concluída:

- Os dados que a execução leu do WRI online. A linha informa a quantidade em MB, o número de solicitações e o custo pelos preços de tabela da AWS.

- O tempo de processamento, por exemplo "Tempo de processamento 19 min 47 s (14:21-14:41)". Os horários estão no fuso horário do seu navegador.

## A página de resultados

A parte de cima da página de resultados mostra estes dados da lista:

- O nome da lista e o botão **Executar novamente com dados atuais**.

- O número de locais, por exemplo "278 locais".

- O produto básico, depois de "Produto básico:", se a lista tiver um.

- A data da última execução, depois de "Análise atualizada:".

- Uma linha que começa com "Dados:". Esta linha mostra o perfil dos conjuntos de dados e o intervalo de datas dos conjuntos de dados que a execução usou. Coloque o ponteiro sobre a linha para ver uma linha para cada conjunto de dados. Se a execução não registrou as datas dos conjuntos de dados, a linha mostra "Vigência dos dados: não registrada". A linha é uma destas:

| Linha de dados | Quando |
|---|---|
| "Dados: Mais recente (manifesto), lista do WRI lida em (data)" | Suas Configurações globais eram Mais recente (manifesto) e a execução leu a lista do WRI. |
| "Dados: Mais recente (manifesto) apenas para esta execução, lista do WRI lida em (data). Configurações globais: (nome)" | O interruptor estava ativado. |
| "Dados: lista do WRI salva em (data). Não foi possível ler a lista do WRI quando a execução começou, portanto esta execução não é Mais recente (manifesto)." | A execução usou a lista salva. |
| "Dados: Configuração Mais recente (manifesto), de uma lista salva da WRI (não lida quando a execução começou)" | Uma execução feita antes desta mudança. |
| "Dados: (nome da configuração)" | Qualquer outra Configuração global. |

O balão de informação do controle de datas dos alertas nomeia a edição dos alertas e sua data, por exemplo "Edição de alertas de (data)".

Para os perfis e as versões dos conjuntos de dados, consulte [Configurações](06-settings.md).

### As abas

A página de resultados tem uma aba para cada análise da lista:

- **AVALIAÇÃO DE RISCO PÓS-2020**: perda florestal depois de 2020 e os fatores da perda de cobertura arbórea.
- **ALERTAS RECENTES DE PERTURBAÇÃO**: alertas de perturbação recentes.
- **FATOR DE EMISSÕES**: os fatores de emissão para um ano de referência.

Uma aba aparece somente se a lista tiver essa análise.

### A barra de ferramentas

Cada aba tem uma barra de ferramentas acima da tabela. A barra de ferramentas tem estes controles:

- **HECTARES** e **% DO LOCAL**: estes botões definem a unidade das colunas de perda e de alertas. **HECTARES** mostra a área em hectares (ha), com duas casas decimais. **% DO LOCAL** mostra cada valor como uma porcentagem inteira de **Tamanho (ha)**.

- **Filtrar anos de perda:** (somente na aba **AVALIAÇÃO DE RISCO PÓS-2020**): este controle define os anos que as colunas **SBTN** e **JRC** incluem. **Todos** marca ou desmarca todos os anos. A tabela muda imediatamente. Você não precisa executar a lista novamente. Se você desmarcar todos os anos, as colunas de perda mostram "—".

- O intervalo de datas dos alertas (somente na aba **ALERTAS RECENTES DE PERTURBAÇÃO**): este controle define as datas que as colunas de alertas incluem. Ele tem as predefinições **Pós-TCL** e **Acumulado no ano**. A tabela muda sem uma nova execução. Para mais dados sobre o intervalo de datas, consulte [Mapas](04-maps.md).

- **Ano de referência** (somente na aba **FATOR DE EMISSÕES**): este controle define o ano dos fatores de emissão. A guia não tem botão **HECTARES** nem botão **% DO LOCAL**.

- **⬇ Baixar CSV**: consulte [Exportações](05-exports.md).

- Um botão que abre um mapa de todos os locais: consulte [Mapas](04-maps.md).

Alguns títulos de coluna têm um botão de informação. Pressione-o para ler o que a coluna mostra.

### Usar a tabela

- A primeira linha é **Todos os locais**. Quando a análise da lista está concluída, esta linha mostra o total de cada coluna.

- A tabela mostra 50 linhas em cada página. Pressione **Anterior** ou **Próximo** para ir para outra página. O texto entre os botões mostra o número da página, por exemplo "Página 1 de 6".

- Para ordenar a tabela, pressione o título de uma coluna. Pressione-o novamente para alterar a direção da ordenação. Pressione-o uma terceira vez para remover a ordenação.

- No início, o aplicativo ordena a tabela pela coluna **Visualização**.

- Um valor de perda ou de alerta maior que zero tem uma cor de destaque.

- Para abrir o painel **Detalhes do local**, pressione **DETALHES** na linha de um local.

- Para abrir o mapa de um local, pressione **MAPA** na linha de um local. Consulte [Mapas](04-maps.md).

## As colunas da aba AVALIAÇÃO DE RISCO PÓS-2020

A perda "pós-2020" é a perda de cobertura arbórea a partir de 1 de janeiro de 2021. Por padrão, os anos de perda são de 2021 a 2025.

| Coluna | O que ela mostra | Unidade | Conjuntos de dados |
|---|---|---|---|
| **Ordem** | A sequência em que o aplicativo carregou os locais, a partir de 1. Este número não é o ID do local. | Número | Nenhum |
| **Nome do local** | O nome do local. | Texto | Nenhum |
| **Tamanho (ha)** | A área medida do local. O aplicativo soma a área no terreno de cada pixel de 10 m do local. | ha | Área do pixel |
| **SBTN** | A área de perda de cobertura arbórea nos anos de perda selecionados, em terras que o mapa de terras naturais da SBTN mostra como floresta no fim de 2020. | ha ou % | Ano da perda de cobertura arbórea, Florestas naturais SBTN |
| **JRC** | A área de perda de cobertura arbórea nos anos de perda selecionados, em terras que o mapa de Cobertura Florestal Global 2020 do JRC mostra como floresta no fim de 2020. | ha ou % | Ano da perda de cobertura arbórea, Cobertura florestal global JRC 2020 |
| **Fator dominante** | A classe de fator com a maior área de perda de cobertura arbórea em 2001–2025. | Texto e % | Fatores da perda de cobertura arbórea |
| As sete classes de fatores | A área de perda de cobertura arbórea para cada classe de fator em 2001–2025. Pressione ⊞ no título **Fator dominante** para mostrar estas colunas. Pressione ⊟ para ocultá-las. | ha | Fatores da perda de cobertura arbórea |
| **Visualização** | O estado dos dados de mapa do local, e um botão para eles. Consulte [Mapas](04-maps.md). | Texto | Nenhum |

A Cobertura florestal global JRC 2020 não distingue floresta natural de floresta plantada.

**CUIDADO:** Não some os valores de **SBTN** e **JRC**. Os dois mapas florestais são mapas independentes. Compare-os, mas não os combine.

**CUIDADO:** Não use os valores dos fatores como perda pós-2020. Os valores dos fatores são para 2001–2025. Eles vêm de um mapa com uma resolução de aproximadamente 1 km. O aplicativo não os compara com um mapa florestal. Para um local pequeno, use-os somente como uma indicação.

### Os valores do Fator dominante

A célula **Fator dominante** mostra um destes valores:

- Uma classe de fator e a porcentagem dela na perda, por exemplo "Agricultura permanente · 64%".

- "Misto · principal: (classe) (porcentagem)%": nenhuma classe sozinha é mais de 50% da perda. A célula mostra a maior classe.

- "Misto (empate)": duas ou mais classes têm a mesma maior área.

- "Nenhum detectado": a área de perda com um fator é menor que a área mínima. Por padrão, a área mínima é 0.01 ha.

As sete classes de fatores são **Agricultura permanente**, **Commodities pesadas**, **Agricultura itinerante**, **Manejo florestal / extração de madeira**, **Incêndios florestais**, **Assentamentos e infraestrutura** e **Outros distúrbios naturais**. Pressione o botão de informação de uma classe para ler a definição dela.

## As colunas da aba ALERTAS RECENTES DE PERTURBAÇÃO

Esta aba tem as colunas **Ordem**, **Nome do local**, **Tamanho (ha)** e **Visualização**, como a outra aba. Ela também tem três colunas de alertas abaixo do título **Alertas de perturbação (confiança alta + máxima)**.

| Coluna | O que ela mostra | Unidade | Conjuntos de dados |
|---|---|---|---|
| **Alertas em floresta natural (SBTN)** | A área de alertas no intervalo de datas, em terras que o mapa de terras naturais da SBTN mostra como floresta. | ha ou % | Alertas de perturbação, Florestas naturais SBTN |
| **Alertas na floresta JRC** | A área de alertas no intervalo de datas, em terras que o mapa de Cobertura Florestal Global 2020 do JRC mostra como floresta. | ha ou % | Alertas de perturbação, Cobertura florestal global JRC 2020 |
| **Todos os alertas** | A área de todos os alertas no intervalo de datas, no local completo. | ha ou % | Alertas de perturbação |

As colunas de alertas incluem somente alertas de confiança alta e de confiança máxima. Por padrão, o intervalo de datas começa no dia depois do último ano disponível de perda de cobertura arbórea. Abra o controle de datas de alertas: uma linha nele informa o intervalo, por exemplo "Os alertas são contados de 2026-01-01 a 2026-10-01, a última data dos dados de alertas. As duas datas estão incluídas.". Se essa data não pôde ser confirmada, a linha informa isso. Se a lista não registra a origem da data de término, nenhuma linha aparece. Quando você escolhe suas próprias datas, as duas datas estão incluídas.

## As colunas da guia FATOR DE EMISSÕES

Esta guia mostra os fatores de emissão descontados em 20 anos de cada local, para um ano de referência. A guia aparece somente se você selecionou **Fatores de emissões (mudança direta no uso da terra)** quando criou a lista, ou se você adicionou os fatores de emissão depois. Consulte [Listas de locais](02-lists.md).

A guia tem uma tabela com uma linha para cada local. Acima da tabela, a guia mostra o controle **Ano de referência** e a linha que informa o método. Um exemplo é: "Fatores de emissão descontados em 20 anos para 2025, usando emissões de 2006 a 2025, em MgCO2e por Mg de produção." O controle mostra os anos que têm uma produtividade. O ano mais recente mostra, por exemplo, "2025 (mais recente)".

| Coluna | O que ela mostra | Unidade |
|---|---|---|
| **Ordem** | A sequência em que o aplicativo carregou os locais, a partir de 1. | Número |
| **Nome do local** | O nome do local. | Texto |
| **Produto básico** | O produto básico do local. | Texto |
| **Situação** | A situação do fator de emissão do local. Consulte a lista abaixo. | Texto |
| **Total (soma dos gases)** | A soma dos fatores dos três gases. O aplicativo soma os três valores arredondados. Pressione ⊞ no título para mostrar as colunas dos gases. Pressione ⊟ para ocultá-las. | t CO2e / t |
| **CO2**, **CH4**, **N2O** | O fator de cada gás. CH4 e N2O estão em equivalentes de CO2. | t CO2e / t |
| **Área (ha)** | A área do local. | ha |
| **Produtividade (kg/ha)** | A produtividade do local para o ano selecionado. | kg/ha |
| **Produção (t)** | A área multiplicada pela produtividade. | t |
| **Visualização** | O estado dos dados do mapa para o local, e um botão para ele. Consulte [Mapas](04-maps.md). | Texto |

A coluna **Situação** mostra um destes valores:

- **OK**: o local tem um fator para o ano selecionado.

- **Produtividade necessária**, com o botão **Adicionar produtividade**: o local não tem uma produtividade para o ano selecionado. As células do fator estão vazias. Consulte "Adicionar uma produtividade" em [Listas de locais](02-lists.md).

- **Erro**, com uma anotação: a análise do local teve um erro. O local não tem um fator. Consulte [Problemas e ações corretivas](07-troubleshooting.md).

- **Processando…**: a análise não está concluída. Consulte "A regra para resultados incompletos" acima.

Algumas células têm uma anotação:

- "Nenhuma perda de cobertura arbórea contada em 2006-2025": o total é 0, porque o aplicativo não contou nenhuma perda de cobertura arbórea nos 20 anos. Os anos são os do ano de referência.

- A marca ⚠ na frente de um total: "Fora da cobertura de perda de cobertura arbórea; resultado não confiável". Não confie no fator. Um local fora dos dados de perda de cobertura arbórea para emissões mostra **Erro** com "2003 - Sem dados de perda de cobertura arbórea" e nenhum fator; consulte [Problemas e ações corretivas](07-troubleshooting.md). A marca aparece somente em resultados de uma versão anterior do aplicativo; ela desaparece quando você aciona **Executar novamente com dados atuais**.

**NOTA:** A guia não mostra um total para a lista. Cada fator é para um local. O aplicativo não soma os fatores nem encontra uma média, porque locais sobrepostos seriam contados duas vezes. A guia mostra este texto abaixo da tabela.

**CUIDADO:** Não use um fator de um ano de referência diferente como o fator para este ano. Cada ano tem a sua própria produtividade e seus próprios 20 anos de perda.

A tabela tem os mesmos controles de pesquisa, filtro, classificação e página que as outras abas. Para abrir o painel **Detalhes do local**, pressione **DETALHES**. Para abrir o mapa do local, pressione **MAPA**. Consulte [Mapas](04-maps.md).

### Como o aplicativo calcula os fatores

Pressione o link **Como estes fatores são calculados** abaixo da tabela para ler o método em um painel. Estas são as regras:

- O aplicativo conta apenas a perda de cobertura arbórea que se qualifica para emissões. Ele trata toda esta perda como desmatamento. Os fatores são para culturas, um local de cada vez. Não são para produtos animais, celulose e papel, nem para regiões de abastecimento.

- As emissões são emissões brutas. O aplicativo não subtrai a rebrota.

- O aplicativo pondera a perda dos 20 anos que terminam no ano de referência. Uma perda no ano de referência tem um peso de 0,0975. Cada ano anterior tem um peso 0,005 menor. Uma perda 19 anos antes tem um peso de 0,0025. Os pesos somam 1.

- Produção é a área multiplicada pela produtividade. Você informa a produtividade em kg/ha para cada local.

- CH4 e N2O estão em equivalentes de CO2 (valores de 100 anos). Portanto, o aplicativo pode somar os três gases.

- O aplicativo arredonda cada fator para quatro casas decimais. A unidade é MgCO2e por Mg de produção (t CO2e / t).

## A marca de conciliação de área

Para alguns locais, o aplicativo sabe a área que você solicitou. Um exemplo é um local em ponto com um raio, ou um anel ao redor de um ponto. O aplicativo compara o **Tamanho (ha)** medido com a área solicitada.

Se a diferença for maior que um limite, o aplicativo mostra uma marca ao lado da área medida. Um exemplo da marca é "ⓘ Não conciliado com o tamanho solicitado (−12.5%)". A porcentagem é a diferença entre a área medida e a área solicitada. Por padrão, o limite é 10%.

A marca aparece na coluna **Tamanho (ha)** das duas abas e ao lado de "Área total:" no painel **Detalhes do local**. O aplicativo não altera o valor medido. A marca somente informa que o valor é diferente do tamanho solicitado.

**CUIDADO:** Se um local tiver esta marca, examine o local antes de usar os resultados dele. A área medida é a área que o aplicativo analisou. Todos os valores em porcentagem usam esta área medida.

Um local com um limite poligonal não tem área solicitada. Portanto, ele nunca tem esta marca.

## O painel Detalhes do local

Para abrir o painel **Detalhes do local**, pressione **DETALHES** na linha de um local. Para fechá-lo, pressione **×**.

### O cabeçalho do painel

O cabeçalho tem **⬇ Baixar CSV** e **Baixar PDF**. Se a lista tiver fatores de emissão, **Baixar PDF** pode abrir um menu de relatórios. Consulte [Exportações](05-exports.md).

Se a análise do local não estiver concluída, você não pode pressionar estes botões. O cabeçalho então mostra um rótulo de estado ao lado dos botões, por exemplo **Processando…**.

### As seções do painel

O painel tem estas seções, de cima para baixo:

1. **O mapa.** Mostra o limite do local. Aparece quando a análise pós-2020 do local está concluída. Se você abrir o painel na guia **FATOR DE EMISSÕES**, o mapa mostra a camada **Janela de pixels de retrospectiva do FE**. Então o mapa também aparece quando somente a análise de emissões do local está concluída. Consulte [Mapas](04-maps.md).
2. **O local.** O título é o nome do local. Abaixo dele, "Área total:" mostra o **Tamanho (ha)** e, se necessário, a marca de conciliação de área. Você pode alterar **Nome** e **Notas** aqui. Pressione **Salvar** para manter a alteração. O nome não pode ficar vazio.
3. **Perda florestal pós-2020.** Um gráfico de barras mostra a perda em cada ano, com uma barra para **SBTN** e uma barra para **JRC**. Uma tabela abaixo do gráfico tem as linhas **Perda SBTN em ha** e **Perda JRC em ha**. A coluna **Todos os anos** mostra o total. Cada ano tem a sua própria coluna. Cada valor mostra a área em ha e a porcentagem dela na área total. Se não houver perda, a seção mostra "Nenhuma perda pós-2020 registrada.".
4. **Alertas recentes de perturbação.** Esta seção aparece somente se a lista tiver a análise de alertas. A linha "Janela de alertas:" mostra a data de início e a data de término. Três barras mostram **Alertas em floresta natural (SBTN)**, **Alertas na floresta JRC** e **Todos os alertas**, em ha e como porcentagem da área total. Se não houver alertas, a seção mostra "Nenhum detectado".
5. **Fatores da perda de cobertura arbórea 2001–2025.** Pressione ⊞ para mostrar um gráfico de pizza das classes de fatores. A legenda divide as classes em dois grupos: "Fatores de perturbações temporárias" e "Fatores de desmatamento". Cada classe mostra a área em ha e a porcentagem dela na área total. Abaixo do gráfico, "Fator dominante:" mostra o fator dominante. Se não houver dados de fatores, a seção mostra "Nenhuma atribuição de fator disponível.".

6. **Fatores de emissões (mudança direta no uso da terra).** Esta seção aparece somente se a lista tiver fatores de emissão. Ela segue a seção de fatores. A linha de unidade mostra "t CO2e / t". Uma tabela tem uma linha para cada ano de referência. As colunas são **Ano de referência**, **Total (soma dos gases)**, **CO2**, **CH4** e **N2O**. O ano mais recente mostra, por exemplo, "2025 (mais recente)". Um ano sem uma produtividade mostra "Produtividade necessária" no lugar de números. Um local fora dos dados de perda de cobertura arbórea para emissões mostra **Erro** com "2003 - Sem dados de perda de cobertura arbórea" e nenhum fator. Abaixo da tabela, uma linha informa cada ano que tem a anotação "Fora da cobertura de perda de cobertura arbórea; resultado não confiável"; esta anotação aparece somente em resultados de uma versão anterior do aplicativo e desaparece quando você aciona **Executar novamente com dados atuais**. Enquanto a análise de emissão não estiver concluída, a seção mostra **Processando…**.

### Quando as seções mostram resultados

Cada seção que tem resultados mostra-os somente quando a análise dela está concluída. Até lá, a seção mostra um rótulo de estado, por exemplo **Processando…** ou **Falhou**.

- A análise pós-2020 controla o mapa, a seção **Perda florestal pós-2020** e a seção **Fatores da perda de cobertura arbórea 2001–2025**. No painel aberto na guia **FATOR DE EMISSÕES**, a análise de emissões também pode mostrar o mapa.
- A análise de alertas controla a seção **Alertas recentes de perturbação**.
- A análise de emissão controla a seção **Fatores de emissões (mudança direta no uso da terra)**.

Portanto, uma seção pode mostrar resultados enquanto outra seção mostra um rótulo de estado.

## Fontes de dados e licenças

A parte de baixo de cada página tem o texto **Fontes de dados e licenças**. Pressione-o para abrir o painel. Pressione-o novamente para fechar o painel.

O painel informa estes fatos:

- O LUC Analytics é um projeto independente de código aberto. Ele não é um produto do World Resources Institute (WRI).

- O WRI é a fonte dos conjuntos de dados. O painel tem um link para a página do WRI Data Explorer dos conjuntos de dados.

- Qualquer pessoa que aceite o pagamento pelo solicitante pode ler o bucket do WRI. Cada solicitação e cada byte que o aplicativo transfere geram uma cobrança na sua conta da AWS.

- Cada exportação CSV e cada relatório PDF contêm a citação do painel. A citação inclui a data em que o aplicativo leu os dados.

Abaixo do título **Como citar os dados**, o painel mostra as linhas de citação. A primeira linha é a citação do Global Nature Watch. Depois, cada conjunto de dados tem uma ou mais linhas com o nome, a licença e a citação dele. O último link é "Termos de Uso Especiais do WRI para GNW Self-Hosted Monitoring".

As licenças dos conjuntos de dados são:

| Conjunto de dados | Licença |
|---|---|
| Perda de cobertura arbórea | CC BY 4.0 |
| Causas dominantes da perda florestal | CC BY 4.0 |
| Florestas naturais SBTN | CC BY 4.0 |
| Cobertura florestal global JRC 2020 | Gratuito, sem restrição de uso (Regulamento Copernicus da Comissão Europeia) |
| Alertas integrados de perturbação globais | CC BY 4.0 |

**NOTA:** Se você compartilhar resultados do aplicativo, você deve informar a citação dos dados como o painel mostra. Você não pode dizer a outras pessoas que o WRI aprova você ou o seu uso dos dados.

Se o aplicativo não conseguir obter as linhas de citação, o painel mostra "Não foi possível carregar as fontes de dados. Consulte DATA-ATTRIBUTION.md no repositório do projeto.".
