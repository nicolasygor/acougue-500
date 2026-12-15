# Açougue 500

Página de demonstração para o Açougue 500 (Araucária), fora do MenuFlixx e do Bella Agenda, **com painel do dono** (ver "O que falta para ir ao ar").

- Preto carvão com areia `#feda87`, logo original deles
- Abas divididas: Início, Kits, Agendar e Encomenda
- Mais vendidos e cortes com opções de preparo (fatiado, inteiro, picado, moído, em bifes) e peso em gramas ou kg, preço calculado pelo peso
- Kits reais da loja (burguer, casal 1 e 2, econômico, churrasco, semanal e fitness) e "Monte meu churrasco"
- Encomenda agendada: escolhe os cortes antes, agenda dia e hora da retirada, sinal de 50%
- Pedido mínimo de R$ 100 só nas carnes avulsas (soma das carnes com preço; kit não tem mínimo e não completa o mínimo das carnes). Validado na página e no servidor; carne de "preço do dia" entra e a loja confirma valor e mínimo na resposta
- Retirada de 30 em 30 minutos começando 30 minutos depois da abertura (abre 08:00, primeira retirada 08:30) até o fechamento, no horário de funcionamento público da loja (seg a sáb 08:00–19:30, domingo 08:00–12:30; confirmar com a loja). No painel, aba Loja, o dono só informa abertura e fechamento — os horários de retirada são gerados, não digitados. Horário de hoje que já passou fica riscado em vermelho na página e o servidor recusa horário passado, fora da grade ou fora do funcionamento
- Demanda por horário: cada faixa de 30 minutos aceita até 3 encomendas por padrão (o dono ajusta de 1 a 50 no painel, aba Loja, em "Encomendas por horário"); horário lotado aparece riscado em vermelho na página (abas Agendar e Encomenda) e o servidor recusa encomenda nova nele pedindo outro horário — encomenda cancelada libera a vaga e retirada continua ocupando
- Pedido monta na aba Encomenda, é enviado para a API do painel **e** copia a lista pra enviar à loja pelo Instagram (a cópia continua como reserva se a API falhar)

## Painel do dono (`/painel`)

Login limpo nas cores da loja. Abas: **Início** (link da loja para copiar/compartilhar/mandar no WhatsApp/ver como cliente, igual ao painel da Sara na Bella; métricas de compras online — hoje, 7 dias, mês, total, valor, ticket médio, sinal a receber, gráfico de 14 dias e mais comprados; retiradas de hoje, aguardando confirmação, próximas), **Encomendas** (status nova → confirmada → pronta → retirada/cancelada, botão de WhatsApp do cliente com mensagem pronta), **Produtos** (kits e cortes: nome, preço, kg/un, ativar/pausar — preço vazio = "preço do dia") e **Loja** (link da loja de novo, WhatsApp da loja, abertura e fechamento seg–sáb e domingo, encomendas por horário, percentual do sinal). As métricas contam só encomendas recebidas pela página, em datas de São Paulo; o valor soma só itens com preço (item de “preço do dia” entra depois que a loja confirma) e encomenda cancelada não conta como venda.

### Conta do dono — como funciona

- O cadastro **só é liberado para o e-mail definido na variável `OWNER_EMAIL`** (comparação sem diferenciar maiúsculas). Qualquer outro e-mail é recusado.
- **Sem `OWNER_EMAIL` definido, o cadastro fica fechado** com mensagem clara — ninguém consegue se reivindicar dono se o painel for ao ar antes de configurar.
- Depois que a conta do dono é criada, o cadastro fecha de vez (só login).
- A senha é criada pelo próprio dono na tela de cadastro (8–128 caracteres, com aceite de Termos/Privacidade registrado). Nenhuma senha fica no código.
- Segurança: senha com `crypto.scrypt` + salt e comparação em tempo constante; limite de tentativas de login por IP+e-mail; erros genéricos; sessão de no máximo 7 dias com token guardado só como HMAC no servidor; sair revoga a sessão no servidor; cabeçalhos de segurança (CSP, X-Frame-Options etc.); limite de encomendas públicas por IP e validação de todos os campos no servidor. O total/sinal da encomenda é recalculado no servidor a partir dos produtos do painel (preço vindo do navegador não é aceito).

### Variáveis de ambiente

| Variável | Obrigatória | Para quê |
|---|---|---|
| `OWNER_EMAIL` | Sim, para liberar o cadastro | E-mail que pode criar a conta do dono |
| `SESSION_SECRET` | Sim em produção (≥ 32 caracteres) | Assina os tokens de sessão. Em produção sem ele (ou curto), **o servidor não sobe**. Localmente, sem ele, usa segredo efêmero por processo (sessões caem ao reiniciar) — só para teste |
| `DATA_DIR` | Recomendada em produção | Pasta dos dados (padrão `./data`) |
| `PORT` | Não | Porta (padrão 3000; o Railway define) |
| `NODE_ENV=production` | Em produção | Liga a exigência do `SESSION_SECRET` e cookie `Secure` |

Exemplo local (valores de teste, não usar em produção):

```bash
OWNER_EMAIL=testeacougue500@gmail.com \
SESSION_SECRET=segredo-local-de-teste-com-mais-de-32-chars \
DATA_DIR=./data \
npm start
# página: http://localhost:3000  ·  painel: http://localhost:3000/painel
```

### Persistência

Sem dependências novas: arquivo JSON em `DATA_DIR/acougue500.json`, com escrita atômica (grava em temporário e renomeia). Sobrevive a restart local.

**No Railway:** o disco do container é efêmero — sem volume, conta/encomendas/produtos somem a cada deploy ou restart. Para ir ao ar é preciso **anexar um volume ao serviço e apontar `DATA_DIR` para ele** (ex.: volume montado em `/data` + `DATA_DIR=/data`), igual ao MenuFlixx.

Observação: os preços exibidos na página pública continuam os do HTML atual; editar preço no painel muda o cálculo das encomendas recebidas, mas **não** atualiza o texto da página pública (sincronizar isso é um passo futuro, se aprovado).

## Rodar

```bash
npm start   # servidor na porta PORT (padrão 3000), health check em /health
npm test    # testes automatizados (auth, encomenda, status, persistência)
```

Servidor Node simples, sem dependências, servindo `public/index.html` e `public/painel.html`.

As imagens da página ficam em `public/assets/` (extraídas do HTML exportado do artefato, sem mudar a página). Arquivos binários sobem pelo GitHub web, igual aos ícones do MenuFlixx e vídeos do Bella Agenda; os textos vão por `push-files`.

## O que falta para ir ao ar (nada disso foi feito ainda)

1. No Railway, **antes do deploy**: volume persistente no serviço `acougue-500` + variáveis `OWNER_EMAIL=testeacougue500@gmail.com` (e-mail de teste do Nicolas; a senha ele cria na tela de cadastro, sem enviar no chat), `SESSION_SECRET` forte gerado lá (≥ 32 caracteres), `DATA_DIR=/data` e `NODE_ENV=production`. Sem `OWNER_EMAIL`, o cadastro fica fechado; sem volume/`DATA_DIR=/data`, conta e encomendas somem a cada deploy.
2. **Deploy manual no Railway** ("Deploy latest commit").
3. Nicolas abrir `/painel` logo depois do deploy, criar a conta com `testeacougue500@gmail.com` e fazer uma encomenda de teste pela página para conferir no painel.
