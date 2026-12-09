# Agendamento Barbearia — versão Supabase (online, sem servidor)

Esta é a versão do app que funciona no GitHub Pages: os arquivos são
só HTML/CSS/JS e o banco fica no Supabase (Postgres, grátis). Não
precisa de Node.js nem de `node server.js` para usar — só de internet.

Arquivos desta pasta:

| Arquivo | O que é |
|---|---|
| `index.html` | Página do app |
| `app.js` | Toda a lógica (agendamento, admin, dono, lista do barbeiro) |
| `config.js` | URL e chave anon do Supabase — **altere aqui se trocar de projeto** |
| `style.css` | Visual preto/dourado |
| `hero.webp` | Imagem de abertura |
| `supabase.sql` | Tabelas e permissões — rodar 1 vez no Supabase |

## 1. Criar as tabelas no Supabase

1. Abra o painel do Supabase, no seu projeto `agendamento-barbearia`.
2. No menu da esquerda, clique em **SQL Editor** > **New query**.
3. Abra o arquivo `supabase.sql` desta pasta, copie **todo** o conteúdo
   e cole no editor.
4. Clique em **Run**. Tem que aparecer "Success. No rows returned"
   (ou parecido). Pronto — as tabelas `shops`, `services`, `barbers`,
   `working_hours`, `blocks`, `bookings`, `daily_stats` e `platform`
   foram criadas.

> Se você já tinha rodado o SQL antigo, rode este arquivo de novo:
> ele adiciona a coluna `phone` na tabela `barbers` e a coluna
> `end_date` na tabela `blocks` (migração
> idempotente, não apaga nada) para o número de WhatsApp de cada
> barbeiro.

> Se der erro de tabela já existente, é porque você já rodou o SQL
> antes. Pode ignorar: o arquivo usa `create table if not exists`.

## 2. Conferir a configuração

Abra o `config.js` e confira se estão estes valores:

```js
const SUPABASE_URL = "https://wxqqclomkhcizgtpsaph.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_KlVBnPEXvE6b5pNVCNcJmQ_0evPDCrY";
```

Se um dia criar outro projeto, troque só essas duas linhas. Nunca
coloque a chave **secret / service_role** aqui — ela dá acesso total
ao banco e não pode ir para o GitHub.

## 3. Testar no computador (antes de subir)

Dê dois cliques no `index.html` para abrir no navegador. Vai aparecer
"Escolha sua barbearia" e "Área do dono do app". Precisa de internet,
porque o app busca o Supabase e o JavaScript dele (CDN).

> Dica: abrir direto pelo arquivo funciona para testar, mas para
> vender use o passo 4 (GitHub Pages), que é o link oficial.

## 4. Subir no GitHub Pages

1. No GitHub, crie um repositório novo (ex.: `agendamento-barbearia`),
   público.
2. Suba **todos os arquivos desta pasta** (index.html, app.js,
   config.js, style.css, hero.webp) na raiz do repositório.
   Não suba o `supabase.sql` se não quiser — ele só serve para o passo 1.
3. Em **Settings > Pages**, em "Build and deployment", escolha
   **Deploy from a branch**, branch `main`, pasta `/ (root)`, e salve.
4. Aguarde 1 ou 2 minutos. O link fica:
   `https://kayquesanto.github.io/agendamento-barbearia/`
   (troque `kayquesanto` pelo seu usuário e o nome pelo do repositório).

## 5. Primeiro uso

1. Abra o link do app e clique em **Área do dono do app**.
2. Crie o **PIN do dono** (mín. 4 dígitos). Ele é o PIN master:
   abre o painel de admin de **todas** as lojas. Guarde bem.
3. Clique em **Criar loja**, preencha nome, código do link
   (ex.: `barbearia-do-ze`) e o PIN inicial do admin. Deixe marcado
   "Carregar serviços e barbeiros de exemplo" para começar com os
   serviços de exemplo.
4. Abra a loja pelo link `#/codigo-da-loja` e teste um agendamento.

## O que o app faz

- **Cliente:** escolhe barbearia, serviço, barbeiro, dia e só os
  horários livres. Para hoje, só aparecem horários futuros
  (nunca o que já passou, com 15 min de folga). Não deixa marcar
  dois no mesmo barbeiro/horário. Pode buscar, cancelar e reagendar
  pelo WhatsApp: ao clicar em Reagendar abre um painel dentro do app com
  os próximos 14 dias e só os horários livres daquele barbeiro e serviço —
  sem janelinha do navegador. Clicar num horário livre confirma na hora.
  pelo WhatsApp em "Meus horários".
- **Lista do barbeiro:** aba sem PIN, só o dia de hoje, só quem
  está marcado. Atualiza sozinha a cada 30 segundos. Quem cancela
  ou reagenda para outro dia sai da lista.
- **Admin da loja:** serviços (criar, editar nome/preço/duração e
  excluir), preços, barbeiros, horários, almoço,
  bloqueios com data de início e data de fim (um bloqueio vale
  todos os dias do período), agenda, marcação manual e status (concluído/falta/
  cancelado). Troca de PIN exige o PIN atual. Cada barbeiro tem o
  seu próprio número de WhatsApp/celular (a loja é a mesma, mas o
  número é por barbeiro): cadastre na aba **Barbeiros** — no campo
  do novo barbeiro ou no "Salvar número" de cada barbeiro — e ele
  aparece na lista do dia daquele barbeiro.
- **Dias de antecedência por barbeiro:** o prazo para agendar não é
  só da loja — cada barbeiro tem o seu, na aba **Barbeiros**
  ("Dias de antecedência", ao criar o barbeiro ou ao salvar os
  dados dele; padrão 30 dias). Ao escolher um barbeiro, só aparecem
  dias dentro do limite dele; sem barbeiro escolhido, vale o limite
  da loja (aba **Loja**). Para aplicar em um projeto que já rodou o
  SQL antigo, rode o `supabase.sql` novamente no SQL Editor.
- **Dono do app:** cria/desativa/reseta/exclui lojas, e o PIN de
  dono abre o admin de qualquer loja.
- **Resumo de ontem:** na agenda do admin, quantos marcaram,
  desmarcaram e reagendaram no dia anterior.
- **Limpeza automática:** ao abrir o app e pelo botão "Rodar
  limpeza agora", apaga agendamentos cancelados e com mais de
  90 dias.
- **Rodapé em todas as páginas:** "Criado por Kayque Santos" e
  contato para cotações — troque o número no topo do `app.js`,
  na constante `CONTACT_PHONE`.

## Limitações (importante)

- As permissões do banco são **permissivas de propósito** (qualquer
  um com a chave anon pode ler/gravar as tabelas), para o app
  estático funcionar sem servidor. Para vender com mais segurança,
  o próximo passo é apertar as políticas de RLS por loja ou usar
  Edge Functions para as ações de admin/dono.
- Dois clientes clicando no mesmo horário ao mesmo tempo podem,
  raramente, marcar juntos — a checagem de conflito é feita antes
  de inserir, sem trava de banco. Na prática, com o volume de uma
  barbearia, isso quase não acontece.
- O plano grátis do Supabase pausa o projeto após 7 dias sem uso
  do banco. Basta abrir o app ou a agenda para reativar, sem
  perder os dados.
