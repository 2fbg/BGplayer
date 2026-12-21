# Tutorial: instalar o BGPlayer em uma TV LG (webOS)

Este guia instala o **BGPlayer** em uma TV LG usando o Modo Desenvolvedor da LG.
Você configura uma vez. Depois, a instalação e a atualização levam poucos minutos.

## O que você precisa

- Uma TV LG com **webOS 6.0 ou mais recente** (modelos de 2021 em diante).
- Um computador com Windows, Mac ou Linux na **mesma rede Wi-Fi** da TV.
- Uma conta LG gratuita.
- O arquivo do app: [BGPlayer-v2.4.0-lg-webos.ipk](https://2fbg.github.io/BGplayer/lg/BGPlayer-v2.4.0-lg-webos.ipk)
  (guarde o link. Versões novas ficam em `https://2fbg.github.io/BGplayer/lg/`).

> O BGPlayer é só um player. Ele não inclui canais. Você usa com a sua própria assinatura.
> Por isso o app pede o servidor e o login na primeira vez que abre.

## Passo 1 — Na TV: ativar o Modo Desenvolvedor

1. No computador ou no celular, crie uma conta LG gratuita em
   [webostv.developer.lge.com](https://webostv.developer.lge.com).
2. Na TV, abra a **LG Content Store**, procure **Developer Mode** e instale o app.
3. Abra o **Developer Mode**, entre com a sua conta LG e ligue **Dev Mode Status**.
   A TV reinicia.
4. Abra o **Developer Mode** de novo e ligue **Key Server**.
5. Anote o **endereço IP** da TV e a **senha de 6 caracteres** que aparecem na tela.
   As letras maiúsculas fazem diferença.

Deixe a tela do Developer Mode aberta durante o passo 2.
O Key Server só precisa ficar ligado enquanto você instala o app.

## Passo 2 — No computador: instalar o webOS Dev Manager

1. Baixe o **webOS Dev Manager** em
   [webosbrew.org/dev-manager-desktop](https://github.com/webosbrew/dev-manager-desktop/releases/latest).
   Escolha o arquivo da sua plataforma (Windows, macOS ou Linux) e instale.
2. Abra o programa e escolha **Add device** (Adicionar TV).
3. Digite o **IP** da TV e a **senha** do Developer Mode. Deixe as outras opções como estão.
4. Salve. O programa deve mostrar a TV como conectada.

## Passo 3 — Instalar o BGPlayer

### Opção A: instalar o arquivo IPK direto (mais simples)

1. Baixe o arquivo
   [BGPlayer-v2.4.0-lg-webos.ipk](https://2fbg.github.io/BGplayer/lg/BGPlayer-v2.4.0-lg-webos.ipk).
2. No webOS Dev Manager, abra a lista de **Apps** e escolha instalar um pacote (`.ipk`).
3. Selecione o arquivo baixado.
4. Espere a mensagem de sucesso. O BGPlayer aparece na lista de apps da TV.

### Opção B: instalar pelo Homebrew Channel (atualizações na TV)

O Homebrew Channel é uma loja comunitária gratuita para LG.
O BGPlayer tem um repositório próprio para ela.

1. No webOS Dev Manager, abra **Apps**, procure **Homebrew Channel** e instale.
2. Na TV, abra o **Homebrew Channel**, entre em **Settings** e adicione este repositório:
   `https://2fbg.github.io/BGplayer/lg/apps.json`
3. Volte para a lista de apps, procure **BGPlayer** e instale.

Depois disso, o Homebrew Channel mostra as versões novas do BGPlayer sozinho.

## Passo 4 — Abrir e configurar

1. Na TV, abra **BGPlayer** na lista de apps (Home > Apps).
2. Escolha um dos servidores oficiais e digite o seu código de acesso.
   Ou adicione a sua própria lista M3U/portal nas configurações.
3. Use as setas do controle para navegar, **OK** para escolher e **Voltar** para retornar.


**Mais fácil: configure pelo celular.** Na janela **Adicionar lista** aparece um código QR.
Leia com a câmera do celular, digite servidor, usuário e senha (ou cole o link M3U) e pressione **Enviar**.
Os dados chegam criptografados à TV. Confira e pressione **Salvar**.

## Atualizar o app

Baixe o IPK novo (ou use o Homebrew Channel) e instale por cima.
O login, os favoritos e o "Continuar assistindo" são mantidos.

## Problemas comuns

**O Dev Manager não conecta (timeout).**
Confira se o computador e a TV estão na mesma rede Wi-Fi.
Confira se **Dev Mode Status** e **Key Server** estão ligados.
Confira o IP e a senha.
O roteador pode trocar o IP da TV. Nesse caso, veja o IP atual no Developer Mode e atualize no Dev Manager.

**A senha é recusada.**
Digite a senha exatamente como aparece na TV. São 6 letras e as maiúsculas importam.

**O app sumiu ou parou de abrir depois de algumas semanas.**
A sessão do Modo Desenvolvedor terminou. A TV remove os apps instalados por esse modo.
Abra o **Developer Mode**, entre com a sua conta, ligue **Dev Mode Status** de novo e reinstale o BGPlayer.
Da próxima vez, abra o Developer Mode antes do prazo acabar e pressione **Extend**.

**A TV não tem webOS 6.0 ou mais novo.**
O BGPlayer não instala nela. Use um aparelho Android TV, Fire TV ou um computador ligado à TV por HDMI.

## Alternativa por linha de comando (avançado)

Se você já usa a **webOS TV CLI** da LG:

```bash
ares-setup-device
ares-novacom --device tv --getkey
ares-install --device tv BGPlayer-v2.4.0-lg-webos.ipk
```

Digite a senha do Developer Mode quando o `ares-novacom` pedir.

## Aviso

O BGPlayer não fornece, hospeda nem vende canais, filmes ou séries.
Use apenas com conteúdo e assinaturas que você tem o direito legal de usar.
