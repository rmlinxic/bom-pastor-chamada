# Rematrícula da catequese

## Preparação da campanha

1. Valide a migração [20261229120000_rematricula.sql](../supabase/migrations/20261229120000_rematricula.sql) em um ambiente com o esquema atual da catequese, Supabase Auth, Storage e as migrações de acesso autenticado e de seleção pública já aplicadas.
2. Acesse **Rematrículas** como coordenação. Selecione o ano e registre as instruções de pagamento da paróquia. O portal informa a taxa fixa de **R$ 100,00**. Ao abrir uma campanha, o envio da campanha anterior da mesma paróquia é encerrado.
3. Confira o inventário de cada catequizando. Marque **Conferido** quando o documento aplicável estiver no acervo e **Pendente** quando tiver confirmado a falta. Um documento sem conferência precisa passar pelo inventário antes de a família enviar a rematrícula.
4. O encerramento do ano abre a campanha do ano seguinte. A coordenação também pode abrir ou fechar a campanha a qualquer momento pelo menu **Rematrículas**. Use **Liberar rematrículas** para antecipar a abertura antes do encerramento. Compartilhe o endereço do portal `/#/rematricula`, respeitando o caminho base do site. Teste em janela anônima antes de divulgar.

## Atendimento e aprovação

No encerramento, a coordenação começa com um planejamento vazio. Para cada turma futura, escolhe o catequista e marca as turmas atuais que continuarão nela. Também pode ajustar o destino de cada catequizando. A família continua selecionando a turma de referência registrada antes do encerramento. O arquivo de histórico é baixado antes da confirmação no banco. A troca de turma, o vínculo do catequista e a abertura da campanha fazem parte da mesma transação.

A situação da matrícula é registrada no próprio cadastro usado pela chamada, com o ano correspondente. Os catequistas podem consultar a situação dos seus catequizandos, e a coordenação pode registrar as matrículas regularizadas diretamente. Uma matrícula em dia ou um pedido já recebido impede um novo envio para o mesmo ano.

A família seleciona etapa e catequizando pelo nome. O portal mostra a situação dos documentos exigidos para a etapa e coleta os PDFs pendentes e o comprovante de pagamento. No Pix, a família usa a descrição pronta do formulário com o nome e a etapa do catequizando. A coordenação consulta o formulário e os anexos na fila **Rematrículas**. Confira a correspondência com o cadastro e a validade dos documentos antes de aprovar.

A seleção por nome não verifica a identidade de quem preenche o formulário. Enquanto a campanha estiver aberta, quem selecionar um catequizando consegue consultar os estados dos documentos exigidos. PDFs, comprovantes, formulários enviados, contatos e decisões ficam disponíveis à equipe autorizada. O pagamento é conferido pela coordenação com base no comprovante.

Para preparar a importação dos scans, mantenha em local restrito uma relação com o identificador do cadastro, a paróquia, a etapa, o tipo de documento e o resultado da conferência. Registre homônimos e arquivos ilegíveis para checagem manual. Uma caixa antiga desmarcada não comprova ausência no acervo. O inventário novo não presume os resultados antes da conferência.

## Proteção do envio público

O envio usa um campo de detecção de preenchimento automatizado, limites por catequizando e por paróquia, e uma autorização temporária para cada conjunto de PDFs. A autorização expira após duas horas e só permite enviar ao rascunho correspondente. Cada catequizando pode ter um único pedido pendente ou aprovado por ano. Após a devolução, a família pode enviar um novo pedido.

O navegador e o servidor verificam tamanho e tipo de arquivo, e a tela de conferência valida o cabeçalho do PDF antes do download. A coordenação confere o conteúdo. Para remover rascunhos expirados em manutenção, exclua primeiro seus objetos pela API do Storage com autorização administrativa. Preserve os arquivos vinculados a solicitações enviadas e o histórico de decisões.

## Verificação do ambiente

- **Portal público.** Confira a seleção por etapa e nome, os estados de inventário, o valor de R$ 100,00, o bloqueio sem comprovante e o envio de um exemplo fictício com todos os PDFs necessários.
- **Coordenação.** Confira a fila, a abertura de PDFs, a aprovação após a conferência de todos os anexos e o isolamento entre paróquias. Valide também a devolução para correção.
- **Storage.** Confira o bucket privado `rematricula-private`, o limite de 10 MB por PDF e a impossibilidade de ler ou listar anexos pelo portal público. Valide o envio diretamente no ambiente de teste, pois os testes SQL simulam os metadados de objetos e não executam o serviço Storage.
- **Publicação.** O GitHub Pages e a migração do Supabase são implantados separadamente. Mantenha a campanha fechada enquanto os testes e a preparação do inventário estiverem em andamento.

## Pontos da revisão do app e do banco

- O histórico do repositório pressupõe um esquema existente. Para validar migrações do zero, ainda é necessário consolidar um esquema inicial completo.
- O encerramento usa uma transação para aplicar as atribuições, registrar as decisões pendentes e abrir a campanha do próximo ano. A aprovação da rematrícula grava a situação no cadastro do catequizando.
- A justificativa pública já divulga nomes e turmas por comunidade. A rematrícula reaproveita essa seleção e acrescenta os estados do inventário durante a campanha.
- O React Router foi atualizado para 7.18.5. A auditoria npm das dependências de produção passou sem alertas.
