# Tutorial: instalar o BGPlayer em uma TV Samsung (Tizen)

Este guia instala o **BGPlayer** em uma TV Samsung usando o **Apps2Samsung**.
O Apps2Samsung assina o arquivo do app para a sua TV e instala por você.
Na primeira vez, ele pede login em uma conta Samsung gratuita.

## O que você precisa

- Uma TV Samsung de **2018 ou mais nova** (Tizen 4.0 ou mais recente).
- Um computador ou celular na **mesma rede Wi-Fi** da TV.
- Uma conta Samsung gratuita (para criar o certificado de assinatura).
- O arquivo do app: [BGPlayer-v2.4.0-samsung.wgt](https://2fbg.github.io/BGplayer/samsung/BGPlayer-v2.4.0-samsung.wgt)
  (guarde o link. Versões novas ficam em `https://2fbg.github.io/BGplayer/samsung/`).

> O BGPlayer é só um player. Ele não inclui canais. Você usa com a sua própria assinatura.
> Por isso o app pede o servidor e o login na primeira vez que abre.

## Passo 1 — Na TV: ativar o Modo Desenvolvedor

1. Descubra o **IP local do computador ou celular** que vai rodar o Apps2Samsung.
   No Windows: abra o Prompt de Comando, digite `ipconfig` e veja o **Endereço IPv4** do Wi-Fi ou cabo.
   No Mac: **Ajustes → Rede**. No Linux: `ip addr`.
   Use o IP do próprio aparelho (por exemplo `192.168.1.37`), não o do roteador.
2. Na TV, aperte **Home** e abra **Apps**.
   Em TVs mais novas, desça até **Configurações de apps** (App Settings) e abra.
3. Digite **1 2 3 4 5** no controle.
   Se o controle não tem números, use o teclado numérico da tela (tecla **123**).
4. Na janela **Modo Desenvolvedor**, ligue **Modo Desenvolvedor** (On).
5. Em **Host PC IP**, digite o IP do passo 1 e confirme em **OK**.
6. Reinicie a TV: segure o botão de energia até aparecer o logo, ou tire a TV da tomada por 30 segundos.
   Sem reiniciar, o Modo Desenvolvedor não fica ativo.

## Passo 2 — No computador ou celular: instalar o Apps2Samsung

1. Baixe o **Apps2Samsung** em [apps2samsung.com](https://apps2samsung.com/)
   ou em [github.com/Apps2Samsung/Apps2Samsung/releases/latest](https://github.com/Apps2Samsung/Apps2Samsung/releases/latest).
   Tem versão para Windows, Linux, macOS, Android e iPhone.
2. Abra o Apps2Samsung e escolha a sua TV na lista.
   Se ele avisar que o Modo Desenvolvedor está desligado, que o IP está errado ou que falta reiniciar,
   use o botão **Fix Developer Mode** (Corrigir Modo Desenvolvedor) e siga as instruções da tela.

## Passo 3 — Instalar o BGPlayer

1. Baixe o arquivo
   [BGPlayer-v2.4.0-samsung.wgt](https://2fbg.github.io/BGplayer/samsung/BGPlayer-v2.4.0-samsung.wgt).
2. No Apps2Samsung, abra a aba **Install** e escolha **Install a file…**
   (Instalar um arquivo) ou **Custom WGT File**.
3. Selecione o arquivo `.wgt` baixado e pressione **Install**.
4. Na primeira vez, o navegador abre uma página da Samsung. Entre com a sua conta Samsung.
   Isso cria o certificado de assinatura da sua TV e é reaproveitado nas próximas vezes.
5. Espere o Apps2Samsung assinar e enviar o app. No fim, o BGPlayer abre na TV.

Depois disso, o **BGPlayer** aparece na lista de apps da TV.

> Opção: no Apps2Samsung, em **Settings → Your sources**, você pode adicionar o link direto do arquivo
> `https://2fbg.github.io/BGplayer/samsung/BGPlayer-v2.4.0-samsung.wgt` para ele aparecer no catálogo.

## Passo 4 — Abrir e configurar

1. Na TV, aperte **Home** e abra **BGPlayer** na lista de apps.
2. Escolha um dos servidores oficiais e digite o seu código de acesso.
   Ou adicione a sua própria lista M3U/portal nas configurações.
3. Use as setas do controle para navegar, **OK** para escolher e **Voltar** para retornar.


**Mais fácil: configure pelo celular.** Na janela **Adicionar lista** aparece um código QR.
Leia com a câmera do celular, digite servidor, usuário e senha (ou cole o link M3U) e pressione **Enviar**.
Os dados chegam criptografados à TV. Confira e pressione **Salvar**.

## Atualizar o app

Baixe o `.wgt` novo e repita o Passo 3 (Install a file… e Install).
O login, os favoritos e o "Continuar assistindo" são mantidos.

## Problemas comuns

**O Apps2Samsung não encontra a TV ou diz que o Modo Desenvolvedor está desligado.**
Confira se o aparelho e a TV estão na mesma rede Wi-Fi.
Confira se você digitou o IP correto em **Host PC IP** e se reiniciou a TV depois.
O roteador pode trocar o IP do computador ou celular. Veja o IP atual e atualize na TV.

**Digitei 1 2 3 4 5 e nada acontece.**
Abra **Apps** e, em TVs mais novas, entre em **Configurações de apps** antes de digitar o código.
Valem os números do controle ou o teclado **123** da tela.

**A instalação falhou ou a TV recusou o certificado.**
Entre com a conta Samsung no Apps2Samsung quando ele pedir.
Em **Settings → Installing → Signing**, você pode testar o certificado **Tizen** (não precisa de conta).
Algumas TVs aceitam, outras recusam.

**A TV é anterior a 2018.**
O BGPlayer não instala nela. Use um aparelho Android TV, Fire TV ou um computador ligado à TV por HDMI.

## Alternativa por linha de comando (avançado)

Se você já usa o **Tizen Studio** com um perfil de certificado Samsung para a sua TV:

```bash
sdb connect <IP-da-TV>:26101
tizen package -t wgt -s <seu-perfil> -- app
tizen install -n BGPlayer-v2.4.0-samsung.wgt -s <IP-da-TV>
```

O `.wgt` publicado no GitHub Pages não tem assinatura. O Tizen Studio assina com o seu perfil.

## Aviso

O BGPlayer não fornece, hospeda nem vende canais, filmes ou séries.
Use apenas com conteúdo e assinaturas que você tem o direito legal de usar.
