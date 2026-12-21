# Guia do usuário do LUC Analytics

> **Não é suportado pela WRI.** O LUC Analytics é um projeto independente. O World Resources Institute (WRI) não o endossa, apoia ou mantém. Envie dúvidas e erros para info@orchestratedcommons.org (observe que não há compromisso de suporte).

> Este guia foi traduzido automaticamente do inglês e pode conter erros.

Este guia explica como instalar e usar o LUC Analytics (LUCA).

Esta é a edição em português do Brasil. O texto segue as mesmas regras simples da edição em inglês.

Outras edições: [English](../README.md), [Español](../es/README.md), [Français](../fr/README.md), [Bahasa Indonesia](../id/README.md).

## Páginas

| Página | O que a página explica |
|---|---|
| [1. Instalar e iniciar o aplicativo](01-install-and-start.md) | Como instalar, iniciar, parar, atualizar e remover o aplicativo em um laptop com Windows ou em um Mac, com o Docker Desktop. |
| [2. Listas de locais](02-lists.md) | Como criar, alterar e excluir uma lista de locais. |
| [3. Análise e resultados](03-analysis-and-results.md) | Como analisar uma lista e como ler os resultados. |
| [4. Mapas](04-maps.md) | Como usar os mapas e os mapas base. |
| [5. Exportações](05-exports.md) | Como tirar dados e relatórios do aplicativo, e quando cada exportação não está disponível. |
| [6. Configurações](06-settings.md) | Cada seção da página **Configurações** e o arquivo de configuração. |
| [7. Problemas e ações corretivas](07-troubleshooting.md) | As causas de problemas comuns e as ações que os corrigem. |

## Antes de começar

Leia primeiro a página 1. Depois, leia a página 2 e a página 3, nesta sequência.

**AVISO:** Leia o texto sobre custo e privacidade em **Fontes de conjuntos de dados** na página 6 antes de analisar uma lista. A análise lê dados de um bucket com pagamento pelo solicitante, e a AWS envia a cobrança para a sua conta.

## Fontes

O aplicativo usa dados do World Resources Institute (WRI). O aplicativo também usa métodos de scripts de código aberto que o WRI publica: `post2020.py`, `ghg.py` e `hash_zarr.py` em [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring). O WRI publica esses scripts sob a Licença Apache 2.0. O aplicativo altera esses métodos. O WRI não publica, patrocina nem endossa o aplicativo.

Para as citações completas dos dados, consulte a página de atribuição de dados. Para os créditos do código, consulte o arquivo NOTICE.
