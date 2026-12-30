import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, Download, GraduationCap, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { ETAPAS, TURMA_SUFIXOS, nomeTurma, parseTurma, proximaEtapa } from "@/lib/etapas";
import { downloadAttendanceArchive } from "@/lib/attendance-archive";
import { readAllRows } from "@/lib/query-pages";

const db = supabase as any;
type Catequista = { id: string; name: string; etapa: string | null };
type Student = { id: string; name: string; class_name: string; catequista_id: string | null; active: boolean };
type Attendance = { student_id: string; date: string; status?: string };
const EMPTY_TEACHERS: Catequista[] = [];
const EMPTY_STUDENTS: Student[] = [];

function destinationClass(className: string): string {
  const { turma } = parseTurma(className);
  return nomeTurma(proximaEtapa(className), turma);
}

export default function AnoLetivo() {
  const { user, isAdmin } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const paroquiaId = isAdmin && params.get("paroquia") ? params.get("paroquia") : user?.paroquia_id;
  const calendarYear = new Date().getFullYear();
  const [anoAtual, setAnoAtual] = useState(() => {
    const requested = params.get("ano");
    return requested && /^\d{4}$/.test(requested) && Number(requested) >= 2020 && Number(requested) <= calendarYear ? Number(requested) : calendarYear;
  });
  const yearValid = Number.isInteger(anoAtual) && anoAtual >= 2020 && anoAtual <= calendarYear;
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [confirmText, setConfirmText] = useState("");
  const [selecoes, setSelecoes] = useState<Record<string, string>>({});
  const [destinos, setDestinos] = useState<Record<string, string>>({});
  const [studentSearch, setStudentSearch] = useState("");
  const [createdClasses, setCreatedClasses] = useState<string[]>([]);
  const [newStage, setNewStage] = useState<string>(ETAPAS[0]);
  const [newSuffix, setNewSuffix] = useState("");

  const { data, isLoading, isError } = useQuery({
    queryKey: ["ano-letivo-planejamento", paroquiaId],
    queryFn: async () => {
      const [cats, students] = await Promise.all([
        readAllRows<Catequista>((from, to) => db.from("catequistas").select("id, name, etapa, paroquia_id, role, active").eq("paroquia_id", paroquiaId).eq("active", true).eq("role", "catequista").order("id").range(from, to)),
        readAllRows<Student>((from, to) => db.from("students").select("*").eq("paroquia_id", paroquiaId).order("id").range(from, to)),
      ]);
      return { catequistas: cats, students };
    },
    enabled: !!paroquiaId,
  });
  const catequistas = data?.catequistas ?? EMPTY_TEACHERS;
  const students = data?.students ?? EMPTY_STUDENTS;
  const activeStudents = students.filter((student) => student.active);
  const studentDestination = (student: Student) => destinos[`${paroquiaId}:${student.id}`] ?? destinationClass(student.class_name);
  const turmas = useMemo(() => [...new Set<string>([
    ...ETAPAS,
    ...createdClasses,
    ...catequistas.map((cat) => cat.etapa).filter((etapa): etapa is string => !!etapa),
    ...students.filter((student) => student.active).map((student) => destinos[`${paroquiaId}:${student.id}`] ?? destinationClass(student.class_name)),
  ])], [catequistas, students, destinos, paroquiaId, createdClasses]);
  const classOptions = [...new Set([...turmas, ...activeStudents.map((student) => student.class_name), ...ETAPAS.flatMap((etapa) => [etapa, ...TURMA_SUFIXOS.map((suffix) => nomeTurma(etapa, suffix))])])];
  const newClassName = nomeTurma(newStage, newSuffix.trim());
  const canCreateClass = /^[A-Z]{0,3}$/.test(newSuffix.trim()) && !turmas.includes(newClassName);
  const currentClasses = [...new Set(activeStudents.map((student) => student.class_name))];
  const moveCurrentClass = (source: string, target: string) => {
    setDestinos((previous) => ({ ...previous, ...Object.fromEntries(activeStudents.filter((student) => student.class_name === source).map((student) => [`${paroquiaId}:${student.id}`, target])) }));
  };
  const obrigatorias = new Set([...createdClasses, ...activeStudents.map(studentDestination)]);
  const atribuicoes = turmas.map((turma) => ({
    turma,
    catequistaId: selecoes[`${paroquiaId}:${turma}`] ?? catequistas.find((cat) => cat.etapa === turma)?.id ?? "",
  }));
  const selecionados = atribuicoes.map((item) => item.catequistaId).filter(Boolean);
  const duplicados = new Set(selecionados).size !== selecionados.length;
  const planoValido = yearValid && !!paroquiaId && !isLoading && !isError && catequistas.length > 0 && !duplicados && atribuicoes.every((item) =>
    (!obrigatorias.has(item.turma) || !!item.catequistaId) && (!item.catequistaId || catequistas.some((cat) => cat.id === item.catequistaId))
  );

  const processarAno = useMutation({
    mutationFn: async () => {
      if (!user || !paroquiaId || !planoValido) throw new Error("Revise as atribuições de catequistas.");
      const { data: ano, error: anoError } = await db.from("anos_catequeticos").select("encerrado_em").eq("paroquia_id", paroquiaId).eq("ano", anoAtual).maybeSingle();
      if (anoError) throw anoError;
      if (ano?.encerrado_em) throw new Error("Este ano catequético já foi encerrado.");

      // A fresh snapshot includes inactive students and the full year's records.
      const allStudents = await readAllRows<Student>((from, to) => db.from("students").select("*").eq("paroquia_id", paroquiaId).order("id").range(from, to));
      const studentIds = allStudents.map((student) => student.id);
      const start = `${anoAtual}-01-01`;
      const end = `${anoAtual}-12-31`;
      async function readYearRecords(table: "attendance" | "mass_attendance") {
        const records: Attendance[] = [];
        // Bound filter URLs as well as response pages for large parishes.
        for (let offset = 0; offset < studentIds.length; offset += 200) {
          const ids = studentIds.slice(offset, offset + 200);
          records.push(...await readAllRows<Attendance>((from, to) => db.from(table).select("*").in("student_id", ids).gte("date", start).lte("date", end).order("id").range(from, to)));
        }
        return records;
      }
      const [attendance, massAttendance] = await Promise.all([
        readYearRecords("attendance"), readYearRecords("mass_attendance"),
      ]);
      // A changed roster must be reviewed before any transition is committed.
      const plannedIds = new Set(activeStudents.map((student) => student.id));
      const freshActive = allStudents.filter((student) => student.active);
      if (freshActive.length !== plannedIds.size || freshActive.some((student) => !plannedIds.has(student.id))) {
        throw new Error("A lista de alunos mudou. Recarregue e revise o planejamento.");
      }
      const destinations = freshActive.map((student) => {
        const turma = studentDestination(student);
        const catequistaId = atribuicoes.find((item) => item.turma === turma)?.catequistaId;
        if (!catequistaId) throw new Error("Há uma turma sem catequista. Revise o planejamento.");
        return { student_id: student.id, destino_class_name: turma, destino_catequista_id: catequistaId };
      });
      // Download failure must stop the transition before any write.
      downloadAttendanceArchive({ year: anoAtual, paroquiaId, students: allStudents, catequistas, attendance, massAttendance });
      const { data: result, error } = await db.rpc("close_catechetical_year", {
        p_paroquia_id: paroquiaId, p_year: anoAtual,
        p_destinations: destinations, p_assignments: atribuicoes,
      });
      if (error) throw error;
      return result as { aptos: number; pendentes: number };
    },
    onSuccess: ({ aptos, pendentes }) => {
      toast({ title: "Ano encerrado com sucesso!", description: `${aptos} aluno(s) promovido(s). ${pendentes} aguardando decisão manual. Rematrículas de ${anoAtual + 1} abertas. Guarde o arquivo baixado.` });
      navigate(`/coordenador?ano=${anoAtual}${isAdmin && paroquiaId ? `&paroquia=${encodeURIComponent(paroquiaId)}` : ""}`);
    },
    onSettled: () => {
      for (const key of ["students", "promocoes-pendentes", "catequistas", "catequistas-paroquia", "coord-stats", "ano-letivo-planejamento", "pending-center", "rematricula-campaign", "rematricula-queue", "public-rematricula", "public-rematricula-classes", "public-rematricula-students", "rematricula-campaign-preferred", "parish-rematricula-year"]) qc.invalidateQueries({ queryKey: [key] });
    },
    onError: (error) => {
      toast({ title: "Não foi possível concluir o encerramento.", description: error instanceof Error ? error.message : "O encerramento não foi concluído. Recarregue os dados e tente novamente.", variant: "destructive" });
    },
  });
  const processing = processarAno.isPending;

  return (
    <div>
      <PageHeader title="Encerramento de Ano" subtitle={yearValid ? `${anoAtual} → ${anoAtual + 1}` : "Selecione o ano do encerramento"} />
      <div className="px-4 space-y-4">
        <p className="text-center text-sm text-muted-foreground">Passo {step} de 3</p>
        {step === 1 && <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-5 space-y-4">
          <p className="flex gap-2 font-bold text-destructive"><AlertTriangle className="h-5 w-5" />Encerrar o ano e preparar o próximo</p>
          <ul className="text-sm text-muted-foreground space-y-1 list-disc pl-5">
            <li>Alunos aptos avançam de etapa; os demais aguardam decisão manual.</li>
            <li>Você revisa a turma de destino de cada aluno e escolhe os responsáveis por etapa e subturma.</li>
            <li>O encerramento abre as rematrículas de {anoAtual + 1}. Os responsáveis confirmam a continuidade; os catequistas conferem documentos, e a coordenação confere o pagamento.</li>
            <li>Um arquivo do ano será baixado antes das mudanças. Guarde-o para consultar as turmas antigas.</li>
            <li>As chamadas e presenças nas missas permanecem no banco.</li>
            <li>As mudanças de turma não podem ser desfeitas automaticamente.</li>
          </ul>
          <label className="block text-sm font-medium">Ano que será encerrado
            <Input aria-label="Ano que será encerrado" type="number" min={2020} max={calendarYear} value={Number.isNaN(anoAtual) ? "" : anoAtual} onChange={(event) => setAnoAtual(event.target.value === "" ? Number.NaN : Number(event.target.value))} className="mt-2" />
          </label>
          <p className="text-xs text-muted-foreground">Confira o ano, especialmente se o encerramento estiver sendo feito em janeiro. A rematrícula será aberta para o ano seguinte.</p>
          {!yearValid && <p role="alert" className="text-sm text-destructive">Informe um ano entre 2020 e {calendarYear}.</p>}
          <label className="block text-sm font-medium">Digite CONFIRMAR para prosseguir:
            <Input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder="CONFIRMAR" className="mt-2 font-mono" />
          </label>
          <div className="flex gap-3"><Button variant="outline" className="flex-1" onClick={() => navigate("/coordenador")}>Cancelar</Button><Button className="flex-1" disabled={confirmText !== "CONFIRMAR" || !yearValid} onClick={() => setStep(2)}>Prosseguir<ArrowRight className="h-4 w-4 ml-1" /></Button></div>
        </div>}
        {step === 2 && <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2 items-start">
            <div className="rounded-lg border border-border bg-card p-4 space-y-4">
              <p className="font-bold">Turmas atuais · {anoAtual}</p>
              <p className="text-sm text-muted-foreground">Escolha uma turma futura para mover todos os alunos da turma atual. Depois, ajuste os destinos individuais abaixo.</p>
              {currentClasses.map((turma) => {
                const members = activeStudents.filter((student) => student.class_name === turma);
                const targets = [...new Set(members.map(studentDestination))];
                const teachers = [...new Set(members.map((student) => catequistas.find((cat) => cat.id === student.catequista_id)?.name).filter(Boolean))];
                return <div key={turma} className="border-t border-border pt-3 space-y-2">
                  <p className="text-sm font-semibold">{turma} · {members.length} aluno(s)</p>
                  <p className="text-xs text-muted-foreground">Catequista atual: {teachers.join(", ") || "Sem catequista ativo"}</p>
                  <Select value={targets.length === 1 ? targets[0] : "__individual__"} onValueChange={(value) => { if (value !== "__individual__") moveCurrentClass(turma, value); }}>
                    <SelectTrigger aria-label={`Destino de toda a turma ${turma}`}><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="__individual__" disabled>Destinos individuais</SelectItem>{turmas.map((target) => <SelectItem key={target} value={target}>{target}</SelectItem>)}</SelectContent>
                  </Select>
                </div>;
              })}
              {!isLoading && currentClasses.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma turma com alunos ativos.</p>}
            </div>
          <div className="rounded-lg border border-border bg-card p-4 space-y-4">
            <p className="flex gap-2 font-bold"><GraduationCap className="h-5 w-5 text-primary" />Turmas futuras · {anoAtual + 1}</p>
            <div className="rounded-md border border-border p-3 space-y-3">
              <p className="text-sm font-semibold">Criar turma futura</p>
              <Select value={newStage} onValueChange={setNewStage}>
                <SelectTrigger aria-label="Etapa da nova turma"><SelectValue /></SelectTrigger>
                <SelectContent>{ETAPAS.map((etapa) => <SelectItem key={etapa} value={etapa}>{etapa}</SelectItem>)}</SelectContent>
              </Select>
              <Input aria-label="Letra da nova turma (opcional)" placeholder="Letra opcional: A, B, AA…" maxLength={3} value={newSuffix} onChange={(event) => setNewSuffix(event.target.value.toUpperCase())} />
              <p className="text-xs text-muted-foreground">Nome: {newClassName}. As turmas sugeridas já aparecem abaixo. Escolha um responsável após criar.</p>
              <Button type="button" variant="outline" disabled={!canCreateClass || isLoading || isError} onClick={() => { setCreatedClasses((previous) => [...previous, newClassName]); setNewSuffix(""); }}>Criar turma</Button>
            </div>
            <p className="text-sm text-muted-foreground">A atribuição atual é uma sugestão. Escolha quem permanece ou assume cada turma. Cada catequista pode assumir uma turma.</p>
            {isLoading ? <Loader2 className="h-5 w-5 animate-spin mx-auto" /> : isError ? <p role="alert" className="text-sm text-destructive">Não foi possível carregar o planejamento. Recarregue a página.</p> : catequistas.length === 0 ? <p>Nenhum catequista ativo encontrado.</p> : atribuicoes.map((item) => <div key={item.turma} className="space-y-2">
              <p id={`turma-${turmas.indexOf(item.turma)}`} className="text-sm font-semibold">{item.turma}{obrigatorias.has(item.turma) ? " *" : ""}</p>
              <Select value={item.catequistaId || "__none__"} onValueChange={(value) => setSelecoes((previous) => ({ ...previous, [`${paroquiaId}:${item.turma}`]: value === "__none__" ? "" : value }))}>
                <SelectTrigger aria-labelledby={`turma-${turmas.indexOf(item.turma)}`}><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="__none__">Sem catequista</SelectItem>{catequistas.map((cat) => <SelectItem key={cat.id} value={cat.id}>{cat.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>)}
            <p className="text-xs text-muted-foreground">* Escolha um catequista para cada turma criada ou que receberá alunos.</p>
            {duplicados && <p role="alert" className="text-sm text-destructive">O mesmo catequista está em mais de uma turma. Ajuste as escolhas.</p>}
          </div>
          </div>
          {!isLoading && !isError && <div className="rounded-lg border border-border bg-card p-4 space-y-4">
            <p className="font-bold">Turma de destino de cada aluno</p>
            <p className="text-sm text-muted-foreground">A próxima etapa é sugerida. Ajuste cada aluno, inclusive para permanecer na etapa atual. O catequista será o responsável escolhido para a turma de destino. Alunos com pendências continuam aguardando decisão manual.</p>
            <Input aria-label="Buscar aluno no planejamento" placeholder="Buscar aluno ou turma atual" value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} />
            {activeStudents.filter((student) => `${student.name} ${student.class_name}`.toLocaleLowerCase().includes(studentSearch.toLocaleLowerCase())).map((student) => {
              const destination = studentDestination(student);
              const teacher = catequistas.find((cat) => cat.id === atribuicoes.find((item) => item.turma === destination)?.catequistaId);
              return <div key={student.id} className="space-y-2 border-t border-border pt-3">
                <p className="text-sm font-semibold">{student.name}</p>
                <p className="text-xs text-muted-foreground">Atual: {student.class_name}</p>
                <Select value={destination} onValueChange={(value) => setDestinos((previous) => ({ ...previous, [`${paroquiaId}:${student.id}`]: value }))}>
                  <SelectTrigger aria-label={`Turma de destino de ${student.name}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{classOptions.map((turma) => <SelectItem key={turma} value={turma}>{turma}</SelectItem>)}</SelectContent>
                </Select>
                <p className={`text-xs ${teacher ? "text-muted-foreground" : "text-destructive"}`}>Catequista de destino: {teacher?.name ?? "Escolha o responsável da turma acima"}</p>
              </div>;
            })}
            {activeStudents.length === 0 && <p className="text-sm text-muted-foreground">Nenhum aluno ativo para planejar.</p>}
          </div>}
          <div className="flex gap-3"><Button variant="outline" className="flex-1" onClick={() => setStep(1)}>Voltar</Button><Button className="flex-1" disabled={!planoValido} onClick={() => setStep(3)}>Revisar<ArrowRight className="h-4 w-4 ml-1" /></Button></div>
        </div>}
        {step === 3 && <div className="space-y-4">
          <div className="rounded-lg border border-border bg-card p-4 space-y-3">
            <p className="font-bold">Confirmar responsáveis por turma</p>
            {atribuicoes.map((item) => <p key={item.turma} className="text-sm"><strong>{item.turma}</strong>: {catequistas.find((cat) => cat.id === item.catequistaId)?.name ?? "Sem catequista"}</p>)}
            <p className="font-semibold pt-2">Destinos dos alunos ({activeStudents.length})</p>
            {activeStudents.map((student) => <p key={student.id} className="text-sm"><strong>{student.name}</strong>: {student.class_name} → {studentDestination(student)}</p>)}
            <p className="text-sm text-muted-foreground">As rematrículas de {anoAtual + 1} serão abertas junto com o encerramento. A confirmação de continuidade e as conferências de documentos e pagamento ficam pendentes para o novo ano.</p>
            <p className="text-sm text-muted-foreground">Ao confirmar, será baixado o arquivo de {anoAtual} com alunos, turmas, chamadas e missas. Os dados históricos permanecem no banco.</p>
          </div>
          <div className="flex gap-3"><Button variant="outline" className="flex-1" disabled={processing} onClick={() => setStep(2)}>Voltar</Button><Button className="flex-1" onClick={() => processarAno.mutate()} disabled={processing || !planoValido}>{processing ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}{processing ? "Processando..." : "Baixar arquivo e Encerrar Ano"}</Button></div>
        </div>}
      </div>
    </div>
  );
}
