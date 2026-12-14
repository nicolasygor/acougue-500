# Açougue 500

Página de demonstração para o Açougue 500 (Araucária), fora do MenuFlixx e do Bella Agenda.

- Preto carvão com areia `#feda87`, logo original deles
- Abas divididas: Início, Kits, Agendar e Encomenda
- Mais vendidos e cortes com opções de preparo (fatiado, inteiro, picado, moído, em bifes) e peso em gramas ou kg, preço calculado pelo peso
- Kits de churrasco por pessoa e "Monte meu churrasco"
- Encomenda agendada: escolhe os cortes antes, agenda dia e hora da retirada, sinal de 50%
- Pedido monta na aba Encomenda e copia a lista pra enviar à loja pelo Instagram

## Rodar

```bash
npm start
```

Servidor Node simples, sem dependências, servindo `public/index.html` na porta `PORT` (padrão 3000). Health check em `/health`.

As imagens da página ficam em `public/assets/` (extraídas do HTML exportado do artefato, sem mudar a página). Arquivos binários sobem pelo GitHub web, igual aos ícones do MenuFlixx e vídeos do Bella Agenda; os textos vão por `push-files`.

## Deploy

GitHub `nicolasygor/acougue-500`, branch `main`. No Railway, deploy manual com "Deploy latest commit" (auto-deploy não dispara, igual MenuFlixx e Bella Agenda).
