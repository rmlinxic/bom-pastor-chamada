import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, ExternalLink, FileText, Loader2, RefreshCw, Save, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useParoquias } from "@/hooks/useParoquias";
import { useStudents } from "@/hooks/useStudents";
import { useToast } from "@/hooks/use-toast";

const db = supabase as any;
type Attachment = { document_key: string; storage_path: string; review_status: string };
type RequestRow = {
  id: string; student_id: string; name: string; class_name: string | null; paroquia_id: string;
  year: number; status: string; form_data: Record<string, unknown> | null; review_note: string | null;
  documents: Array<{ key: string; status: string }> | null; attachments: Attachment[] | null;
};
type InventoryItem = { key: string; status: "unknown" | "verified" | "missing" };

const FIELD_LABELS: Record<string, string> = {
  name: "Nome do catequizando", student_name: "Nome do catequizando", birth_date: "Nascimento",
  parent_name: "Responsável", guardian_name: "Responsável", phone: "Telefone", email: "E-mail",
  address: "Endereço", class_name: "Etapa", notes: "Observações",
};
const STATUS_LABELS: Record<string, string> = {
  submitted: "Recebida", pending: "Pendente", in_review: "Em análise", approved: "Aprovada", rejected: "Devolvida", needs_changes: "Ajustes solicitados",
  accepted: "Conferido", rejected_document: "Precisa corrigir", unknown: "Não conferido", verified: "Conferido", missing: "Pendente",
};
const humanize = (value: string) => value.replace(/[_-]+/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());

export default function RematriculasCoordenacao() {
  const { user, isAdmin } = useAuth();
  const [params] = useSearchParams();
  const { data: parishes = [] } = useParoquias();
  const { data: students = [], isLoading: studentsLoading } = useStudents();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedParish, setSelectedParish] = useState((isAdmin ? params.get("paroquia") : null) ?? user?.paroquia_id ?? "");
  const [yearInput, setYearInput] = useState("");
  const [paymentInstructions, setPaymentInstructions] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [inventoryStudentId, setInventoryStudentId] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [evidenceDownloaded, setEvidenceDownloaded] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const preferredCampaign = useQuery({
    queryKey: ["rematricula-campaign-preferred", selectedParish],
    enabled: !!selectedParish,
    queryFn: async () => {
      const { data, error } = await db.from("rematricula_campaigns").select("year")
        .eq("paroquia_id", selectedParish)
        .order("is_open", { ascending: false })
        .order("year", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data?.year as number | undefined;
    },
  });
  const year = Number(yearInput || preferredCampaign.data || new Date().getFullYear());
  const validYear = Number.isInteger(year) && year >= 2020 && year <= 2200;

  const { data: campaign, isLoading: campaignLoading, isError: campaignError } = useQuery({
    queryKey: ["rematricula-campaign", selectedParish, year],
    enabled: !!selectedParish && validYear && !preferredCampaign.isLoading,
    queryFn: async () => {
      const { data, error } = await db.from("rematricula_campaigns").select("year, is_open, payment_instructions")
        .eq("paroquia_id", selectedParish).eq("year", year).maybeSingle();
      if (error) throw error;
      return data as { year: number; is_open: boolean; payment_instructions: string | null } | null;
    },
  });
  useEffect(() => {
    setPaymentInstructions(campaign?.payment_instructions ?? "");
  }, [campaign, selectedParish, year]);
  const { data: requests = [], isLoading, isError } = useQuery({
    queryKey: ["rematricula-queue"],
    queryFn: async () => {
      const { data, error } = await db.rpc("get_rematricula_queue");
      if (error) throw error;
      return (data ?? []) as RequestRow[];
    },
  });
  const saveCampaign = useMutation({
    mutationFn: async (isOpen: boolean) => {
      if (!selectedParish || !validYear) throw new Error("Selecione a paróquia e informe um ano válido.");
      const { error } = await db.rpc("save_rematricula_campaign", {
        p_paroquia_id: selectedParish, p_year: year, p_is_open: isOpen, p_payment_instructions: paymentInstructions.trim(),
      });
      if (error) throw new Error(error.message);
      return year;
    },
    onSuccess: (savedYear) => {
      setYearInput(String(savedYear));
      void qc.invalidateQueries({ queryKey: ["rematricula-campaign"] });
      void qc.invalidateQueries({ queryKey: ["rematricula-campaign-preferred"] });
      void qc.invalidateQueries({ queryKey: ["parish-rematricula-year"] });
      void qc.invalidateQueries({ queryKey: ["public-rematricula"] });
      void qc.invalidateQueries({ queryKey: ["public-rematricula-classes"] });
      void qc.invalidateQueries({ queryKey: ["public-rematricula-students"] });
      toast({ title: "Campanha atualizada." });
    },
    onError: (error) => toast({ title: "Não foi possível salvar a campanha.", description: error instanceof Error ? error.message : "Tente novamente.", variant: "destructive" }),
  });
  const visibleRequests = useMemo(() => requests.filter((item) => !selectedParish || item.paroquia_id === selectedParish)
    .filter((item) => item.year === year), [requests, selectedParish, year]);
  const visibleStudents = useMemo(() => students.filter((student) => (!selectedParish || student.paroquia_id === selectedParish)
    && `${student.name} ${student.class_name ?? ""}`.toLocaleLowerCase().includes(studentSearch.toLocaleLowerCase())), [students, selectedParish, studentSearch]);

  const refresh = () => { void qc.invalidateQueries({ queryKey: ["rematricula-queue"] }); };
  const downloadAttachment = async (item: RequestRow, attachment: Attachment) => {
    const { data, error } = await supabase.storage.from("rematricula-private").download(attachment.storage_path);
    if (error || !data) {
      toast({ title: "Não foi possível baixar o arquivo.", description: "Confira seu acesso e tente novamente.", variant: "destructive" });
      return;
    }
    const signature = new Uint8Array(await data.slice(0, 5).arrayBuffer());
    if (String.fromCharCode(...signature) !== "%PDF-") {
      toast({ title: "Arquivo PDF inválido.", description: "O anexo foi bloqueado e não pode ser conferido.", variant: "destructive" });
      return;
    }
    const blobUrl = URL.createObjectURL(data);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `${item.name.replace(/[^\p{L}\p{N}-]+/gu, "_")}_${attachment.document_key}.pdf`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    setEvidenceDownloaded((current) => ({ ...current, [`${item.id}:${attachment.document_key}`]: true }));
  };
  const reviewAttachment = async (item: RequestRow, attachment: Attachment, accepted: boolean) => {
    const { error } = await db.rpc("review_rematricula_attachment", {
      p_request_id: item.id, p_document_key: attachment.document_key, p_accepted: accepted,
    });
    if (error) throw error;
  };
  const attachmentMutation = useMutation({
    mutationFn: ({ item, attachment, accepted }: { item: RequestRow; attachment: Attachment; accepted: boolean }) => reviewAttachment(item, attachment, accepted),
    onSuccess: () => { refresh(); toast({ title: "Documento atualizado." }); },
    onError: () => toast({ title: "Não foi possível atualizar o documento.", description: "Atualize a fila e tente novamente.", variant: "destructive" }),
  });
  const decide = useMutation({
    mutationFn: async ({ item, approve }: { item: RequestRow; approve: boolean }) => {
      const { error } = await db.rpc("decide_rematricula", { p_request_id: item.id, p_approve: approve, p_note: (notes[item.id] ?? "").trim() || null });
      if (error) throw error;
    },
    onSuccess: (_, vars) => {
      refresh();
      void qc.invalidateQueries({ queryKey: ["students"] });
      void qc.invalidateQueries({ queryKey: ["public-rematricula"] });
      toast({ title: vars.approve ? "Rematrícula aprovada." : "Solicitação devolvida." });
    },
    onError: (error) => toast({ title: "Não foi possível concluir a análise.", description: error instanceof Error ? error.message : "Confira os documentos e tente novamente.", variant: "destructive" }),
  });
  const expandedItem = visibleRequests.find((item) => item.id === expanded);
  const requestInventory = useQuery({
    queryKey: ["rematricula-inventory", expandedItem?.student_id],
    enabled: !!expandedItem?.student_id,
    queryFn: async () => {
      const { data, error } = await db.rpc("get_rematricula_inventory", { p_student_id: expandedItem?.student_id });
      if (error) throw error;
      return (data ?? []) as InventoryItem[];
    },
  });
  const selectedInventory = useQuery({
    queryKey: ["rematricula-inventory", inventoryStudentId],
    enabled: !!inventoryStudentId,
    queryFn: async () => {
      const { data, error } = await db.rpc("get_rematricula_inventory", { p_student_id: inventoryStudentId });
      if (error) throw error;
      return (data ?? []) as InventoryItem[];
    },
  });
  const setInventory = useMutation({
    mutationFn: async ({ studentId, key, status }: { studentId: string; key: string; status: InventoryItem["status"] }) => {
      const { error } = await db.rpc("set_rematricula_document_status", { p_student_id: studentId, p_document_key: key, p_status: status });
      if (error) throw error;
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["rematricula-inventory"] }); toast({ title: "Inventário atualizado." }); },
    onError: () => toast({ title: "Não foi possível atualizar o inventário.", variant: "destructive" }),
  });
  const selectedStudent = students.find((student) =>
    student.id === inventoryStudentId && student.paroquia_id === selectedParish);
  const guardianContacts = useQuery({
    queryKey: ["student-guardian-contacts", selectedStudent?.id],
    enabled: !!selectedStudent,
    queryFn: async () => {
      if (!selectedStudent) return [];
      const { data, error } = await supabase.from("student_guardian_contacts")
        .select("id, guardian_name, phone, email, address")
        .eq("student_id", selectedStudent.id)
        .order("guardian_name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const enrolled = selectedStudent?.rematriculado === true && selectedStudent.rematricula_ano === year;
  const approvedRequest = visibleRequests.some((request) =>
    request.student_id === selectedStudent?.id && request.status === "approved");
  const enrollmentLocked = (selectedStudent?.rematricula_ano ?? 0) > year;
  const setEnrollment = useMutation({
    mutationFn: async (next: boolean) => {
      if (!selectedStudent || !validYear) throw new Error("Selecione um catequizando e um ano válido.");
      const { error } = await supabase.rpc("set_student_rematricula", {
        p_student_id: selectedStudent.id, p_year: year, p_enrolled: next,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["students"] });
      void qc.invalidateQueries({ queryKey: ["public-rematricula"] });
      toast({ title: "Situação da matrícula atualizada." });
    },
    onError: (error) => toast({
      title: "Não foi possível atualizar a matrícula.", description: error.message, variant: "destructive",
    }),
  });
  return <div className="pb-8">
    <PageHeader title="Rematrículas" subtitle="Configure a campanha e analise as solicitações da sua paróquia." />
    <div className="mx-4 space-y-4 sm:mx-6">
      {isAdmin && <div className="rounded-xl border bg-card p-4">
        <Label htmlFor="rematricula-parish">Paróquia</Label>
        <Select value={selectedParish} onValueChange={(value) => { setSelectedParish(value); setYearInput(""); setInventoryStudentId(""); }}><SelectTrigger id="rematricula-parish" className="mt-2"><SelectValue placeholder="Selecione a paróquia" /></SelectTrigger><SelectContent>{parishes.map((parish) => <SelectItem key={parish.id} value={parish.id}>{parish.nome}</SelectItem>)}</SelectContent></Select>
      </div>}
      <section className="rounded-xl border border-primary/20 bg-primary/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="font-semibold">Campanha da rematrícula</h2><p className="text-sm text-muted-foreground">Libere o portal mesmo antes de encerrar o ano. A campanha aberta de outro ano será fechada.</p></div>
          <div className="flex items-center gap-2"><Label htmlFor="campaign-year">Ano</Label><Input id="campaign-year" type="number" min="2020" max="2200" value={yearInput || year} className="w-24" onChange={(event) => setYearInput(event.target.value)} /></div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div><Label htmlFor="payment-instructions">Orientações de pagamento</Label><Textarea id="payment-instructions" className="mt-1" rows={3} maxLength={4000} placeholder="Informe como pagar a taxa." value={paymentInstructions} onChange={(event) => setPaymentInstructions(event.target.value)} /></div>
          <div className="flex flex-col gap-2">
            <Button type="button" variant={campaign?.is_open ? "outline" : "default"}
              disabled={!selectedParish || !validYear || saveCampaign.isPending || campaignLoading || preferredCampaign.isLoading || campaignError}
              onClick={() => saveCampaign.mutate(!campaign?.is_open)}>
              {campaign?.is_open ? "Fechar rematrículas" : "Liberar rematrículas"}
            </Button>
            <Button type="button" variant="outline" onClick={() => saveCampaign.mutate(campaign?.is_open ?? false)}
              disabled={!selectedParish || !validYear || saveCampaign.isPending || campaignLoading || preferredCampaign.isLoading || campaignError}>
              <Save className="mr-2 h-4 w-4" />Salvar orientações
            </Button>
          </div>
        </div>
        {campaignError && <p role="alert" className="mt-2 text-sm text-destructive">Não foi possível consultar a campanha.</p>}
        {campaign && <p className="mt-2 text-sm text-muted-foreground">
          Campanha de {campaign.year} {campaign.is_open ? "aberta" : "fechada"}.{campaign.is_open && !campaign.payment_instructions?.trim() && " Informe as instruções de pagamento para liberar o envio."}
        </p>}
      </section>

      <section className="rounded-xl border bg-card p-4">
        <div className="mb-3"><h2 className="font-semibold">Inventário por catequizando</h2><p className="text-sm text-muted-foreground">Confira os documentos antes de liberar o envio. Itens não conferidos impedem a família de enviar a solicitação.</p></div>
        <Label htmlFor="inventory-search">Buscar catequizando</Label>
        <Input id="inventory-search" className="mt-1" placeholder="Nome ou etapa" value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} />
        <Select value={inventoryStudentId} onValueChange={setInventoryStudentId}>
          <SelectTrigger className="mt-2"><SelectValue placeholder={studentsLoading ? "Carregando catequizandos..." : "Selecione um catequizando"} /></SelectTrigger>
          <SelectContent>{visibleStudents.map((student) => <SelectItem key={student.id} value={student.id}>{student.name} · {student.class_name ?? "Etapa não informada"}</SelectItem>)}</SelectContent>
        </Select>
        {inventoryStudentId && <div className="mt-4 rounded-lg border p-3">
          <p className="mb-2 text-sm font-semibold">{selectedStudent?.name ?? "Catequizando selecionado"} · {selectedStudent?.class_name ?? ""}</p>
          {selectedStudent && <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <p className="text-sm">Matrícula de {year} · <strong>{enrolled ? "Em dia" : "Pendente"}</strong></p>
            <Button type="button" size="sm" variant="outline" disabled={!validYear || enrollmentLocked || approvedRequest || setEnrollment.isPending}
              onClick={() => setEnrollment.mutate(!enrolled)}>
              {enrolled ? "Marcar como pendente" : "Marcar matrícula em dia"}
            </Button>
          </div>}
          {guardianContacts.data && guardianContacts.data.length > 0 && (
            <div className="mb-3 border-b pb-3">
              <h3 className="mb-2 text-sm font-semibold">Contatos dos responsáveis</h3>
              <ul className="space-y-2 text-sm">
                {guardianContacts.data.map((contact) => (
                  <li key={contact.id} className="break-words">
                    <p className="font-medium">{contact.guardian_name ?? "Contato informado na ficha"}</p>
                    {contact.phone && <p>{contact.phone}</p>}
                    {contact.email && <p>{contact.email}</p>}
                    {contact.address && <p>{contact.address}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedInventory.isLoading ? <p className="text-sm text-muted-foreground">Carregando inventário...</p>
            : selectedInventory.isError ? <p role="alert" className="text-sm text-destructive">Não foi possível carregar o inventário deste catequizando.</p>
              : selectedInventory.data?.length ? <div className="space-y-2">{selectedInventory.data.map((doc) => <div key={doc.key} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0 last:pb-0"><span className="text-sm">{humanize(doc.key)}</span><Select value={doc.status} onValueChange={(value: InventoryItem["status"]) => setInventory.mutate({ studentId: inventoryStudentId, key: doc.key, status: value })}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unknown">Não conferido</SelectItem><SelectItem value="verified">Conferido</SelectItem><SelectItem value="missing">Pendente</SelectItem></SelectContent></Select></div>)}</div>
                : <p className="text-sm text-muted-foreground">Este catequizando não tem documentos de inventário exigidos para a etapa atual.</p>}
        </div>}
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">Solicitações recebidas <span className="text-muted-foreground">({visibleRequests.length})</span></h2><p className="text-sm text-muted-foreground">Confira os dados, os anexos e o inventário antes de decidir.</p></div><Button size="sm" variant="outline" onClick={refresh}><RefreshCw className="mr-2 h-4 w-4" />Atualizar</Button></div>
        {isLoading && <div className="flex items-center justify-center gap-2 rounded-xl border p-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Carregando solicitações...</div>}
        {isError && <div role="alert" className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">Não foi possível carregar as solicitações. Atualize para tentar novamente.</div>}
        {!isLoading && !isError && visibleRequests.length === 0 && <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Nenhuma solicitação para esta paróquia e este ano.</div>}
        <div className="space-y-3">{visibleRequests.map((item) => {
          const isExpanded = expanded === item.id;
          const attachments = item.attachments ?? [];
          const allAccepted = attachments.length > 0 && attachments.every((file) => file.review_status === "accepted");
          const inventoryReady = expanded === item.id && !!requestInventory.data && requestInventory.data.every((doc) =>
            doc.status === "verified" || (doc.status === "missing" && attachments.some((file) => file.document_key === doc.key && file.review_status === "accepted")));
          const canReview = item.status === "submitted";
          const formData = item.form_data ?? {};
          return <article key={item.id} className="overflow-hidden rounded-xl border bg-card">
            <button type="button" className="flex w-full items-center justify-between gap-3 p-4 text-left" aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? null : item.id)}>
              <span className="min-w-0"><span className="block truncate font-semibold">{item.name}</span><span className="block text-sm text-muted-foreground">{item.class_name || "Etapa não informada"} · {STATUS_LABELS[item.status] ?? humanize(item.status)} · {item.id.slice(0, 8)}</span></span>
              {isExpanded ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
            </button>
            {isExpanded && <div className="border-t px-4 pb-4 pt-3">
              <h3 className="mb-2 text-sm font-semibold">Dados informados</h3>
              <dl className="grid gap-x-5 gap-y-2 sm:grid-cols-2">{Object.entries(formData).filter(([, value]) => value !== null && value !== "" && typeof value !== "object").map(([key, value]) => <div key={key}><dt className="text-xs text-muted-foreground">{FIELD_LABELS[key] ?? humanize(key)}</dt><dd className="break-words text-sm">{String(value)}</dd></div>)}</dl>

              <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">Documentos anexados</h3>{attachments.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum anexo disponível.</p> : <ul className="space-y-2">{attachments.map((file) => { const evidenceKey = `${item.id}:${file.document_key}`; const downloaded = evidenceDownloaded[evidenceKey]; return <li key={`${file.document_key}-${file.storage_path}`} className="flex flex-wrap items-center gap-2 rounded-lg border p-2"><FileText className="h-4 w-4 text-primary" /><span className="min-w-28 flex-1 text-sm">{humanize(file.document_key)} <span className="text-muted-foreground">· {STATUS_LABELS[file.review_status] ?? humanize(file.review_status)}</span>{downloaded && <span className="ml-2 text-xs text-success">PDF validado e baixado; confira o conteúdo antes de decidir.</span>}</span><Button size="sm" variant="outline" onClick={() => void downloadAttachment(item, file)}><ExternalLink className="mr-1 h-3.5 w-3.5" />Baixar PDF</Button>{canReview && <><Button size="sm" variant="outline" disabled={!downloaded || attachmentMutation.isPending} title={!downloaded ? "Baixe e confira o PDF primeiro." : undefined} onClick={() => attachmentMutation.mutate({ item, attachment: file, accepted: true })}><Check className="mr-1 h-3.5 w-3.5" />Conferido</Button><Button size="sm" variant="ghost" disabled={!downloaded || attachmentMutation.isPending} onClick={() => attachmentMutation.mutate({ item, attachment: file, accepted: false })}>Solicitar correção</Button></>}</li>; })}</ul>}</div>

              <div className="mt-4 rounded-lg border p-3"><div className="mb-2 flex items-center gap-2"><Users className="h-4 w-4 text-primary" /><h3 className="text-sm font-semibold">Inventário de documentos</h3></div>{requestInventory.isLoading && expanded === item.id ? <p className="text-sm text-muted-foreground">Carregando inventário...</p> : requestInventory.data?.length ? <div className="space-y-2">{requestInventory.data.map((doc) => <div key={doc.key} className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm">{humanize(doc.key)}</span><Select value={doc.status} onValueChange={(value: InventoryItem["status"]) => setInventory.mutate({ studentId: item.student_id, key: doc.key, status: value })}><SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unknown">Não conferido</SelectItem><SelectItem value="verified">Conferido</SelectItem><SelectItem value="missing">Pendente</SelectItem></SelectContent></Select></div>)}</div> : <p className="text-sm text-muted-foreground">{requestInventory.isError ? "Não foi possível carregar o inventário." : "Nenhum documento cadastrado no inventário."}</p>}</div>

              <div className="mt-4"><Label htmlFor={`review-note-${item.id}`}>Observação da análise</Label><Textarea id={`review-note-${item.id}`} rows={2} className="mt-1" placeholder="Explique a decisão ou o que precisa ser corrigido." value={notes[item.id] ?? item.review_note ?? ""} onChange={(event) => setNotes((current) => ({ ...current, [item.id]: event.target.value }))} /></div>
              {canReview ? <><div className="mt-3 flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={decide.isPending || (notes[item.id] ?? item.review_note ?? "").trim().length < 3} onClick={() => decide.mutate({ item, approve: false })}>Devolver para correção</Button><Button disabled={!allAccepted || !inventoryReady || decide.isPending} title={!allAccepted ? "Confira todos os anexos antes de aprovar." : !inventoryReady ? "Confira o inventário e os documentos pendentes antes de aprovar." : undefined} onClick={() => decide.mutate({ item, approve: true })}><Check className="mr-2 h-4 w-4" />Aprovar rematrícula</Button></div>{(!allAccepted || !inventoryReady) && <p className="mt-2 text-right text-xs text-muted-foreground">A aprovação exige todos os anexos conferidos e o inventário completo.</p>}</> : <p className="mt-3 text-right text-xs text-muted-foreground">Solicitação: {STATUS_LABELS[item.status] ?? humanize(item.status)}.</p>}
            </div>}
          </article>;
        })}</div>
      </section>
    </div>
  </div>;
}
