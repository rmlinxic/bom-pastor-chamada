# Bom Pastor — Presença na Catequese

Aplicação React/TypeScript para cadastro de catequizandos, chamadas, presença nas missas, justificativas, documentos, calendário e relatórios. O backend usa Supabase PostgreSQL, Supabase Auth e uma Edge Function para administrar contas.

**Site:** [Bom Pastor](https://rmlinxic.github.io/bom-pastor-chamada/). O endereço não comprova que a versão deste checkout ou as migrações já foram publicadas.

## Desenvolvimento

Use Node.js 20 e npm; `package-lock.json` é o lockfile canônico, também usado no CI.

```bash
npm ci
cp .env.example .env
npm run dev
```

Preencha `.env` com `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`. O servidor local usa `http://localhost:8080`. Variáveis `VITE_*` aparecem no navegador: nunca inclua senha, chave `service_role`, chave secreta de servidor ou credenciais SMTP.

```bash
npm run typecheck
npm run test
npm run check
```

`check` executa lint, verificação TypeScript, testes e build. Os testes locais usam dados simulados; não demonstram que políticas, e-mails ou permissões do projeto remoto estejam corretos.

## Acesso e histórico

A **Central de pendências** fica no cartão da página inicial e em `#/pendencias`. Reúne chamadas a conferir, justificativas pendentes, documentos faltantes e decisões do ano letivo, com busca e atalhos para cada registro. Catequistas consultam seus vínculos; coordenadores consultam a própria paróquia; administradores podem filtrar paróquias. A catequese acontece todos os sábados: a central confere chamadas somente aos sábados, abre no último sábado e permite selecionar sábados anteriores do mesmo ano. As chamadas usam o cadastro ativo atual. As demais categorias mostram todas as pendências, independentemente desse sábado; decisões antigas não podem retroceder o ano de um cadastro. Consulte o [plano de evolução com dez propostas numeradas](docs/PLANO_EVOLUCAO_CATEQUESE.md).

O login usa usuário e senha, validados no servidor. A Edge Function emite uma sessão Supabase Auth ligada ao perfil ativo por `auth_user_id`; contas legadas são migradas após a validação da senha existente. Novos cadastros e alterações de senha funcionam sem envio de e-mail. A recuperação por e-mail está em espera. A autorização efetiva depende das políticas RLS aplicadas ao banco, além dos controles da interface.

No encerramento de ano, a coordenação escolhe o catequista de cada etapa/subturma. Antes das mudanças, o app inicia o download de um arquivo JSON com o ano, as turmas, os alunos, as chamadas e as missas. As presenças permanecem no banco. Os relatórios permitem abrir um arquivo histórico em modo de leitura; o arquivo guarda os nomes e as turmas da época. Guarde-o em local de acesso controlado, pois contém dados de crianças e responsáveis. A interface não consegue confirmar que o navegador salvou o download.

A justificativa pública permite escolher comunidade, etapa e nome do catequizando, sem telefone obrigatório. Por decisão do responsável, os nomes e turmas ficam disponíveis no portal; os demais dados continuam protegidos. O envio é aceito por padrão para uma falta, ou guardado até a chamada. O catequista pode recusá-lo na página de chamada, e um reenvio anônimo não desfaz essa recusa. Detalhes de permissões e validação estão no guia de segurança.

O espaço inferior das páginas considera a altura real da navegação e da barra de salvar a chamada, incluindo a área segura do celular. A rolagem reserva espaço para que os últimos itens possam aparecer acima dessas barras.

## Rematrícula das famílias

Acesse **Fazer rematrícula** na página inicial ou abra `#/rematricula`. A família seleciona etapa e nome, preenche o formulário, anexa os documentos pendentes e envia o comprovante da taxa de **R$ 100,00**. A coordenação configura o período e o pagamento no menu **Rematrículas**, confere os PDFs e decide os pedidos. Consulte o [roteiro de preparação e conferência](docs/REMATRICULA.md).

## Configuração e publicação

- [Configuração do Supabase](SUPABASE_SETUP.md): ambiente, esquema e contas.
- [Migração das contas e permissões](SUPABASE_MIGRATION.md): transição do modelo legado.
- [Implantação de segurança](docs/SECURITY_DEPLOYMENT.md): Auth, e-mail, RLS e verificações remotas.
- [Edge Function de contas](supabase/functions/account-management/README.md): ações, permissões e requisitos do servidor.

A pasta `supabase/migrations` contém alterações históricas, mas ainda não oferece um baseline completo e validado para criar um banco vazio. Não execute um reset ou todas as migrações às cegas para configurar produção.

O workflow `.github/workflows/deploy.yml` compila e publica `dist` no GitHub Pages após um push em `main` ou execução manual. Execute `npm run check` antes da publicação. Configure os secrets de Actions `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`. O deploy do site é separado das migrações SQL, da Edge Function e das configurações Auth/SMTP.
