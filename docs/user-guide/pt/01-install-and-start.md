<!-- SPDX-License-Identifier: Apache-2.0 -->

# Instalar e iniciar o aplicativo

> **Não é suportado pela WRI.** O LUC Analytics é um projeto independente. O World Resources Institute (WRI) não o endossa, apoia ou mantém. Envie dúvidas e erros para info@orchestratedcommons.org (observe que não há compromisso de suporte).

Esta página explica como instalar, iniciar, parar, atualizar e remover o LUC Analytics (LUCA) em um laptop com Windows ou em um Mac, com o Docker Desktop. O script de instalação também funciona no Linux.

Em um Mac, faça primeiro as etapas de "Instalar em um Mac". Depois continue em "Iniciar o contêiner".

## Antes de começar

Você precisa do Docker Desktop antes da primeira inicialização.

O aplicativo lê os 6 conjuntos de dados principais da WRI online por padrão. Para isso, você também precisa de uma conta da AWS e de uma chave de acesso, porque cada leitura online gera uma cobrança na sua conta da AWS. Se você não tem uma conta, crie uma em [How to Create an AWS Account](https://aws.amazon.com/resources/create-account/). Para as etapas para criar uma chave de acesso, consulte [Managing access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html). Crie uma chave somente leitura: conceda ao usuário do IAM apenas acesso de leitura ao Amazon S3 (por exemplo, a política gerenciada da AWS AmazonS3ReadOnlyAccess). Nunca crie uma chave de acesso para o usuário raiz da sua conta da AWS.

Uma primeira análise de um local custa menos de um centavo de dólar americano. Mais locais e áreas maiores leem mais dados.

Se você não tem uma conta da AWS, pode baixar os conjuntos de dados você mesmo. Depois, mapeie as pastas locais em **Configurações > Fontes de conjuntos de dados**. O aplicativo não pede uma chave então, e uma cópia no seu disco não gera cobrança na sua conta.

## Instalar ou atualizar com um só comando

O script de instalação é a forma mais rápida de instalar ou atualizar o aplicativo. O script faz por você as etapas desta página. As seções depois desta seção explicam como fazer as etapas manualmente. Use-as se você não puder usar o script.

O script faz estas etapas:

- Ele encontra a compilação correta (amd64 ou arm64) para o seu computador.

- Ele lê qual é a versão mais recente. Se o aplicativo já tem essa versão, o script para e não baixa nenhum arquivo.

- Ele baixa o arquivo de imagem mais recente e o seu arquivo de verificação, e verifica o arquivo de imagem. Se a verificação falhar, o script para e não altera o aplicativo.

- Na primeira instalação, ele inicia o contêiner e abre uma página de boas-vindas com o link com a chave de acesso.

- A cada execução bem-sucedida, ele grava um atalho "LUC Analytics" (na área de trabalho e no menu Iniciar) que abre o aplicativo. Adicione `-NoShortcut` (Windows) ou `--no-shortcut` (Mac e Linux) para pular o atalho, por exemplo em um servidor.

- Se o aplicativo já estiver instalado, ele o atualiza. Ele grava um backup do volume, inicia a nova versão com o mesmo volume, a mesma porta e as mesmas configurações, e mantém a imagem mais antiga.

- Se a nova versão não iniciar, o script inicia novamente a versão mais antiga.

Há dois scripts: `install-luca.ps1` para Windows e `install-luca.sh` para um Mac. Baixe os scripts em **?** > **Baixar o aplicativo** no aplicativo, ou destes links: [install-luca.ps1](https://luca.orchestratedcommons.org/install-luca.ps1) (Windows) e [install-luca.sh](https://luca.orchestratedcommons.org/install-luca.sh) (Mac).

**AVISO:** Mantenha o arquivo de backup privado. Ele contém a chave de acesso, o armazenamento criptografado de credenciais e a chave desse armazenamento. O script grava o arquivo de backup na pasta atual. O nome dele começa com `luc-analytics-data-backup-`.

### Verificar o script de instalação (opcional, recomendado)

Opcional, recomendado se você quiser confirmar que o script de instalação não foi modificado desde a publicação. O script de instalação verifica automaticamente o arquivo de imagem do aplicativo. Os valores SHA-256 abaixo são da versão 0.9.0b0. Eles mudam sempre que um script de instalação muda.

Linux:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | sha256sum -c -
```

Mac:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | shasum -a 256 -c -
```

Windows (PowerShell), uma linha:

```powershell
Invoke-WebRequest -Uri https://luca.orchestratedcommons.org/install-luca.ps1 -OutFile install-luca.ps1; if ((Get-FileHash .\install-luca.ps1).Hash -ne '9ee41e5c98902bcf131529c82282c2e52fdd95a20a394a6938c335d146ac8592'.ToUpper()) { throw 'install-luca.ps1 checksum mismatch' }
```

Estes comandos apenas baixam e verificam o script. As etapas abaixo ainda se aplicam depois da verificação.

### Usar o script no Windows

1. Instale o Docker Desktop (consulte "Instalar o Docker Desktop").
2. Inicie o Docker Desktop. Aguarde até que o Docker Desktop mostre **Engine running** (mecanismo em execução).
3. Baixe o arquivo `install-luca.ps1` na sua pasta **Downloads**.
4. Abra o PowerShell e digite estes comandos:

   ```powershell
   cd $HOME\Downloads
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
   ```

5. Aguarde até que o script mostre `is installed`, `is upgraded` ou `is already up to date` (o script mostra as mensagens em inglês). O download pode levar alguns minutos.

### Usar o script em um Mac

1. Instale o Docker Desktop para Mac (consulte "Instalar o Docker Desktop para Mac").
2. Inicie o Docker Desktop. Aguarde até que o Docker Desktop mostre **Engine running** (mecanismo em execução).
3. Baixe o arquivo `install-luca.sh` na sua pasta **Downloads**.
4. Abra o aplicativo Terminal e digite este comando:

   ```bash
   cd ~/Downloads && bash install-luca.sh
   ```

5. Aguarde até que o script mostre `is installed`, `is upgraded` ou `is already up to date` (o script mostra as mensagens em inglês). O download pode levar alguns minutos.

### Depois do script

Na primeira instalação, o navegador abre uma página de boas-vindas. **Salve o link desta página nos seus favoritos**: é o seu caminho de volta. A página tem um botão "Copiar link". O instalador também coloca um atalho "LUC Analytics" na sua área de trabalho (e no menu Iniciar no Windows). O navegador mantém o acesso por muito tempo, também depois de fechado.

**Se você perder o acesso** (por exemplo, vê a página "Chave de acesso necessária"): abra o LUC Analytics pelo atalho "LUC Analytics" ou pelo link dos favoritos. Se não tiver nenhum dos dois, execute o instalador de novo: ele abre o aplicativo e grava o atalho outra vez.

O script abre o aplicativo no seu navegador. Não dê este link a outras pessoas. Para ler novamente a chave de acesso, consulte "Abrir o aplicativo com a chave de acesso".

O script mantém a imagem da versão anterior. Para remover imagens mais antigas quando você atualizar, adicione `-PruneOld` (Windows) ou `--prune-old` (Mac) ao comando. Para voltar à versão anterior, adicione `-Rollback` (Windows) ou `--rollback` (Mac) ao comando.

### Se o script parar com um erro

| Mensagem | Causa e ação corretiva |
| --- | --- |
| `Docker does not run` | O Docker Desktop não iniciou. Inicie o Docker Desktop e aguarde **Engine running**. Depois faça a etapa novamente. |
| `checksum mismatch` | O arquivo baixado não está correto. O script não alterou o aplicativo. Faça a etapa novamente. |
| `Could not download` | Verifique se o seu computador está conectado à internet. Ou use um arquivo de imagem que você já tem (consulte a próxima seção). |
| `Could not read` | O script não consegue saber qual é a versão mais recente. O script não alterou o aplicativo. Verifique se o seu computador está conectado à internet. Depois, faça a etapa novamente. |
| `The download folder changed` | Uma versão nova saiu durante o download. O script não alterou o aplicativo. Faça a etapa novamente. |
| `docker run failed` | A porta 8000 possivelmente não está livre. Adicione `-Port 8080` (Windows) ou `--port 8080` (Mac) ao comando. Depois abra o aplicativo em `http://localhost:8080/`. |
| `ROLLED BACK` | A nova versão não iniciou. A versão mais antiga funciona novamente com os seus dados. Envie a saída do script à pessoa que lhe deu o aplicativo. |

### Usar um arquivo de imagem que você já tem

Se o seu computador não estiver conectado à internet, você pode usar um arquivo de imagem e o seu arquivo de verificação que você já tem. O script verifica o arquivo e depois faz as mesmas etapas.

No Windows:

1. Coloque `install-luca.ps1` na pasta que tem o arquivo de imagem e o arquivo de verificação.
2. Faça as etapas 1 a 3 de "Verificar o arquivo de imagem". O comando guarda o nome do arquivo de imagem em `$f`.
3. Na mesma janela do PowerShell, digite este comando:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1 -ImageFile $f
   ```


Em um Mac:

1. Coloque `install-luca.sh`, o arquivo de imagem e o arquivo de verificação na sua pasta **Downloads**.
2. Faça as etapas 1 e 2 de "Verificar o arquivo de imagem em um Mac". O comando guarda o nome do arquivo de imagem em `$f`.
3. Na mesma janela do Terminal, digite este comando:

   ```bash
   bash install-luca.sh --image-file "$f"
   ```


## Requisitos do sistema

O seu laptop com Windows deve ter estes itens:

- Uma versão de 64 bits do Windows 10 ou do Windows 11.

- Um processador Intel ou AMD, ou um processador ARM.

- 8 GB de memória (RAM) ou mais.

- Espaço livre em disco para a imagem, o arquivo de imagem, os seus dados e as cópias de conjuntos de dados que você baixar. A imagem pode usar até 3.5 GB.

- Docker Desktop para Windows com o back end WSL 2.

Você não precisa de uma conta Docker.

## Instalar o Docker Desktop

1. Baixe o Docker Desktop para Windows em docker.com.
2. Inicie o instalador.
3. Não altere os valores padrão no instalador.
4. Verifique se você selecionou **Use WSL 2 instead of Hyper-V** (usar o WSL 2 em vez do Hyper-V).
5. Se o instalador pedir para reiniciar o Windows, reinicie o Windows.
6. Inicie o Docker Desktop.
7. Aguarde até que o Docker Desktop mostre **Engine running** (mecanismo em execução).
8. Abra o PowerShell e digite este comando:

   ```powershell
   docker version
   ```

9. Verifique se a saída tem uma parte **Server** (servidor). Se a parte **Server** não estiver lá, o mecanismo do Docker não iniciou.

## Selecionar a compilação correta (amd64 ou arm64)

Você recebe o arquivo de imagem em duas compilações. A compilação deve corresponder ao processador do seu laptop:

| Compilação | Processador | Arquivo de imagem | Arquivo de verificação |
| --- | --- | --- | --- |
| amd64 | Intel ou AMD | `luc-analytics-beta-...-amd64.tar.gz` | `luc-analytics-beta-...-amd64.tar.gz.sha256` |
| arm64 | ARM (por exemplo, Snapdragon) | `luc-analytics-beta-...-arm64.tar.gz` | `luc-analytics-beta-...-arm64.tar.gz.sha256` |

No nome do arquivo, a parte entre `beta-` e a compilação é o commit, por exemplo `105ef19`. O commit é um código curto que identifica a versão do aplicativo. Você não digita o commit. Os comandos deste guia o encontram no nome do arquivo.

Cada compilação tem um link para o arquivo de imagem mais recente e um link para o seu arquivo de verificação. Baixe os dois arquivos da sua compilação para a mesma pasta. Quando o aplicativo está em execução, você pode baixar os arquivos no aplicativo: pressione **?** na barra superior e depois pressione **Baixar o aplicativo**. Para a primeira instalação, peça os links à pessoa que lhe deu o aplicativo.

1. No PowerShell, digite este comando:

   ```powershell
   $env:PROCESSOR_ARCHITECTURE
   ```

2. Leia a saída. Se a saída for `AMD64`, use a compilação amd64. Se a saída for `ARM64`, use a compilação arm64.
3. Verifique se você tem o arquivo de imagem e o arquivo de verificação dessa compilação.

**NOTA:** Se você não tiver os arquivos da sua compilação, baixe-os com os links da sua compilação (**?** > **Baixar o aplicativo** no aplicativo). Ou peça os arquivos à pessoa que lhe deu o aplicativo.

## Verificar o arquivo de imagem

**NOTA:** Faça as etapas desta seção e de "Carregar a imagem" na mesma janela do PowerShell. Os comandos guardam o nome do arquivo em `$f`.

1. Abra o PowerShell na pasta que tem o arquivo de imagem e o arquivo de verificação.
2. Digite este comando. Ele encontra o arquivo de imagem para o processador do seu laptop e mostra o seu nome:

   ```powershell
   $f = (Get-ChildItem ".\luc-analytics-beta-*-$($env:PROCESSOR_ARCHITECTURE.ToLower()).tar.gz" | Sort-Object LastWriteTime | Select-Object -Last 1).Name; $f
   ```

3. Verifique se a saída é o nome do seu arquivo de imagem. Se a pasta tiver mais de um arquivo de imagem, o comando usa o arquivo mais recente.
4. Digite este comando:

   ```powershell
   (Get-FileHash $f -Algorithm SHA256).Hash -eq (Get-Content "$f.sha256").Split(' ')[0]
   ```

5. Leia a saída. Se a saída for `True`, o arquivo está correto.

**AVISO:** Não use o arquivo de imagem se a saída for `False`. O arquivo está danificado, ou não é o arquivo correto. Baixe novamente o arquivo de imagem e o arquivo de verificação.

## Carregar a imagem

1. Digite este comando:

   ```powershell
   docker load -i $f
   ```

2. A saída mostra a linha `Loaded image: luc-analytics:beta-...`.
3. Dê à imagem o nome curto `luc-analytics`. Este comando obtém o commit do nome do arquivo:

   ```powershell
   docker tag ("luc-analytics:" + ($f -replace '^luc-analytics-(beta-[0-9a-f]+)-.*$','$1')) luc-analytics
   ```

4. Para ver a compilação da imagem, digite este comando:

   ```powershell
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Verifique se a saída (`amd64` ou `arm64`) corresponde à compilação que você encontrou antes.

Depois de carregar a imagem, você pode excluir o arquivo de imagem. Guarde o arquivo se quiser carregar a imagem novamente.

## Instalar em um Mac

Em um Mac, faça as etapas desta seção no lugar das seções de "Requisitos do sistema" até "Carregar a imagem". Use o aplicativo Terminal para todos os comandos deste guia. Os comandos `docker` são os mesmos do PowerShell.

### Requisitos do sistema em um Mac

O seu Mac deve ter estes itens:

- Uma versão do macOS que a versão atual do Docker Desktop para Mac suporta.

- Um chip da Apple (M1 ou posterior), ou um processador Intel.

- 8 GB de memória (RAM) ou mais.

- Espaço livre em disco para a imagem, o arquivo de imagem, os seus dados e as cópias de conjuntos de dados que você baixa. A imagem pode usar até 3,5 GB.

### Instalar o Docker Desktop para Mac

1. Encontre o chip do seu Mac. Abra o menu Apple e selecione **About This Mac** (Sobre Este Mac).
2. Leia a linha **Chip** ou **Processor** (processador):
   - Se a linha começar com `Apple M`, o seu Mac tem um chip da Apple. Use a compilação arm64 do aplicativo.
   - Se a linha contiver `Intel`, o seu Mac tem um processador Intel. Use a compilação amd64 do aplicativo.
3. Baixe o Docker Desktop para Mac em docker.com. Selecione o download para o seu chip: chip da Apple ou chip da Intel.
4. Abra o arquivo baixado `Docker.dmg`.
5. Mova o ícone **Docker** para a pasta **Applications** (Aplicativos).
6. Inicie o Docker a partir da pasta **Applications**.
7. Aceite os termos do contrato de serviço. Não altere as configurações recomendadas.
8. Aguarde até que o Docker Desktop mostre **Engine running** (o mecanismo está em execução).
9. Abra o aplicativo Terminal. Ele está na pasta **Applications > Utilities** (Aplicativos > Utilitários).
10. Digite este comando:

    ```bash
    docker version
    ```

11. Verifique se a saída tem uma parte **Server** (servidor). Se a parte **Server** não estiver lá, o mecanismo do Docker não iniciou.

### Verificar o arquivo de imagem em um Mac

**NOTA:** Faça as etapas desta seção e de "Carregar a imagem em um Mac" na mesma janela do Terminal. Os comandos guardam o nome do arquivo em `$f`.

Os comandos abaixo usam a pasta **Downloads** (Transferências). Se os seus arquivos estiverem em outra pasta, use essa pasta no lugar de `~/Downloads`.

1. Digite este comando. Ele encontra o arquivo de imagem para o chip do seu Mac e mostra o seu nome:

   ```bash
   cd ~/Downloads && a=$(uname -m | sed s/x86_64/amd64/) && f=$(ls -t luc-analytics-beta-*-$a.tar.gz | head -1) && echo $f
   ```

2. Verifique se a saída é o nome do seu arquivo de imagem. Se a pasta tiver mais de um arquivo de imagem, o comando usa o arquivo mais recente.
3. Digite este comando:

   ```bash
   shasum -a 256 -c "$f.sha256"
   ```

4. Leia a saída. Se a saída for o nome do arquivo e `OK`, o arquivo está correto.

**AVISO:** Não use o arquivo de imagem se a saída mostrar `FAILED`. O arquivo está danificado, ou não é o arquivo correto. Baixe novamente o arquivo de imagem e o arquivo de verificação.

**NOTA:** Se o comando da etapa 1 não encontrar nenhum arquivo, é possível que o Safari tenha aberto o arquivo depois do download. Então a pasta tem um arquivo `.tar`, e não um arquivo `.tar.gz`. No Safari, vá para **Settings > General** (Ajustes > Geral) e desmarque **Open "safe" files after downloading** (abrir arquivos "seguros" após o download). Depois baixe os arquivos novamente.

### Carregar a imagem em um Mac

1. Digite este comando:

   ```bash
   docker load -i "$f"
   ```

2. A saída mostra a linha `Loaded image: luc-analytics:beta-...`.
3. Dê à imagem o nome curto `luc-analytics`. Este comando obtém o commit do nome do arquivo:

   ```bash
   docker tag "luc-analytics:$(echo $f | sed -E 's/^luc-analytics-(beta-[0-9a-f]+)-.*$/\1/')" luc-analytics
   ```

4. Para ver a compilação da imagem, digite este comando:

   ```bash
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Verifique se a saída corresponde ao seu Mac: `arm64` para um chip da Apple, `amd64` para um processador Intel.

Depois continue em "Iniciar o contêiner". Digite os mesmos comandos no Terminal.

### Memória em um Mac

O Docker Desktop para Mac define a memória que o Docker pode usar. O aplicativo precisa de 5 GB de memória ou mais no Docker. Para alterar a memória, faça estas etapas:

1. No Docker Desktop, vá para **Settings > Resources** (Configurações > Recursos).
2. Defina o limite de memória em 5 GB ou mais. Recomendamos de 5 GB a 6 GB em um Mac com 8 GB de memória.
3. Pressione **Apply & restart** (aplicar e reiniciar).

A seção "Configurações de memória" abaixo é somente para Windows. A última parte dessa seção, sobre **Configurações > Memória** no aplicativo, também está correta em um Mac.

## Iniciar o contêiner

**NOTA:** Verifique se a porta 8000 está livre no seu laptop. Se a porta 8000 não estiver livre, `docker run` falha. Para a ação corretiva, consulte [07-troubleshooting.md](07-troubleshooting.md).

1. Digite estes comandos:

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   docker logs luc-analytics
   ```

O primeiro comando cria um contêiner com o nome `luc-analytics`. Somente programas do seu laptop podem se conectar a ele, na porta 8000. O contêiner guarda todos os seus dados em um volume Docker com o nome `luc-analytics-data`.

Depois de aproximadamente 40 segundos, a página **Containers** (contêineres) do Docker Desktop mostra o contêiner como íntegro (healthy).

### O arquivo de configuração

Na primeira inicialização, o contêiner cria o arquivo de configuração `/data/config.yaml` no volume. Ele copia o arquivo `config.example.yaml` da imagem, com duas alterações:

- Os envios de listas estão ativados.

- Você pode baixar cópias de conjuntos de dados para a pasta `/data/datasets`.

O arquivo copiado também tem o mapa base Copernicus (CDSE) ativado. O mapa base CDSE também precisa de um ID da instância. Para o ID da instância, consulte [06-settings.md](06-settings.md).

O contêiner cria este arquivo somente na primeira inicialização. Se o arquivo `/data/config.yaml` existir, o contêiner não o altera.

## Abrir o aplicativo com a chave de acesso

O aplicativo não tem contas de usuário. O aplicativo usa uma chave de acesso para que outras pessoas não possam usá-lo. O aplicativo cria a sua chave de acesso na primeira inicialização e a guarda no volume, no arquivo `/data/state/access-key`. Não há chave de acesso na imagem.

**AVISO:** Não dê o link com a chave de acesso a outras pessoas. Uma pessoa com o link pode usar o aplicativo e a sua credencial AWS.

1. Na saída de `docker logs luc-analytics`, encontre esta linha:

   ```text
   serve: open http://localhost:8000/?access_key=... (once per browser).
   ```

2. Copie o link completo dessa linha.
3. Cole o link na barra de endereço do seu navegador.

O aplicativo guarda a chave em um cookie no navegador. Depois, a barra de endereço mostra `http://localhost:8000/`. Faça estas etapas uma vez em cada navegador que você usar.

O log mostra o link somente na primeira inicialização. Para ler a chave de acesso novamente (por exemplo, para um novo navegador), faça estas etapas:

1. Verifique se o contêiner está em execução.
2. Digite este comando:

   ```powershell
   docker exec luc-analytics cat /data/state/access-key
   ```

3. Abra `http://localhost:8000/?access_key=<key>` no seu navegador. Use a chave da etapa 2 no lugar de `<key>`.

## Inserir sua chave da AWS

1. Vá para **Configurações > Credenciais**.
2. No cartão **AWS (conjuntos de dados S3)**, digite o **ID da chave de acesso** e a **Chave de acesso secreta**.
3. Pressione **Verificar credenciais**.
4. Verifique se a linha de resultado mostra que a chave é válida.
5. Pressione **Salvar**.

Os 6 conjuntos de dados principais são lidos da WRI online até você alterá-los.

## Parar e iniciar o aplicativo

1. Para parar o aplicativo, digite este comando:

   ```powershell
   docker stop luc-analytics
   ```

2. Para iniciar o aplicativo novamente, digite este comando:

   ```powershell
   docker start luc-analytics
   ```

Você também pode usar os botões de parar e iniciar na página **Containers** (contêineres) do Docker Desktop. Quando você para o aplicativo, você mantém todos os seus dados. A chave de acesso não muda, portanto o navegador não pede a chave novamente.

## Iniciar o aplicativo depois de reiniciar o laptop

O contêiner não inicia automaticamente depois que você reinicia o Windows ou o macOS. Faça estas etapas:

1. Inicie o Docker Desktop.
2. Aguarde até que o Docker Desktop mostre **Engine running**.
3. Digite este comando:

   ```powershell
   docker start luc-analytics
   ```

Se você quiser que o contêiner inicie cada vez que o mecanismo do Docker iniciar, digite este comando uma vez:

```powershell
docker update --restart unless-stopped luc-analytics
```

Para isso, o Docker Desktop também deve iniciar quando você faz login no seu computador. Você define isso nas configurações do Docker Desktop.

## Atualizar para uma nova imagem

Para atualizar com um só comando, faça novamente as etapas de "Instalar ou atualizar com um só comando". O script grava o backup para você. Se você não puder usar o script, faça as etapas desta seção.

Todos os seus dados estão no volume `luc-analytics-data`. Uma atualização mantém o volume, portanto você mantém as suas listas, resultados, credenciais e chave de acesso. O log não mostra um novo link depois da atualização.

Na primeira inicialização, uma nova versão pode alterar o banco de dados de resultados. Uma versão mais antiga possivelmente não consegue ler o banco de dados alterado. Portanto, o backup é a única forma de voltar à versão mais antiga.

**AVISO:** Faça um backup do volume antes de atualizar. Se você não tiver um backup, não poderá voltar à versão mais antiga.

1. Leia o registro de alterações (changelog) da nova versão.
2. Pare o contêiner:

   ```powershell
   docker stop luc-analytics
   ```

3. Abra o PowerShell (em um Mac, o Terminal) na pasta onde você quer guardar o backup.

   **AVISO:** Mantenha o arquivo de backup privado. Ele contém a chave de acesso, o armazenamento criptografado de credenciais e a chave desse armazenamento.

4. Grave o arquivo de backup nessa pasta:

   ```powershell
   docker run --rm --user 0 --entrypoint tar -v luc-analytics-data:/data -v "${PWD}:/backup" luc-analytics -C /data -czf /backup/luc-analytics-data-backup.tgz .
   ```

5. Verifique se o arquivo `luc-analytics-data-backup.tgz` está na pasta.
6. Faça novamente as etapas de "Verificar o arquivo de imagem" com o novo arquivo de imagem. Em um Mac, faça as etapas de "Verificar o arquivo de imagem em um Mac".
7. Faça novamente as etapas de "Carregar a imagem" na mesma janela. Em um Mac, faça as etapas de "Carregar a imagem em um Mac".
8. Remova o contêiner antigo. Este comando não remove o volume:

   ```powershell
   docker rm luc-analytics
   ```

9. Crie um novo contêiner no mesmo volume:

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   ```

### O arquivo de configuração depois de uma atualização

A atualização não altera o seu arquivo `/data/config.yaml`. A nova imagem não copia o seu novo `config.example.yaml` para o volume. Isso tem estes resultados:

- Uma configuração que está no seu arquivo mantém o valor antigo. Um novo valor padrão na nova versão não a substitui.

- Uma configuração que não está no seu arquivo recebe o valor que está no código do programa. Este valor pode ser diferente do valor no novo `config.example.yaml`.

Portanto, um novo valor padrão não entra em uma instalação que você atualiza. Para usar um novo valor padrão, altere a configuração em `/data/config.yaml` e reinicie o contêiner. Se a configuração tiver a marca [live] em `config.example.yaml`, você também pode alterá-la na página **Configurações**. O registro de alterações informa as novas configurações. Para o arquivo de configuração, consulte [06-settings.md](06-settings.md).

## Remover o aplicativo e os seus dados

**AVISO:** Faça um backup antes de remover o volume (consulte "Atualizar para uma nova imagem", etapas 2 a 5). Quando você remove o volume, você exclui todas as listas, resultados, credenciais salvas, a chave de acesso e todas as cópias de conjuntos de dados baixadas. Você não pode recuperá-los.

1. Remova o contêiner. Os dados ficam no volume:

   ```powershell
   docker rm -f luc-analytics
   ```

2. Remova o volume. Este comando exclui todos os seus dados:

   ```powershell
   docker volume rm luc-analytics-data
   ```

3. Remova a imagem. Este comando remove a imagem com todos os seus nomes:

   ```powershell
   docker image rm -f $(docker image inspect luc-analytics --format "{{.Id}}")
   ```

Para remover o Docker Desktop, vá para **Settings > Apps** (Configurações > Aplicativos) no Windows. Em um Mac, use o procedimento de desinstalação da documentação do Docker Desktop.

## Configurações de memória

Com o back end WSL 2, o Docker pode usar uma parte da memória do seu laptop. Por padrão, essa parte é aproximadamente metade da memória. Para ver a memória que o Docker pode usar, digite este comando:

```powershell
docker info --format "{{.MemTotal}}"
```

A saída é em bytes.

O aplicativo não usa toda a memória. Ele deixa livres 3 GB ou 10% da memória, o maior dos dois valores. O mínimo recomendado para o aplicativo é 2 GB. Portanto, o Docker deve ter 5 GB de memória ou mais. Recomendamos que você dê ao Docker de 5 GB a 6 GB em um laptop com 8 GB de memória.

Para alterar a memória que o Docker pode usar, faça estas etapas:

1. Se o arquivo `C:\Users\<your user name>\.wslconfig` não existir, crie-o.
2. Abra o arquivo em um editor de texto.
3. Escreva estas linhas no arquivo:

   ```text
   [wsl2]
   memory=6GB
   ```

4. Salve o arquivo.
5. Feche o Docker Desktop.
6. Digite este comando no PowerShell:

   ```powershell
   wsl --shutdown
   ```

7. Inicie o Docker Desktop.

Dentro do Docker Desktop, o aplicativo geralmente não consegue encontrar o limite de memória. Se isso ocorrer, o aplicativo pede o limite a você. Faça estas etapas:

1. No aplicativo, vá para **Configurações > Memória**.
2. Em **Limite de memória do host / VM (GB)**, digite a memória que o Docker tem.

**NOTA:** Feche outros programas grandes enquanto o aplicativo faz uma análise. Esses programas usam memória de que o aplicativo possivelmente precisa.

## Se o aplicativo não responder

1. Para ver as mensagens do aplicativo, digite este comando:

   ```powershell
   docker logs luc-analytics
   ```

2. Para ver se o contêiner está em execução, digite este comando:

   ```powershell
   docker ps -a
   ```

3. Se o Docker Desktop não mostrar **Engine running**, faça estas etapas:
   1. Feche o Docker Desktop.
   2. Digite `wsl --shutdown` no PowerShell.
   3. Inicie o Docker Desktop novamente.

Para mais problemas e as ações corretivas, consulte [07-troubleshooting.md](07-troubleshooting.md).
