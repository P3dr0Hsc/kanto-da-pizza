# Kanto da Pizza

Sistema de cardápio digital e pedidos com atendimento por mesa, rodízio e à la carte.

## Iniciar no computador

Requer Node.js 18 ou superior.

```bash
npm install
```

Copie `.env.example` para `.env` e, para uso local, mantenha `NODE_ENV=development`. Depois:

```bash
npm start
```

Abra `http://localhost:3000`. O `npm start` confere automaticamente a estrutura inicial e cria as categorias padrão quando necessário; ele não apaga produtos, pedidos ou contas existentes.

## Acesso por nome

O cliente informa somente o nome. O servidor identifica os nomes especiais pelas variáveis:

```env
ADMIN_USERNAME=seu_nome_de_admin
CHEF_USERNAME=seu_nome_de_chefe
WAITER_USERNAMES=garcom1,garcom2
```

**Limitação importante:** o acesso sem senha foi mantido conforme a especificação do projeto. Portanto, qualquer pessoa que souber ou adivinhar um desses nomes poderá entrar no painel correspondente. Isso é adequado apenas para desenvolvimento ou ambiente controlado; não oferece autenticação forte para um site público na internet. Antes de uma operação real, use uma rede restrita e considere adicionar PIN/senha individual para funcionários.

## Como funciona

- **Mesas:** seleção de mesa livre; pedido de entrada em mesa ocupada; aprovação por alguém que já está na mesa; transferência do responsável quando ele sai.
- **Rodízio:** sabores cadastrados sem preço por unidade; cada linha recebe a quantidade de pedaços; pedidos seguem o fluxo de produção e entrega.
- **À la carte:** produtos com descrição, foto, quantidade e preço; total calculado no servidor; pagamento controlado separadamente do status de entrega.
- **Equipe:** garçons acompanham e atualizam os pedidos; chefe e administrador também têm acesso à gestão do cardápio, equipe, configurações e pagamentos.
- **Atualização automática:** clientes e equipe consultam o estado dos pedidos periodicamente, sem atualizar a página manualmente.

## Dados e migração

A base nova fica em `data/store.json`; imagens enviadas ficam em `uploads/`. As duas pastas são ignoradas pelo Git.

Versões anteriores do projeto podiam salvar os dados em `../data/store.json` (uma pasta acima do projeto). Na primeira inicialização, o sistema copia essa base para `data/store.json` sem apagar o arquivo original. Faça backup das duas pastas antes de atualizar.

Para hospedagem, configure `DATA_DIR` em um disco persistente. Não use armazenamento efêmero para `data/` ou `uploads/`, pois os pedidos e imagens seriam perdidos em reinicializações/redeploys.

## Produção

1. Gere um segredo exclusivo para tokens:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```

2. Configure `NODE_ENV=production`, `JWT_SECRET`, e nomes não óbvios e exclusivos para admin, chefe e garçons.
3. Use HTTPS na hospedagem e restrinja o acesso aos painéis, lembrando que a entrada por nome não tem senha.
4. Mantenha backups automáticos. O armazenamento JSON foi mantido para o funcionamento simples com `npm start`; ele é indicado para uma instância Node única e volume baixo/moderado. Para várias instâncias ou operação comercial maior, migre para PostgreSQL com transações.

## Verificações

```bash
npm run check
npm test
```

Os testes automatizados cobrem validação do domínio, cálculo dos pedidos, permissões por nome e migração do formato legado. Os testes unitários não substituem um teste de ponta a ponta no servidor com navegador e ambiente de hospedagem.
