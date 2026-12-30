import { useState } from "react";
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
import { ETAPAS, nomeTurma } from "@/lib/etapas";
import { downloadAttendanceArchive } from "@/lib/attendance-archive";
import { readAllRows } from "@/lib/query-pages";

const db = supabase as any;
type Catequista = { id: string; name: string; etapa: string | null };
type Student = { id: string; name: string; class_name: string; catequista_id: string | null; active: boolean };
type Attendance = { student_id: string; date: string; status?: string };
const EMPTY_TEACHERS: Catequista[] = [];
const EMPTY_STUDENTS: Student[] = [];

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
  const [turmasDeOrigem, setTurmasDeOrigem] = useState(() => new Map<string, string>());
  const [destinos, setDestinos] = useState<Record<string, string>>({});
  const [studentSearch, setStudentSearch] = useState("");
  const [createdClasses, setCreatedClasses] = useState<string[]>([]);
  const [newStage, setNewStage] = useState("");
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
  const studentDestination = (student: Student) => destinos[student.id] || turmasDeOrigem.get(student.class_name) || "";
  const newClassName = newStage ? nomeTurma(newStage, newSuffix.trim()) : "";
  const canCreateClass = !!newClassName && /^[A-Z]{0,3}$/.test(newSuffix.trim()) && !createdClasses.includes(newClassName);
  const currentClasses = [...new Set(activeStudents.map((student) => student.class_name))].sort();
  const atribuicoes = createdClasses.map((turma) => ({ turma, catequistaId: selecoes[turma] ?? "" }));
  const selecionados = atribuicoes.map((item) => item.catequistaId).filter(Boolean);
  const duplicados = new Set(selecionados).size !== selecionados.length;
  const semDestino = activeStudents.filter((student) => !createdClasses.includes(studentDestination(student))).length;
  const planoValido = yearValid && !!paroquiaId && !isLoading && !isError && createdClasses.length > 0 &&
    !duplicados && semDestino === 0 && atribuicoes.every((item) => catequistas.some((cat) => cat.id === item.catequistaId));

  function removeClass(turma: string) {
    setCreatedClasses((previous) => previous.filter((value) => value !== turma));
    setSelecoes((previous) => Object.fromEntries(Object.entries(previous).filter(([value]) => value !== turma)));
    setTurmasDeOrigem((previous) => new Map([...previous].filter(([, value]) => value !== turma)));
    setDestinos((previous) => Object.fromEntries(Object.entries(previous).filter(([, value]) => value !== turma)));
  }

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
      const plannedClasses = new Map(activeStudents.map((student) => [student.id, student.class_name]));
      const freshActive = allStudents.filter((student) => student.active);
      if (freshActive.length !== plannedClasses.size || freshActive.some((student) => plannedClasses.get(student.id) !== student.class_name)) {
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
      toast({ title: "Ano encerrado com sucesso!", description: `${aptos} aluno(s) encaminhado(s) às turmas planejadas. ${pendentes} aguardando decisão manual. Rematrículas de ${anoAtual + 1} abertas. Guarde o arquivo baixado.` });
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
            <li>Alunos aptos seguem para as turmas escolhidas. Os demais aguardam decisão manual.</li>
            <li>Você cria as turmas futuras, escolhe seus catequistas e marca as turmas atuais que continuarão em cada uma.</li>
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
          <section className="rounded-lg border bg-card p-4 space-y-3" aria-labelledby="future-class-title">
            <h2 id="future-class-title" className="flex gap-2 font-bold"><GraduationCap className="h-5 w-5 text-primary" />Turmas de {anoAtual + 1}</h2>
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Select value={newStage} onValueChange={setNewStage}>
                <SelectTrigger aria-label="Etapa da nova turma"><SelectValue placeholder="Selecione a etapa" /></SelectTrigger>
                <SelectContent>{ETAPAS.map((etapa) => <SelectItem key={etapa} value={etapa}>{etapa}</SelectItem>)}</SelectContent>
              </Select>
              <Input aria-label="Letra da nova turma (opcional)" placeholder="Letra opcional (A, B…)" maxLength={3} value={newSuffix} onChange={(event) => setNewSuffix(event.target.value.toUpperCase())} />
              <Button type="button" disabled={!canCreateClass || isLoading || isError} onClick={() => {
                setCreatedClasses((previous) => [...previous, newClassName]);
                setNewStage("");
                setNewSuffix("");
              }}>Criar turma</Button>
            </div>
            {isLoading && <p role="status" className="text-sm">Carregando turmas atuais...</p>}
            {isError && <p role="alert" className="text-sm text-destructive">Não foi possível carregar o planejamento.</p>}
            {!isLoading && !isError && !createdClasses.length && <p className="text-sm text-muted-foreground">Nenhuma turma futura criada.</p>}
          </section>
          {atribuicoes.map(({ turma, catequistaId }) => {
            const assigned = activeStudents.filter((student) => studentDestination(student) === turma).length;
            return (
              <section key={turma} className="rounded-lg border bg-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div><h3 className="font-semibold">{turma}</h3><p className="text-sm text-muted-foreground">{assigned} aluno(s) no planejamento</p></div>
                  <Button type="button" size="sm" variant="ghost" onClick={() => removeClass(turma)} aria-label={`Remover ${turma}`}>Remover</Button>
                </div>
                <Select value={catequistaId || "__none__"} onValueChange={(value) => setSelecoes((previous) => ({ ...previous, [turma]: value === "__none__" ? "" : value }))}>
                  <SelectTrigger aria-label={`Catequista de ${turma}`}><SelectValue placeholder="Escolha o catequista" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Escolha o catequista</SelectItem>
                    {catequistas.map((cat) => <SelectItem key={cat.id} value={cat.id} disabled={atribuicoes.some((item) => item.turma !== turma && item.catequistaId === cat.id)}>{cat.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {catequistas.length === 0 && <p className="text-sm text-muted-foreground">Nenhum catequista ativo encontrado.</p>}
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium">Continuação das turmas atuais</legend>
                  {currentClasses.map((origem) => {
                    const target = turmasDeOrigem.get(origem);
                    const locked = !!target && target !== turma;
                    return (
                      <label key={origem} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={target === turma} disabled={locked} onChange={(event) => {
                          const checked = event.target.checked;
                          setTurmasDeOrigem((previous) => {
                            const next = new Map(previous);
                            if (checked) next.set(origem, turma);
                            else next.delete(origem);
                            return next;
                          });
                        }} />
                        {origem}{locked && <span className="text-xs text-muted-foreground">→ {target}</span>}
                      </label>
                    );
                  })}
                </fieldset>
              </section>
            );
          })}
          {!!createdClasses.length && !!activeStudents.length && (
            <details className="rounded-lg border bg-card p-4">
              <summary className="cursor-pointer text-sm font-semibold">Ajustar destino de alunos individualmente</summary>
              <div className="mt-3 space-y-3">
                <Input aria-label="Buscar aluno no planejamento" placeholder="Buscar aluno ou turma atual" value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} />
                {activeStudents.filter((student) => `${student.name} ${student.class_name}`.toLocaleLowerCase().includes(studentSearch.toLocaleLowerCase())).map((student) => (
                  <div key={student.id} className="space-y-1 border-t pt-2">
                    <p className="text-sm font-medium">{student.name} · {student.class_name}</p>
                    <Select value={destinos[student.id] || "__group__"} onValueChange={(value) => setDestinos((previous) => ({ ...previous, [student.id]: value === "__group__" ? "" : value }))}>
                      <SelectTrigger aria-label={`Turma de destino de ${student.name}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__group__">Seguir turma atual{turmasDeOrigem.get(student.class_name) ? ` → ${turmasDeOrigem.get(student.class_name)}` : ""}</SelectItem>
                        {createdClasses.map((turma) => <SelectItem key={turma} value={turma}>{turma}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </details>
          )}
          {!!createdClasses.length && semDestino > 0 && <p role="status" className="text-sm text-muted-foreground">{semDestino} aluno(s) ainda sem turma futura.</p>}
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
