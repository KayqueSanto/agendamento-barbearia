# Agendamento Barbearia — multi-loja

App de agendamento para barbearias, pronto para vender por loja.

- **Cliente:** escolhe a barbearia, o serviço, o barbeiro, o dia e só vê os horários livres. Marca, consulta, cancela e reagenda pelo WhatsApp em **Meus horários**.
- **Sem reserva duplicada:** um horário ocupado (incluindo sobreposição de duração) some para todo mundo.
- **Admin da loja:** serviços, preços, durações, barbeiros, horários e almoço, bloqueios, agenda, marcação manual, concluído / falta / cancelado. Trocar o PIN do admin exige o PIN atual.
- **Dono do app (área do dono):** cria loja definindo o PIN inicial do admin, desativa/reativa, reseta, troca o código do link e exclui loja. O PIN master do dono abre o painel de admin de **todas** as lojas.
- **Resumo do dia anterior:** quantos marcaram, desmarcaram e reagendaram, sobrescrito todo dia.
- **Limpeza automática:** só ficam os agendamentos dos últimos 90 dias não cancelados; apaga os anteriores a 90 dias e os cancelados (roda todo dia às 3h30 e pode ser rodada na área do dono).
- **Barbearia preferida:** a última barbearia escolhida fica salva no celular e abre direto na próxima vez, com botão **Trocar de barbearia**.

## Como abrir no VS Code

1. Descompacte a pasta e abra no VS Code: `Arquivo > Abrir pasta...` e escolha a pasta `agendamento-barbearia`.
2. Abra o terminal do VS Code (`Terminal > Novo terminal`) e rode:

```bash
npm install
npm run dev
```

3. Abra no navegador: http://localhost:3000

Não precisa instalar nada além do Node.js 22.5 ou mais novo. O projeto **não tem dependências externas** — o banco é o SQLite embutido do Node (`node:sqlite`).

## Banco de dados

O banco é criado sozinho no primeiro acesso em `data/app.db` (SQLite). Ele **começa vazio**: sem lojas, sem serviços e sem PIN de dono.

- No primeiro acesso, defina o **PIN do dono** na área do dono (`#dono`, no rodapé da lista de barbearias).
- Depois crie a primeira loja lá mesmo, definindo o **PIN inicial do admin** dela.
- O responsável da loja entra no admin com o PIN dele e pode trocar o PIN digitando o PIN atual.
- O PIN do dono é **master**: abre o painel de admin de qualquer loja.

## Rodar em produção

```bash
npm start
```

O servidor sobe na porta `3000` (mude com a variável `PORT`, ex.: `PORT=8080 npm start`).
Para expor na internet, coloque atrás de um proxy reverso (Nginx/Caddy) com HTTPS, ou suba para um host Node (Render, Railway, VPS etc.).

## Estrutura

```
server.js          Servidor HTTP + API + SQLite
public/
  index.html       Página única do app
  style.css        Estilos
  app.js           Interface do cliente, admin e dono
data/
  app.db           Banco SQLite (criado no primeiro uso, não vai para o git)
```

## API (resumo)

- `GET /api/shops` — lojas ativas
- `GET /api/shops/:code` — dados públicos de uma loja
- `POST /api/owner/setup` — define o PIN do dono (só no primeiro acesso)
- `POST /api/owner/login` — valida o PIN do dono
- `POST /api/owner/shops` — cria loja (PIN do dono)
- `POST /api/owner/shops/:id/deactivate|reactivate|reset|delete` — dono
- `POST /api/owner/shops/:id/code` — troca o código do link
- `POST /api/owner/cleanup` — roda a limpeza agora
- `GET /api/shops/:code/availability?date&serviceId&barberId=` — horários livres
- `POST /api/shops/:code/bookings` — marcar horário
- `GET /api/shops/:code/bookings?phone=` — meus horários
- `POST /api/shops/:code/bookings/:id/cancel` — cancelar (WhatsApp)
- `POST /api/shops/:code/bookings/:id/reschedule` — reagendar
- `POST /api/shops/:code/admin/login` — admin (PIN da loja ou PIN master)
- `GET /api/shops/:code/admin/state` — estado completo do admin
- `POST /api/shops/:code/admin/services|barbers|blocks|hours|settings` — salvar
- `POST /api/shops/:code/admin/bookings` — marcação manual
- `POST /api/shops/:code/admin/bookings/:id/status` — concluído/falta/cancelado
- `POST /api/shops/:code/admin/pin` — troca de PIN (exige o PIN atual)
