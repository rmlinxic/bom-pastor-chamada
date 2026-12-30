import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Clock3, Copy, FileCheck2, FileUp, LoaderCircle, ReceiptText, UserRound } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useParoquias } from "@/hooks/useParoquias";
import { publicJustificationStages, publicJustificationStudentsForStage } from "@/hooks/usePublicJustificationSelection";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

const db = supabase as any;
const BUCKET = "rematricula-private";
const RECEIPT_KEY = "comprovante_pagamento";
type DocStatus = "unknown" | "verified" | "missing";
type Rematricula = {
  student_id: string; name: string; class_name: string; paroquia_id: string; year: number;
  registration_status?: "available" | "submitted" | "registered";
  payment_instructions: string | null; fee_cents: number; documents: { key: string; status: DocStatus }[];
};
type UploadTicket = { id: string; upload_token: string };
type UploadSession = UploadTicket & { scope: string };
const DOC_LABELS: Record<string, string> = {
  batismo: "Certidão de batismo", endereco: "Comprovante de endereço",
  crisma_padrinho: "Documento do padrinho ou madrinha de crisma",
  primeira_comunhao: "Comprovante da primeira comunhão",
};
async function isPdf(file: File) {
  if (file.type && file.type !== "application/pdf") return false;
  if (!file.name.toLowerCase().endsWith(".pdf")) return false;
  const header = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Não foi possível ler o arquivo."));
    reader.readAsText(file.slice(0, 5));
  });
  return header === "%PDF-";
}

function publicQueryKey(studentId: string) { return ["public-rematricula", studentId]; }
async function getPublicRematricula(studentId: string): Promise<Rematricula | null> {
  const { data, error } = await db.rpc("get_public_rematricula", { p_student_id: studentId, p_year: null });
  if (error) throw error;
  const rows = Array.isArray(data) ? [...data].sort((a, b) => Number(b.year ?? 0) - Number(a.year ?? 0)) : [];
  return (rows[0] ?? null) as Rematricula | null;
}

export default function Rematricula() {
  const parishesQuery = useParoquias();
  const [parishId, setParishId] = useState("");
  const [stage, setStage] = useState("");
  const [studentId, setStudentId] = useState("");
  const classesQuery = useQuery({
    queryKey: ["public-rematricula-classes", parishId],
    enabled: !!parishId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_public_rematricula_classes", { p_paroquia_id: parishId });
      if (error) throw error;
      return (data ?? []) as { class_name: string }[];
    },
  });
  const studentsQuery = useQuery({
    queryKey: ["public-rematricula-students", parishId, stage],
    enabled: !!parishId && !!stage,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_public_rematricula_students", { p_paroquia_id: parishId, p_class_name: stage });
      if (error) throw error;
      return (data ?? []) as { id: string; name: string; class_name: string }[];
    },
  });
  const stages = useMemo(() => publicJustificationStages(classesQuery.data ?? []), [classesQuery.data]);
  const students = useMemo(() => publicJustificationStudentsForStage(studentsQuery.data ?? [], stage), [studentsQuery.data, stage]);
  const selectedStudent = students.find((item) => item.id === studentId);
  const sameNameInClass = !!selectedStudent && students.filter((item) => item.class_name === selectedStudent.class_name && item.name.trim().toLocaleLowerCase("pt-BR") === selectedStudent.name.trim().toLocaleLowerCase("pt-BR")).length > 1;
  const infoQuery = useQuery({ queryKey: publicQueryKey(studentId), queryFn: () => getPublicRematricula(studentId), enabled: !!studentId });
  const info = infoQuery.data;
  const registrationStatus = info?.registration_status ?? "available";
  const [parentName, setParentName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [consent, setConsent] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const [uploadSession, setUploadSession] = useState<UploadSession | null>(null);
  const [uploaded, setUploaded] = useState<Record<string, true>>({});
  const uploading = useRef(false);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const unknownDocs = (info?.documents ?? []).filter((doc) => doc.status === "unknown");
  const missingDocs = (info?.documents ?? []).filter((doc) => doc.status === "missing");
  const scope = info ? `${info.student_id}:${info.year}` : "";
  const uploadKey = (key: string) => `${scope}:${key}`;
  const missingUploads = missingDocs.filter((doc) => !uploaded[uploadKey(doc.key)]);
  const receiptNeedsUpload = !uploaded[uploadKey(RECEIPT_KEY)];
  const instructionsReady = !!info?.payment_instructions?.trim();
  const pixDescription = info ? `Taxa de rematrícula de ${info.name} - ${info.class_name}` : "";

  async function copyPixDescription() {
    try {
      await navigator.clipboard.writeText(pixDescription);
      toast.success("Descrição do Pix copiada.");
    } catch {
      toast.error("Selecione o texto da descrição para copiá-lo.");
    }
  }

  useEffect(() => {
    setParentName(""); setPhone(""); setAddress(""); setNotes(""); setConsent(false); setHoneypot(""); setUploadSession(null); setUploaded({}); setSubmitted(false); setRequestId(null);
  }, [studentId]);

  useEffect(() => {
    const activeParishes = (parishesQuery.data ?? []).filter((item) => item.ativa);
    if (!parishId && activeParishes.length === 1) setParishId(activeParishes[0].id);
  }, [parishId, parishesQuery.data]);

  const beginUpload = async (replace = false): Promise<UploadSession> => {
    if (!replace && uploadSession?.scope === scope) return uploadSession;
    if (!info) throw new Error("Selecione o catequizando para continuar.");
    const { data, error } = await db.rpc("begin_public_rematricula", {
      p_student_id: info.student_id,
      p_year: info.year,
      p_trap: honeypot,
    });
    if (error) throw new Error(error.message);
    const ticket = data as UploadTicket | null;
    if (!ticket?.id || !ticket.upload_token) {
      throw new Error("Não foi possível iniciar a rematrícula.");
    }
    const session = { ...ticket, scope };
    setUploadSession(session);
    return session;
  };

  const onUpload = async (key: string, file?: File) => {
    if (!file || submitted || uploading.current || submit.isPending || sameNameInClass || unknownDocs.length > 0) return;
    uploading.current = true;
    setUploadingKey(key);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("O PDF deve ter até 10 MB.");
      if (!(await isPdf(file))) throw new Error("Selecione um arquivo PDF válido.");

      const replace = !!uploaded[uploadKey(key)];
      const session = await beginUpload(replace);
      if (replace) {
        setUploaded({});
        toast.info("Reanexe os outros PDFs a esta versão do pedido.");
      }
      const path = `${session.id}/${session.upload_token}/${key}.pdf`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, file, {
        contentType: "application/pdf",
        cacheControl: "0",
        upsert: false,
      });
      if (error) throw error;
      setUploaded((current) => ({ ...current, [uploadKey(key)]: true }));
      toast.success("PDF anexado à solicitação.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível enviar o PDF.");
    } finally {
      uploading.current = false;
      setUploadingKey(null);
    }
  };

  const submit = useMutation({
    mutationFn: async () => {
      if (!info) throw new Error("Selecione o catequizando.");
      if (registrationStatus !== "available") throw new Error("Já existe uma rematrícula para este catequizando.");
      if (sameNameInClass) throw new Error("Há nomes iguais nesta turma. Confirme o cadastro correto com a coordenação antes de enviar.");
      if (unknownDocs.length) throw new Error("Aguarde a coordenação conferir o inventário de documentos.");
      if (missingUploads.length || receiptNeedsUpload) throw new Error("Anexe os documentos pendentes e o comprovante da taxa.");
      if (!parentName.trim() || !phone.trim()) throw new Error("Informe o nome do responsável e o telefone.");
      if (!consent) throw new Error("Confirme os dados e documentos antes de enviar.");
      if (!instructionsReady) throw new Error("As instruções de pagamento ainda não foram configuradas.");
      const session = await beginUpload();
      const formData = { parent_name: parentName.trim(), phone: phone.trim(), address: address.trim(), notes: notes.trim(), consent };
      const { error } = await db.rpc("submit_public_rematricula", { p_request_id: session.id, p_upload_token: session.upload_token, p_form_data: formData });
      if (error) throw error;
      return session.id;
    },
    onSuccess: (id) => { setRequestId(id); setSubmitted(true); toast.success("Pedido de rematrícula enviado."); },
    onError: (error: Error) => toast.error(error.message || "Não foi possível enviar o pedido."),
  });

  const renderUpload = (key: string, label: string, required = false) => <div key={key} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
    <div><p className="text-sm font-semibold">{label}{required && <span className="ml-1 text-destructive">*</span>}</p><p className="mt-1 text-xs text-muted-foreground">{uploaded[uploadKey(key)] ? "PDF anexado" : "PDF até 10 MB"}</p></div>
    {!submitted && <Label htmlFor={`file-${key}`} className="inline-flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-input px-3 text-sm font-semibold hover:bg-muted">{uploadingKey === key ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}{uploaded[uploadKey(key)] ? "Substituir PDF" : "Enviar PDF"}<Input id={`file-${key}`} type="file" accept="application/pdf,.pdf" className="sr-only" disabled={uploadingKey !== null || submit.isPending || sameNameInClass || unknownDocs.length > 0 || !instructionsReady} onChange={(event) => { void onUpload(key, event.target.files?.[0]); event.currentTarget.value = ""; }} /></Label>}
  </div>;

  return <div className="public-shell min-h-screen px-4 py-5 sm:py-10"><div className="mx-auto max-w-2xl rounded-2xl border border-border bg-card/95 p-4 shadow-xl sm:p-7">
    <PageHeader title="Rematrícula" subtitle="Selecione o catequizando, confira os documentos e envie o pedido." />
    {submitted ? <Card className="mt-2"><CardContent className="flex items-start gap-3 pt-6"><CheckCircle2 className="mt-0.5 h-6 w-6 text-emerald-700" /><div><p className="font-semibold">Pedido recebido para conferência</p><p className="mt-1 text-sm text-muted-foreground">Protocolo <strong>{requestId?.slice(0, 8)}</strong>. Aguarde a aprovação da coordenação.</p><Button type="button" variant="outline" className="mt-4" onClick={() => setStudentId("")}>Fazer outra rematrícula</Button></div></CardContent></Card> : <div className="space-y-4">
      <input aria-hidden="true" tabIndex={-1} autoComplete="off" name="website" value={honeypot} onChange={(event) => setHoneypot(event.target.value)} className="pointer-events-none absolute -left-[10000px] h-px w-px opacity-0" />
      <Card><CardHeader className="pb-3"><CardTitle className="text-lg">Catequizando</CardTitle><CardDescription>Escolha a comunidade, etapa e nome.</CardDescription></CardHeader><CardContent className="space-y-3">
        <div className="space-y-1.5"><Label htmlFor="rematricula-parish">Comunidade / paróquia</Label><Select value={parishId} onValueChange={(value) => { setParishId(value); setStage(""); setStudentId(""); }} disabled={parishesQuery.isLoading || parishesQuery.isError || uploadingKey !== null || submit.isPending}><SelectTrigger id="rematricula-parish"><SelectValue placeholder={parishesQuery.isLoading ? "Carregando comunidades…" : "Selecione a comunidade"} /></SelectTrigger><SelectContent>{(parishesQuery.data ?? []).filter((item) => item.ativa).map((item) => <SelectItem key={item.id} value={item.id}>{item.nome}</SelectItem>)}</SelectContent></Select>{parishesQuery.isError && <p role="alert" className="text-sm text-destructive">Não foi possível carregar as comunidades.</p>}</div>
        <div className="space-y-1.5"><Label htmlFor="rematricula-stage">Etapa</Label><Select value={stage} onValueChange={(value) => { setStage(value); setStudentId(""); }} disabled={!parishId || classesQuery.isLoading || uploadingKey !== null || submit.isPending}><SelectTrigger id="rematricula-stage"><SelectValue placeholder={!parishId ? "Selecione a comunidade primeiro" : "Selecione a etapa"} /></SelectTrigger><SelectContent>{stages.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>
        <div className="space-y-1.5"><Label htmlFor="rematricula-student">Nome do catequizando</Label><Select value={studentId} onValueChange={setStudentId} disabled={!stage || studentsQuery.isLoading || uploadingKey !== null || submit.isPending}><SelectTrigger id="rematricula-student"><SelectValue placeholder={!stage ? "Selecione a etapa primeiro" : "Selecione o nome"} /></SelectTrigger><SelectContent>{students.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}{item.class_name !== stage ? ` · ${item.class_name}` : ""}</SelectItem>)}</SelectContent></Select>{sameNameInClass && <p className="text-xs text-amber-800" role="note">Há catequizandos com este mesmo nome nesta turma. Confirme com a coordenação antes de continuar.</p>}</div>
        {parishId && classesQuery.isSuccess && stages.length === 0 && <p role="status" className="text-sm text-muted-foreground">As rematrículas ainda não estão abertas nesta comunidade.</p>}
        {(classesQuery.isError || studentsQuery.isError) && <p role="alert" className="text-sm text-destructive">Não foi possível consultar as turmas. Tente novamente.</p>}
      </CardContent></Card>

      {studentId && <>{infoQuery.isLoading ? <p className="text-sm text-muted-foreground" role="status">Carregando dados da rematrícula…</p> : infoQuery.isError ? <Card><CardContent className="pt-6 text-sm text-destructive" role="alert">Não foi possível consultar a rematrícula. Tente novamente.</CardContent></Card> : !info ? <Card><CardContent className="pt-6 text-sm text-muted-foreground">A campanha de rematrícula não está aberta para este catequizando.</CardContent></Card> : registrationStatus !== "available" ? (
        <Card><CardContent className="space-y-2 pt-6" role="status">
          <p className="font-semibold">{registrationStatus === "registered" ? "Matrícula em dia" : "Rematrícula aguardando aprovação"}</p>
          <p className="text-sm text-muted-foreground">{info.name} · {info.class_name} · {info.year}</p>
        </CardContent></Card>
      ) : <>
        <Card><CardHeader className="pb-3"><CardTitle className="text-xl">{info.name}</CardTitle><CardDescription>{info.class_name} · Ano catequético {info.year}</CardDescription></CardHeader></Card>
        <Card><CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-lg"><UserRound className="h-5 w-5" /> Dados do responsável</CardTitle><CardDescription>Informe os dados de contato para este pedido.</CardDescription></CardHeader><CardContent className="space-y-4"><div className="space-y-1.5"><Label htmlFor="parent-name">Nome do responsável</Label><Input id="parent-name" value={parentName} onChange={(event) => setParentName(event.target.value)} maxLength={120} required /></div><div className="space-y-1.5"><Label htmlFor="parent-phone">Telefone para contato</Label><Input id="parent-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={40} inputMode="tel" required /></div><div className="space-y-1.5"><Label htmlFor="parent-address">Endereço (opcional)</Label><Input id="parent-address" value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} /></div><div className="space-y-1.5"><Label htmlFor="parent-notes">Observações (opcional)</Label><Textarea id="parent-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} rows={3} /></div><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={(event) => setConsent(event.target.checked)} /><span>Confirmo que os dados informados e os documentos anexados correspondem a este catequizando.</span></label></CardContent></Card>
        <Card><CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-lg"><FileCheck2 className="h-5 w-5" /> Documentos</CardTitle><CardDescription>Documentos pendentes exigem PDF. O inventário desconhecido precisa ser conferido pela coordenação.</CardDescription></CardHeader><CardContent className="space-y-2">{info.documents.length === 0 && <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">Não há documentos solicitados para esta etapa.</p>}{info.documents.map((doc) => doc.status === "unknown" ? <div key={doc.key} className="flex gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><Clock3 className="mt-0.5 h-4 w-4 shrink-0" /><span><strong>{DOC_LABELS[doc.key] ?? doc.key}:</strong> aguardando conferência da coordenação.</span></div> : doc.status === "verified" ? <div key={doc.key} className="flex items-center gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="h-4 w-4 shrink-0" /><span><strong>{DOC_LABELS[doc.key] ?? doc.key}:</strong> já consta como conferido.</span></div> : renderUpload(doc.key, DOC_LABELS[doc.key] ?? doc.key, true))}</CardContent></Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg"><ReceiptText className="h-5 w-5" /> Taxa de rematrícula</CardTitle>
            <CardDescription>Valor obrigatório de R$ {(info.fee_cents / 100).toFixed(2).replace(".", ",")}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-sm">
              {info.payment_instructions?.trim() || "Instruções de pagamento ainda não configuradas."}
            </div>
            {instructionsReady && (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-sm font-semibold">Descrição do Pix</p>
                <p className="text-sm text-muted-foreground">Ao pagar por Pix, coloque este texto na descrição do pagamento.</p>
                <p className="select-all break-words rounded bg-muted/60 px-2 py-1.5 text-sm">{pixDescription}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void copyPixDescription()}>
                  <Copy className="mr-2 h-4 w-4" />Copiar descrição
                </Button>
              </div>
            )}
            {renderUpload(RECEIPT_KEY, "Comprovante de pagamento", true)}
          </CardContent>
        </Card>
        {unknownDocs.length > 0 && <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="status"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />O envio será liberado quando a coordenação concluir a conferência do inventário.</div>}
        <Button className="h-12 w-full" disabled={submit.isPending || uploadingKey !== null || unknownDocs.length > 0 || missingUploads.length > 0 || receiptNeedsUpload || !instructionsReady || !consent || sameNameInClass} onClick={() => submit.mutate()}>{submit.isPending ? <><LoaderCircle className="animate-spin" /> Enviando pedido…</> : "Enviar pedido de rematrícula"}</Button>
        <p className="text-center text-xs text-muted-foreground">O pedido só é protocolado após o envio dos PDFs obrigatórios e do comprovante.</p>
      </>}</>}
    </div>}
  </div></div>;
}
