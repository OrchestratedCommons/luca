<!-- SPDX-License-Identifier: Apache-2.0 -->

# Problemas e ações corretivas

Esta página informa as causas de problemas comuns no LUC Analytics (LUCA) e as ações que os corrigem.

Cada tabela tem três colunas. "Problema" informa a mensagem que o aplicativo ou o Docker mostra, ou o que você vê. O texto entre "aspas duplas" é a mensagem exata. Um controle ou um rótulo do aplicativo está em **negrito**. Uma parte como `{{code}}` é um valor que o aplicativo escreve na mensagem.

## O Docker e o contêiner

Para os procedimentos completos, consulte [01-install-and-start.md](01-install-and-start.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| `docker run` falha com uma mensagem de que não conseguiu vincular a porta do host `127.0.0.1:8000`. No Linux, a mensagem é `address already in use`. | Outro programa usa a porta 8000 no seu laptop. O Docker criou o contêiner, mas não o iniciou. | 1. Digite `docker rm luc-analytics`. 2. Digite o comando `docker run` novamente com uma porta do host diferente, por exemplo `-p 127.0.0.1:8080:8000`. 3. No link do log, altere 8000 para 8080. |
| "The container name "/luc-analytics" is already in use" (o nome de contêiner "/luc-analytics" já está em uso) | Existe um contêiner de um comando `docker run` anterior. | Inicie esse contêiner com `docker start luc-analytics`. Ou remova-o com `docker rm -f luc-analytics` e digite o comando `docker run` novamente. O volume e os seus dados continuam. |
| O Docker Desktop fica em "Engine starting" (mecanismo iniciando), ou mostra um tempo esgotado do WSL. | O mecanismo do Docker ou a máquina virtual WSL 2 dele não inicia corretamente. | 1. Clique com o botão direito no ícone do Docker na área de notificação da barra de tarefas. 2. Selecione **Quit Docker Desktop** (sair do Docker Desktop). 3. Inicie o Docker Desktop novamente. 4. Se o problema continuar, saia do Docker Desktop novamente. 5. Digite `wsl --shutdown` no PowerShell. 6. Inicie o Docker Desktop novamente. |
| `docker version` não mostra a parte **Server** (servidor). | O mecanismo do Docker não está iniciado. | Inicie o Docker Desktop. Aguarde até que ele mostre **Engine running** (mecanismo em execução). |
| O contêiner para imediatamente. O log, ou a saída de `docker run`, contém `exec format error`. | A compilação da imagem (amd64 ou arm64) não corresponde ao processador do seu laptop. | 1. Digite `$env:PROCESSOR_ARCHITECTURE` no PowerShell. Em um Mac, digite `uname -m` no Terminal. 2. Digite `docker image inspect luc-analytics --format "{{.Architecture}}"`. 3. Compare os dois valores. `AMD64` corresponde a `amd64`. `ARM64` corresponde a `arm64`. Em um Mac, `x86_64` corresponde a `amd64` e `arm64` corresponde a `arm64`. 4. Se os valores não corresponderem, obtenha o arquivo de imagem da compilação correta (`luc-analytics-beta-...-amd64.tar.gz` ou `luc-analytics-beta-...-arm64.tar.gz`). 5. Digite `docker rm luc-analytics`. 6. Faça as etapas de "Carregar a imagem" em [01-install-and-start.md](01-install-and-start.md) com o arquivo correto. 7. Inicie o contêiner novamente com o comando `docker run`. |
| **Configurações > Memória** mostra "Não detectado neste host — informe o limite de memória desta máquina ou VM." | O aplicativo não consegue encontrar o limite de memória dentro do Docker Desktop. Além disso, o Docker possivelmente tem pouca memória: por padrão, ele pode usar aproximadamente metade da memória do laptop. | 1. Dê ao Docker 5 GB de memória ou mais no arquivo `.wslconfig`. 2. Digite `wsl --shutdown` e inicie o Docker Desktop novamente. 3. Em **Configurações > Memória**, digite a memória do Docker em **Limite de memória do host / VM (GB)**. 4. Feche outros programas grandes. |
| O aplicativo não responde no navegador. | O contêiner está parado, ou o aplicativo tem um problema. | 1. Digite `docker ps -a` para ver se o contêiner está em execução. 2. Digite `docker logs luc-analytics` para ler as mensagens do aplicativo. 3. Se o contêiner estiver parado, digite `docker start luc-analytics`. |
| O aplicativo não responde depois que você reinicia o Windows. | O contêiner não inicia automaticamente. | Inicie o Docker Desktop. Depois, digite `docker start luc-analytics`. |

## Chave de acesso

**AVISO:** Não dê o link com a chave de acesso a outras pessoas. Uma pessoa com o link pode usar o aplicativo e a sua credencial da AWS.

| Problema | Causa | Ação |
| --- | --- | --- |
| O navegador mostra "Chave de acesso necessária". | O navegador não tem a chave de acesso. | 1. Digite `docker exec luc-analytics cat /data/state/access-key`. 2. Abra `http://localhost:8000/?access_key=<key>`. Use a chave da etapa 1. |
| O navegador mostra "Chave de acesso indisponível". A página diz que o servidor "não consegue mais lê-la (o arquivo da chave pode ter sido excluído)". | O arquivo da chave no volume não está lá, ou o servidor não consegue lê-lo. | Reinicie o contêiner com `docker restart luc-analytics`. O aplicativo cria uma nova chave e escreve um novo link no log. Abra o novo link. |

## Credencial AWS (Verificar credenciais)

Você encontra estas mensagens em **Configurações > Credenciais**, depois de pressionar **Verificar credenciais**. Esta verificação é gratuita. Para as configurações, consulte [06-settings.md](06-settings.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| "A AWS rejeitou esta credencial ({{code}}): o ID da chave de acesso ou o segredo está errado, ou a chave não está ativa. Próximo passo: informe os dois novamente e verifique as credenciais outra vez." | O ID da chave de acesso AWS ou a chave de acesso secreta AWS está errado, ou a chave da AWS não está ativa. | Digite os dois valores novamente. Pressione **Verificar credenciais**. |
| "Nenhuma credencial da AWS foi informada ou salva. Próximo passo: informe o ID da chave de acesso e o segredo e verifique as credenciais." | Não há credencial da AWS. | Digite o ID da chave de acesso AWS e a chave de acesso secreta AWS. Pressione **Verificar credenciais**. |
| "Existe uma credencial salva, mas ela não pôde ser lida com a chave ativa do cofre de segredos. Próximo passo: informe novamente o ID da chave de acesso e o segredo e salve." | A chave do armazenamento criptografado mudou, ou o armazenamento está danificado. | Digite novamente o ID da chave de acesso AWS e a chave de acesso secreta AWS. Pressione **Salvar**. |
| "Não foi possível alcançar o AWS STS (rede ou endpoint). Isso não diz nada sobre a credencial. Próximo passo: tente novamente." | Não há conexão de rede, ou a AWS não responde. | Verifique se o laptop tem conexão com a internet. Pressione **Verificar credenciais** novamente. |
| "O AWS STS não respondeu a tempo. Isso não diz nada sobre a credencial. Próximo passo: tente novamente." | A AWS não respondeu dentro do tempo permitido. | Pressione **Verificar credenciais** novamente. |
| "Informe o ID da chave de acesso e a chave de acesso secreta, ou nenhum dos dois." | Você digitou somente um dos dois valores. | Digite os dois valores, ou limpe os dois campos. |
| "Verifique as credenciais primeiro. Um par de chaves que falhou na verificação nunca é salvo." | Você pressionou **Salvar** antes de uma verificação com sucesso. | Pressione **Verificar credenciais**. Quando a verificação tiver sucesso, pressione **Salvar**. |

## Conexão com um conjunto de dados (Testar conexão)

Você encontra estas mensagens para uma fonte de dados depois de pressionar **Testar conexão**.

**AVISO:** **Testar conexão** faz uma solicitação ao bucket do WRI. A AWS envia a cobrança desta solicitação para a sua conta da AWS.

| Problema | Causa | Ação |
| --- | --- | --- |
| "Sua credencial está correta. A configuração de "Solicitante paga" deste conjunto de dados está desativada, portanto o aplicativo está se recusando a fazer uma solicitação cobrada. Ative "Solicitante paga" acima." | **Solicitante paga** está desativado. Sem ele, o aplicativo não faz uma solicitação que custa dinheiro. | Ative **Solicitante paga**. Pressione **Testar conexão** novamente. |
| "A AWS rejeitou esta credencial para este conjunto de dados. A chave pode ter sido revogada, pode estar errada ou pode não ter permissão. "Solicitante paga" já está ativado, então este é o problema da credencial." | A credencial da AWS não está correta, ou não tem permissão. | Pressione **Verificar credenciais**. Se a verificação falhar, corrija a credencial da AWS. |
| "A AWS rejeitou esta credencial ({{code}}) — é a credencial, não o local. Próximo passo: pressione Verificar credenciais." | A AWS recusou a credencial. | Pressione **Verificar credenciais**. |
| "Nenhuma credencial da AWS está resolvida para este conjunto de dados. Adicione um ID de chave de acesso e uma chave secreta acima, depois salve e teste novamente." | Não há credencial da AWS. | Digite e salve a credencial da AWS. Pressione **Testar conexão** novamente. |
| "Existe uma credencial salva, mas ela não pôde ser lida com a chave ativa do cofre de segredos. Informe novamente o ID da chave de acesso e o segredo acima e salve." | O aplicativo não consegue descriptografar a credencial salva. | Digite a credencial da AWS novamente e salve-a. |
| "AccessDenied ({{code}}): a chave é válida, mas não tem permissão para ler este bucket, ou o bucket recusou a solicitação de pagamento pelo solicitante. Próximo passo: verifique as credenciais e depois a verificação por CLI abaixo." | A chave da AWS está correta, mas não tem permissão para ler o bucket. | 1. Pressione **Verificar credenciais**. 2. Faça a verificação em **Verifique você mesmo no seu próprio terminal**. 3. Dê à chave da AWS a permissão para ler o bucket. |
| "Não foi possível alcançar o conjunto de dados (falha de rede ou endpoint). Isso não está relacionado à sua credencial nem à configuração de "Solicitante paga"." | Não há conexão de rede, ou o endpoint não responde. | Verifique se o laptop tem conexão com a internet. Pressione **Testar conexão** novamente. |
| "O teste de conexão expirou. O conjunto de dados não respondeu dentro do tempo permitido — provavelmente é um endpoint lento ou inacessível, não sua credencial nem a configuração de "Solicitante paga"." | O endpoint não respondeu dentro do tempo permitido. | Pressione **Testar conexão** novamente mais tarde. |
| "A AWS respondeu {{code}} para {{uri}}: não há nada nesse local. Próximo passo: pressione Usar caminho do manifesto ($, uma solicitação cobrada por manifesto)." | O caminho S3 do conjunto de dados está errado ou é antigo. | Pressione **Usar caminho do manifesto**. Isso faz uma solicitação que custa dinheiro para cada manifesto do WRI. |
| "Não existem objetos em {{uri}}: o bucket respondeu, mas nada está armazenado nesse prefixo. Próximo passo: pressione Usar caminho do manifesto ($, uma solicitação cobrada por manifesto)." | Não há arquivos nesse caminho S3. | Pressione **Usar caminho do manifesto**. Isso faz uma solicitação que custa dinheiro para cada manifesto do WRI. |
| "O local está acessível e autorizado, mas não contém um armazenamento Zarr legível." | O caminho S3 não contém o conjunto de dados. | Corrija o caminho S3 do conjunto de dados. |
| "O bucket responde a partir de {{bucketRegion}}, não de {{region}} — o bucket do WRI está em us-east-1. Próximo passo: corrija datasets.upstream.region (ou regions) no config.yaml." | A região AWS na configuração está errada. | 1. Altere `datasets.upstream.region` em `/data/config.yaml` para `us-east-1`. 2. Reinicie o contêiner. |

## Credenciais dos provedores de mapa base

Você encontra estas mensagens nos cartões de **Planet**, **Google Maps** e **Copernicus (CDSE)** em **Configurações > Credenciais**, depois de pressionar **Testar conexão**. A mensagem começa com "Falha na conexão:".

| Problema | Causa | Ação |
| --- | --- | --- |
| "O provedor rejeitou esta credencial. Verifique o valor, ou se ela ainda tem permissão." | A credencial está errada, ou não tem permissão. | Digite o valor correto. Pressione **Testar conexão** novamente. |
| "Não foi possível alcançar o provedor (falha de rede ou de endpoint). Isso não está relacionado à sua credencial." | Não há conexão de rede, ou o provedor não responde. | Verifique se o laptop tem conexão com a internet. Pressione **Testar conexão** novamente. |
| "O provedor não respondeu dentro do tempo permitido. Provavelmente é um endpoint lento ou inacessível, não a sua credencial." | O provedor não respondeu dentro do tempo permitido. | Pressione **Testar conexão** novamente mais tarde. |
| "O provedor está mal configurado no servidor, por isso a credencial não pôde ser testada." | A configuração do servidor para este provedor não está correta. | Fale com a pessoa que instalou o aplicativo. |
| "Teste a conexão primeiro. Uma conexão com falha nunca é salva." | Você pressionou **Salvar** antes de um teste com sucesso. | Pressione **Testar conexão**. Quando o teste tiver sucesso, pressione **Salvar**. |

## Enviar uma lista

Para mais dados sobre listas, consulte [02-lists.md](02-lists.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| "Os envios estão desativados" | `ingest.upload_enabled` não é `true` na configuração. Uma instalação que você atualizou mantém o arquivo de configuração antigo. | 1. Verifique se a chave de acesso protege o aplicativo. 2. Defina `ingest.upload_enabled: true` em `/data/config.yaml`. 3. Reinicie o contêiner. |
| "Tipo de arquivo não compatível" | O aplicativo não consegue ler este tipo de arquivo. O aplicativo não aceita arquivos KMZ (`.kmz`). | Use um arquivo CSV, Excel (`.xlsx`), GeoJSON, KML (`.kml`) ou shapefile compactado (`.zip`). Para usar um arquivo KMZ, extraia o arquivo KML dele. |
| "Arquivo muito grande" ou "Locais demais" | O arquivo é maior que o limite. | Divida o arquivo em arquivos menores. Envie cada arquivo como uma lista. |
| "Planilha larga demais" | Uma linha da planilha tem colunas demais. | Remova as colunas de que você não precisa. Envie novamente. |
| "Nenhum local encontrado" | O arquivo não tem linhas. | Verifique se o arquivo tem linhas. |
| "Não encontramos as colunas dos locais" | O aplicativo não consegue encontrar as colunas com as coordenadas. | Use **Alterar o mapeamento de campos** para selecionar as colunas. |
| "Essa coluna não está no seu arquivo" | As relações das colunas usam uma coluna que não está no arquivo. | Corrija as relações das colunas. |
| "Nenhum local válido" | As coordenadas não estão corretas. | Corrija as coordenadas. |
| "Não foi possível abrir o arquivo compactado" ou "Não foi possível ler o KML/KMZ" | O arquivo está danificado. | Exporte o arquivo novamente do programa dele. Envie-o novamente. |
| "Os locais precisam de um tamanho" | O arquivo tem pontos sem tamanho. | Informe um tamanho (uma área ou um raio) para os pontos. |
| "Escolha uma unidade" | O tamanho não tem unidade. | Selecione **Área** ou **Raio**. |
| "Qual projeção cartográfica?" ou "Projeção não reconhecida" | As coordenadas não estão em latitude e longitude WGS 84. | Selecione a projeção do arquivo. |
| "O shapefile não tem o arquivo .prj" | O shapefile compactado não tem arquivo `.prj`, portanto sua projeção cartográfica é desconhecida. | Adicione o arquivo `.prj` ao zip ou escolha a projeção do arquivo ao enviar. Envie o arquivo novamente. |
| "Conjuntos de dados indisponíveis" | Os conjuntos de dados não estão disponíveis neste momento. | Tente novamente mais tarde. |
| "Envio interrompido", "Envio expirado" ou "Falha ao confirmar" | O envio não terminou. | Envie o arquivo novamente. |
| "Não foi possível acessar o servidor" | O navegador não consegue se conectar ao aplicativo. | Verifique se o contêiner está em execução (`docker ps -a`). |

## Exportações

Para mais dados sobre exportações, consulte [05-exports.md](05-exports.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| Você não consegue pressionar **Exportar** ou **⬇ Baixar CSV**. A dica mostra "A exportação CSV ficará disponível quando a análise desta lista for concluída." | A análise da lista não está concluída. | Aguarde até que a análise da lista esteja concluída. Uma lista com o rótulo **Incompleta** depois de **Parar e confirmar** não fica concluída. Para uma lista assim, exporte cada local concluído. |
| "A exportação CSV ficará disponível quando a análise desta lista for concluída." | O servidor recusou uma exportação da lista, porque a análise da lista não está concluída. | Aguarde até que a análise da lista esteja concluída. Para uma lista com o rótulo **Incompleta**, exporte cada local concluído. |
| "Exportação indisponível — nenhum local desta lista foi analisado ainda, então não há nada para exportar." | Nenhum local da lista está concluído. | Aguarde até que a análise esteja concluída. |
| "Exportação indisponível — a análise deste local ainda não foi concluída. A exportação ficará disponível quando todas as análises dele estiverem concluídas." | Uma análise deste local não está concluída. | Aguarde até que cada análise do local esteja concluída. |
| "O CSV foi baixado, mas o arquivo complementar "Dados usados" (as datas dos conjuntos de dados de origem) não pôde ser baixado." | O segundo arquivo não foi baixado. | Pressione o botão novamente. |
| "Exportação de PDF indisponível — nenhum local foi analisado para esta lista ainda." | Nenhum local da lista está concluído. | Aguarde até que a análise esteja concluída. |
| "Exportação de PDF indisponível — o mapa e as camadas de análise ainda não estão prontos para captura. Aguarde e tente novamente." | O mapa não está totalmente desenhado. | Aguarde até que o mapa esteja totalmente desenhado. Pressione **Baixar PDF** novamente. |
| "Exportação de PDF indisponível — ainda aguardando: {{items}}. Aguarde e tente novamente." | O mapa aguarda os itens da mensagem, por exemplo os blocos do mapa base. | Aguarde. Pressione **Baixar PDF** novamente. Se os blocos não carregarem, consulte "Mapas" abaixo. |
| "Fatores de emissão ainda está sendo processado para este local." | Você pediu um relatório PDF com fatores de emissão, mas a análise de emissões deste local não está concluída. | Aguarde até que a análise de emissões esteja concluída. Pressione **Baixar PDF** novamente. Você também pode pressionar **Relatório Pós-2020 e Alertas**. |
| "Falha na exportação do PDF — a visualização do mapa não pôde ser capturada. Tente novamente quando o mapa terminar de desenhar." | O aplicativo não criou uma imagem do mapa. | Aguarde até que o mapa esteja totalmente desenhado. Pressione **Baixar PDF** novamente. |
| "Falha na exportação do PDF — o relatório não pôde ser montado." ou "Falha na exportação do PDF — a solicitação de exportação não foi concluída. Tente novamente." | O aplicativo não criou o arquivo PDF. | Pressione **Baixar PDF** novamente. Se o problema continuar, leia a linha que começa com "Causa:". |
| "Não foi possível carregar as fontes de dados. Consulte DATA-ATTRIBUTION.md no repositório do projeto." | O aplicativo não obteve o texto de atribuição. | Leia o arquivo `DATA-ATTRIBUTION.md`. Abra **Fontes de dados e licenças** novamente mais tarde. |

## Códigos de erro

A explicação de um erro começa com um número padrão, por exemplo: `1001 - Não foi possível ler a geometria do local.` O número é o mesmo em todos os idiomas. Esta tabela dá o significado de cada número e a ação que o corrige. Para as colunas de erro de uma exportação CSV, consulte [05-exports.md](05-exports.md).

| Número | Nota | O que significa | O que fazer |
| --- | --- | --- | --- |
| 1001 | Não foi possível ler a geometria do local. | Não foi possível ler a geometria do local. | Corrija a geometria no arquivo. Envie o arquivo de novo. |
| 1002 | Ponto sem tamanho | O local é um ponto (ou vários pontos) e nenhum tamanho foi informado, portanto não tem área para analisar. | Dê um tamanho ao ponto (uma área ou um raio) ou desenhe-o como um polígono. Envie o arquivo de novo. |
| 1003 | Falta um valor de tamanho, é zero ou é grande demais para ser usado. | Falta um valor de tamanho, é zero ou é grande demais para ser usado. | Corrija o valor de tamanho no arquivo. Envie o arquivo de novo. |
| 1004 | Objeto de linha | O local é uma linha, não um contorno fechado, portanto não tem área. | Desenhe o local como um polígono (um contorno fechado) ou remova-o. Envie o arquivo de novo. |
| 1005 | Autointerseção | O contorno se cruza, como um oito ou uma gravata-borboleta, portanto sua área não está definida. | Redesenhe o contorno para que nenhuma borda cruze outra. Envie o arquivo de novo. |
| 1006 | Forma estrangulada | O contorno toca a si mesmo em um ponto ou ao longo de uma borda sem se cruzar, portanto a forma fica estrangulada em lóbulos. | Divida a forma nesse ponto ou ao longo dessa borda em polígonos separados, ou afaste os pontos. Envie o arquivo de novo. |
| 1007 | Ponta de largura zero | O contorno sai e volta pela mesma linha, criando uma ponta sem largura. | Exclua os pontos da ponta. Envie o arquivo de novo. |
| 1008 | Bordas compartilhadas | Duas ou mais partes de uma mesma forma multiparte compartilham uma borda (tocar-se apenas em um canto é permitido). | Mescle as partes que compartilham uma borda em um único polígono. Envie o arquivo de novo. |
| 1009 | Partes sobrepostas | Duas ou mais partes de uma mesma forma multiparte cobrem a mesma área, ou uma parte é uma cópia de outra ou está dentro de outra (um buraco não é uma parte). | Mescle as partes sobrepostas ou exclua a cópia. Envie o arquivo de novo. |
| 1010 | Buraco que cruza | Um buraco cruza o contorno externo, corre ao longo dele, ou se sobrepõe a outro buraco ou compartilha uma borda com ele. | Mova o buraco totalmente para dentro do contorno e mescle os buracos que se sobrepõem ou compartilham uma borda. Envie o arquivo de novo. |
| 1011 | Buraco mal posicionado | Um buraco está fora do contorno externo, ou dentro de outro buraco. | Exclua o buraco, ou mova-o para dentro do contorno e para longe de outros buracos. Envie o arquivo de novo. |
| 1012 | Dividida por buracos | Os buracos tocam o contorno ou uns aos outros em dois ou mais pontos e cortam a forma em pedaços. | Divida a forma em polígonos separados, ou mova os buracos para que cada um toque no máximo um ponto. Envie o arquivo de novo. |
| 1013 | Parcela pequena demais | Parcelas pequenas demais para uma análise: a perda de cobertura arbórea e os alertas (dados de 10 m) precisam de cerca de 0.016 ha ou mais, e as emissões (dados de cerca de 30 m no equador), de cerca de 0.16 ha ou mais. Em parcelas menores, um resultado de emissões pode faltar ou ser zero. Uma parcela longa e estreita pode falhar em qualquer tamanho se não cobrir o centro de nenhuma célula de dados. | Desenhe o local maior, ou dê ao ponto um tamanho maior (uma área ou um raio). Envie o arquivo de novo. |
| 2001 | A análise falhou para este local. | A análise falhou para este local. | Execute a análise da lista de novo. Se o problema continuar, envie o CSV de erros à pessoa que instalou o aplicativo. |
| 2002 | Não há cobertura de dados para este local. | Não há cobertura de dados para este local. | Verifique se os conjuntos de dados cobrem o local. Tente de novo mais tarde. |
| 2003 | Sem dados de perda de cobertura arbórea | Os dados de perda de cobertura arbórea usados para as emissões não têm dados para este local, portanto nenhum fator de emissão pode ser calculado. | Verifique se o local está desenhado no lugar certo (não no mar nem fora do mapa). Se estiver, nenhum fator de emissão pode ser dado para ele. |
| 2004 | Não foi possível converter o sistema de coordenadas do conjunto de dados | Um conjunto de dados de análise declara um sistema de coordenadas que o LUC Analytics não consegue ler nem converter para WGS 84 (EPSG:4326), por isso a análise parou em vez de adivinhar. | Peça à pessoa que instalou o aplicativo para verificar o sistema de coordenadas registrado no conjunto de dados nomeado na mensagem, ou para substituí-lo por uma cópia em EPSG:4326. Execute a análise novamente. |
| 2005 | Conjunto de dados de área fora de WGS 84 | Um conjunto de dados de área (área de pixel, SBTN ou JRC) não está em WGS 84 (EPSG:4326). Converter suas áreas por pixel alteraria os totais, por isso a análise parou. | Peça à pessoa que instalou o aplicativo para substituir o conjunto de dados nomeado na mensagem pela sua cópia em EPSG:4326, ou para definir o local correto dos dados em Configurações. Execute a análise novamente. |
| 9001 | A análise falhou por um motivo não reconhecido. | A análise falhou por um motivo não reconhecido. | Execute a análise da lista de novo. Se o problema continuar, envie o CSV de erros à pessoa que instalou o aplicativo. |
| 9002 | Este local falhou e o motivo não foi registrado de uma forma que possamos classificar. | Este local falhou e o motivo não foi registrado de uma forma que possamos classificar. | Execute a análise da lista de novo. Se o problema continuar, envie o CSV de erros à pessoa que instalou o aplicativo. |

## Fatores de emissão

Para mais informações sobre fatores de emissão, consulte [03-analysis-and-results.md](03-analysis-and-results.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| "Produtividade necessária" | O local não tem uma produtividade para o ano de referência que você selecionou. | Pressione **Adicionar produtividade** na linha do local. Você também pode usar **Importar produtividades** no menu **⋯** da lista. |
| "Informe uma produtividade acima de 0 com no máximo 4 casas decimais." | A produtividade é 0, menor que 0, não é um número, ou tem mais de 4 casas decimais. | Digite um número maior que 0, com no máximo 4 casas decimais. |
| "Não foi possível salvar a produtividade." | O aplicativo não conseguiu escrever a produtividade. | Tente novamente. Se o problema continuar, leia a saída de `docker logs luc-analytics`. |
| "Calculando os fatores de emissões. Nenhum fator é exibido até que todas as localizações tenham terminado." | A análise de emissão não está concluída para todos os locais. | Aguarde. Se a lista mostra **Incompleta**, execute a lista de novo. |
| **Erro** na coluna **Situação** da guia **FATOR DE EMISSÕES** | A análise do fator de emissão deste local teve um erro. | Leia a anotação na célula. Para o número na anotação, consulte "Códigos de erro" acima. |
| "O arquivo não tem coluna de produtividade (yield ou yield_AAAA de um ano aceito)." | **Importar produtividades** não encontrou uma coluna com o nome `yield` ou `yield_<year>`. | Adicione uma coluna de produtividade ao arquivo. Use um dos 6 anos mais recentes no nome da coluna. |
| "Algumas linhas não correspondem a nenhum local. Adicione uma coluna de nome ou location_id." | O arquivo tem linhas que não correspondem a nenhum local da lista. | Certifique-se de que cada nome concorda com o nome de um local, ou adicione uma coluna `location_id`. |
| "Algumas produtividades não são válidas." | Uma produtividade não é um número acima de zero, ou o arquivo repete uma produtividade para o mesmo ano. | Corrija as linhas que a caixa de diálogo lista. Importe o arquivo de novo. |
| "Uma coluna de produtividade é de um ano não aceito." | Um nome de coluna tem um ano que não é um dos 6 anos mais recentes. | Remova a coluna ou altere o ano dela. |
| "A análise de emissão de alguns locais não foi concluída." | A lista tem locais para os quais o aplicativo não terminou a análise de emissão. | Aguarde até que a análise seja concluída, ou execute a lista de novo. Depois importe o arquivo de novo. |
| "Esta lista não tem fatores de emissão, então não há produtividade para importar." | A lista não optou pelos fatores de emissão. | Selecione **Adicionar fatores de emissões** no menu **⋯** da lista. |
| **MAPA** não está em uma linha da guia **FATOR DE EMISSÕES** | O conjunto de dados **Perda de cobertura arbórea para a contabilização de emissões (2001-2025)** não tem uma fonte. | Defina a fonte em **Configurações > Fontes de conjuntos de dados**. Consulte [06-settings.md](06-settings.md). |

Um fator de emissão pode mostrar **Erro** com a explicação "2003 - Sem dados de perda de cobertura arbórea". Este é o erro 2003 que a tabela acima dá. Isso significa que os dados de perda de cobertura arbórea usados para as emissões não têm dados para o local, portanto nenhum fator de emissão pode ser calculado. Faça as ações do erro 2003 naquela tabela.

## Mapas

Para mais dados sobre mapas, consulte [04-maps.md](04-maps.md).

| Problema | Causa | Ação |
| --- | --- | --- |
| "Não foi possível exibir o mapa" | Ocorreu um erro no mapa. As outras partes da página continuam a funcionar. | Tente novamente, ou carregue a página novamente. |
| "Falha ao carregar os dados da grade do mapa." | O aplicativo não obteve as camadas de análise para o mapa. | Carregue a página novamente. |
| "Foram encontrados locais, mas os limites do mapa são inválidos e não podem ser exibidos." | Os limites dos locais não estão corretos. | Examine as coordenadas dos locais. |
| "A comparação não está disponível: este mapa base não tem datas para escolher." | O mapa base não tem datas. | Selecione outro mapa base. |
| "As células nativas são menores que um pixel de tela neste zoom. Aproxime o zoom para a resolução máxima." | Você afastou demais o zoom para a resolução máxima. | Aproxime o zoom. |
| "Este arquivo não é JSON válido." ou "Este não é um arquivo de modelo da legenda do mapa." | Você selecionou um arquivo que não é um modelo da legenda do mapa. | Selecione um arquivo `.mpky` que você salvou a partir da legenda do mapa. |
| "A lista de grupos deste arquivo é inválida." ou "As configurações de grupo deste arquivo são inválidas." | Os grupos de mapas no arquivo de modelo não estão corretos. O arquivo está danificado ou foi alterado à mão. | Selecione um arquivo `.mpky` diferente, ou salve o modelo novamente. |
| "Não foi possível ler a pasta de configurações." | O aplicativo não consegue ler a pasta das configurações salvas. | Pressione **Tentar novamente**. Se a mensagem continuar, verifique se o aplicativo pode ler e gravar na pasta que `ui.map_configurations_dir` indica. |
| "Esse nome não pode ser usado como nome de arquivo." ou "Esse nome já existe na pasta." | O nome da configuração não é permitido, ou uma configuração já tem esse nome. | Digite um nome diferente. |

## Listas e resultados

| Problema | Causa | Ação |
| --- | --- | --- |
| "Não foi possível carregar as listas" ou "Não foi possível carregar os resultados" | O aplicativo não consegue ler o banco de dados de resultados. | Carregue a página novamente. Se o problema continuar, leia a saída de `docker logs luc-analytics`. |
| "Lista não encontrada" | A lista não existe. Possivelmente, alguém a excluiu. | Vá para a página de listas e selecione uma lista que existe. |
| "Esta execução não terminou: {{message}}" | Uma nova execução da lista parou. | Leia a mensagem. Corrija a causa. Depois, pressione **Executar novamente com dados atuais**. |
| "Esta atualização não terminou: {{message}}. Os resultados anteriores são mantidos." | Uma atualização da lista parou. O aplicativo mantém os resultados anteriores. | Leia a mensagem. Inicie a atualização novamente. |
| "Algo deu errado" | A página teve um erro. | Tente novamente, ou carregue a página novamente. |
